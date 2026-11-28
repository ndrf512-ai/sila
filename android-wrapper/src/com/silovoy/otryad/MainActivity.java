package com.silovoy.otryad;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Vibrator;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Нативная оболочка «Силового отряда».
 *
 * Игра целиком живёт в WebView (Three.js / WebGL2), ассеты отдаются из APK
 * через перехват запросов к зарезервированному домену appassets.androidplatform.net,
 * чтобы ES-модули грузились с нормальным https-origin.
 *
 * Через мост SilaNative игра получает то, чего нет в WebView:
 *  - синтез русской речи (голоса по рации, у каждого бойца свой тембр);
 *  - распознавание речи (приказы голосом: удержание кнопки рации);
 *  - вибрацию тангенты.
 */
public class MainActivity extends Activity {
    private static final String TAG = "Sila";
    private static final String HOST = "appassets.androidplatform.net";
    private static final String ORIGIN = "https://" + HOST + "/";
    private static final int REQ_AUDIO = 7001;

    private WebView webView;
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private SpeechRecognizer recognizer;
    private boolean listenAfterPermission = false;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private long lastBack = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_FULLSCREEN
                | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        if (Build.VERSION.SDK_INT >= 28) {
            // layoutInDisplayCutoutMode = SHORT_EDGES (API 28); через reflection, т.к. собираем против API 23
            try {
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                lp.getClass().getField("layoutInDisplayCutoutMode").setInt(lp, 1);
                getWindow().setAttributes(lp);
            } catch (Exception e) { /* старое устройство */ }
        }

        WebView.setWebContentsDebuggingEnabled(true);
        webView = new WebView(this);
        webView.setBackgroundColor(Color.BLACK);
        // без setLayerType(HARDWARE): на части устройств он даёт белый экран у WebGL-содержимого
        setContentView(webView);
        hideSystemUi();

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);

        webView.setWebViewClient(new AssetClient(getAssets()));
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, "[js] " + m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
        });
        webView.addJavascriptInterface(new Bridge(), "SilaNative");

        initTts();
        webView.loadUrl(ORIGIN + "index.html");
    }

    // ------------------------------------------------------------------ UI

    private void hideSystemUi() {
        View d = getWindow().getDecorView();
        d.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemUi();
    }

    @Override
    protected void onPause() {
        super.onPause();
        js("window.__silaNativePause && window.__silaNativePause(true)");
        if (webView != null) webView.onPause();
        if (tts != null) tts.stop();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        js("window.__silaNativePause && window.__silaNativePause(false)");
        hideSystemUi();
    }

    @Override
    protected void onDestroy() {
        if (tts != null) { tts.stop(); tts.shutdown(); }
        if (recognizer != null) { recognizer.destroy(); }
        if (webView != null) { webView.destroy(); }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        webView.evaluateJavascript("(window.__silaBack ? window.__silaBack() : false)", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if ("true".equals(value)) return;
                long now = System.currentTimeMillis();
                if (now - lastBack < 2000) {
                    finish();
                } else {
                    lastBack = now;
                    Toast.makeText(MainActivity.this, "Нажмите ещё раз для выхода", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    private void js(final String code) {
        if (webView == null) return;
        ui.post(new Runnable() {
            @Override
            public void run() {
                if (webView != null) webView.evaluateJavascript(code, null);
            }
        });
    }

    private void emit(String event, String payloadJson) {
        js("window.__silaNativeEvent && window.__silaNativeEvent(" + JSONObject.quote(event) + "," + payloadJson + ")");
    }

    // ------------------------------------------------------------------ TTS

    private void initTts() {
        tts = new TextToSpeech(this, new TextToSpeech.OnInitListener() {
            @Override
            public void onInit(int status) {
                if (status != TextToSpeech.SUCCESS) { ttsReady = false; emit("tts", "{\"ready\":false}"); return; }
                int r = tts.setLanguage(new Locale("ru", "RU"));
                ttsReady = r != TextToSpeech.LANG_MISSING_DATA && r != TextToSpeech.LANG_NOT_SUPPORTED;
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) { emit("ttsStart", JSONObject.quote(id)); }
                    @Override public void onDone(String id) { emit("ttsDone", JSONObject.quote(id)); }
                    @Override public void onError(String id) { emit("ttsDone", JSONObject.quote(id)); }
                });
                emit("tts", "{\"ready\":" + ttsReady + ",\"voices\":" + countRuVoices() + "}");
            }
        });
    }

    private int countRuVoices() {
        try {
            Set<Voice> vs = tts.getVoices();
            if (vs == null) return 0;
            int n = 0;
            for (Voice v : vs) if (v.getLocale() != null && "ru".equals(v.getLocale().getLanguage())) n++;
            return n;
        } catch (Exception e) { return 0; }
    }

    /** Выбор голоса по индексу среди русских голосов (разные бойцы — разные голоса, если их несколько). */
    private void pickVoice(int index) {
        try {
            Set<Voice> vs = tts.getVoices();
            if (vs == null) return;
            ArrayList<Voice> ru = new ArrayList<Voice>();
            for (Voice v : vs) {
                if (v.getLocale() != null && "ru".equals(v.getLocale().getLanguage()) && !v.isNetworkConnectionRequired()) ru.add(v);
            }
            if (ru.isEmpty()) return;
            tts.setVoice(ru.get(Math.abs(index) % ru.size()));
        } catch (Exception e) { /* голос по умолчанию */ }
    }

    // ------------------------------------------------------------------ Speech recognition

    private void startListeningNow() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            emit("speechError", "{\"code\":-1,\"msg\":\"unavailable\"}");
            return;
        }
        if (recognizer == null) {
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle b) { emit("speechReady", "{}"); }
                @Override public void onBeginningOfSpeech() { }
                @Override public void onRmsChanged(float v) { }
                @Override public void onBufferReceived(byte[] bytes) { }
                @Override public void onEndOfSpeech() { emit("speechEnd", "{}"); }
                @Override public void onError(int code) { emit("speechError", "{\"code\":" + code + "}"); }
                @Override public void onResults(Bundle b) { deliver(b, true); }
                @Override public void onPartialResults(Bundle b) { deliver(b, false); }
                @Override public void onEvent(int t, Bundle b) { }
            });
        }
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU");
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "ru-RU");
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
        i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
        recognizer.startListening(i);
    }

    private void deliver(Bundle b, boolean fin) {
        ArrayList<String> list = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        String text = (list != null && !list.isEmpty()) ? list.get(0) : "";
        emit("speechResult", "{\"text\":" + JSONObject.quote(text) + ",\"final\":" + fin + "}");
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code == REQ_AUDIO) {
            boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            emit("micPermission", "{\"granted\":" + ok + "}");
            if (ok && listenAfterPermission) startListeningNow();
            listenAfterPermission = false;
        }
    }

    // ------------------------------------------------------------------ JS bridge

    private class Bridge {
        @JavascriptInterface
        public boolean isNative() { return true; }

        @JavascriptInterface
        public boolean ttsReady() { return ttsReady; }

        @JavascriptInterface
        public void speak(final String text, final float pitch, final float rate, final int voice, final String id, final boolean flush) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    if (tts == null || !ttsReady) { emit("ttsDone", JSONObject.quote(id)); return; }
                    pickVoice(voice);
                    tts.setPitch(Math.max(0.5f, Math.min(2f, pitch)));
                    tts.setSpeechRate(Math.max(0.5f, Math.min(2f, rate)));
                    Bundle params = new Bundle();
                    params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1f);
                    tts.speak(text, flush ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, params, id);
                }
            });
        }

        @JavascriptInterface
        public void stopSpeaking() {
            ui.post(new Runnable() { @Override public void run() { if (tts != null) tts.stop(); } });
        }

        @JavascriptInterface
        public boolean speechAvailable() {
            return SpeechRecognizer.isRecognitionAvailable(MainActivity.this);
        }

        @JavascriptInterface
        public void startListening() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        listenAfterPermission = true;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO);
                        return;
                    }
                    startListeningNow();
                }
            });
        }

        @JavascriptInterface
        public void stopListening() {
            ui.post(new Runnable() { @Override public void run() { if (recognizer != null) recognizer.stopListening(); } });
        }

        @JavascriptInterface
        public void vibrate(final int ms) {
            try {
                Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (v != null && v.hasVibrator()) v.vibrate(Math.max(5, Math.min(200, ms)));
            } catch (Exception e) { /* нет вибромотора */ }
        }

        /** Полный перезапуск процесса: после сбоя видеодрайвера WebView блокирует WebGL до перезапуска. */
        @JavascriptInterface
        public void restartApp() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = getPackageManager().getLaunchIntentForPackage(getPackageName());
                        if (i != null) {
                            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
                            PendingIntent pi = PendingIntent.getActivity(MainActivity.this, 1, i,
                                    PendingIntent.FLAG_CANCEL_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
                            if (am != null) am.set(AlarmManager.RTC, System.currentTimeMillis() + 400, pi);
                        }
                    } catch (Exception e) { /* перезапустит пользователь */ }
                    finishAffinity();
                    android.os.Process.killProcess(android.os.Process.myPid());
                }
            });
        }

        @JavascriptInterface
        public void exitGame() {
            ui.post(new Runnable() { @Override public void run() { finish(); } });
        }
    }

    // ------------------------------------------------------------------ Asset server

    private static class AssetClient extends WebViewClient {
        private final AssetManager assets;
        private static final Map<String, String> MIME = new HashMap<String, String>();
        static {
            MIME.put("html", "text/html");
            MIME.put("js", "text/javascript");
            MIME.put("mjs", "text/javascript");
            MIME.put("css", "text/css");
            MIME.put("json", "application/json");
            MIME.put("png", "image/png");
            MIME.put("jpg", "image/jpeg");
            MIME.put("jpeg", "image/jpeg");
            MIME.put("webp", "image/webp");
            MIME.put("svg", "image/svg+xml");
            MIME.put("wasm", "application/wasm");
            MIME.put("mp3", "audio/mpeg");
            MIME.put("ogg", "audio/ogg");
            MIME.put("wav", "audio/wav");
            MIME.put("woff2", "font/woff2");
            MIME.put("ttf", "font/ttf");
            MIME.put("ico", "image/x-icon");
            MIME.put("webmanifest", "application/manifest+json");
        }

        AssetClient(AssetManager a) { this.assets = a; }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if (u == null || !HOST.equals(u.getHost())) return null;
            String path = u.getPath();
            if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
            String rel = "www" + path;
            String ext = path.contains(".") ? path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT) : "";
            String mime = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
            try {
                InputStream in = assets.open(rel);
                Map<String, String> headers = new HashMap<String, String>();
                headers.put("Access-Control-Allow-Origin", "*");
                headers.put("Cache-Control", "no-cache");
                String enc = mime.startsWith("text/") || mime.contains("json") || mime.contains("javascript") ? "utf-8" : null;
                return new WebResourceResponse(mime, enc, 200, "OK", headers, in);
            } catch (Exception e) {
                Log.w(TAG, "asset not found: " + rel);
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<String, String>(), null);
            }
        }

        @Override
        @SuppressWarnings("deprecation")
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            Uri u = Uri.parse(url);
            return u == null || !HOST.equals(u.getHost());
        }
    }
}
