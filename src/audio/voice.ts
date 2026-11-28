// Голоса и распознавание речи.
// На Android — нативный синтез и распознавание через мост SilaNative (в WebView нет Web Speech).
// В браузере — Web Speech API (speechSynthesis / webkitSpeechRecognition), если есть.

import type { Voice } from '../sim/squad/roster';

interface NativeBridge {
  isNative(): boolean;
  ttsReady(): boolean;
  speak(text: string, pitch: number, rate: number, voice: number, id: string, flush: boolean): void;
  stopSpeaking(): void;
  speechAvailable(): boolean;
  startListening(): void;
  stopListening(): void;
  vibrate(ms: number): void;
  exitGame(): void;
}

declare global {
  interface Window {
    SilaNative?: NativeBridge;
    __silaNativeEvent?: (ev: string, payload: any) => void;
    __silaBack?: () => boolean;
    __silaNativePause?: (paused: boolean) => void;
  }
}

type Listener = (ev: string, payload: any) => void;
const listeners: Listener[] = [];
window.__silaNativeEvent = (ev, payload) => { for (const l of listeners) l(ev, payload); };
export const onNative = (l: Listener) => listeners.push(l);
export const native = (): NativeBridge | null => (window.SilaNative && window.SilaNative.isNative && window.SilaNative.isNative() ? window.SilaNative : null);

export interface SpeakJob { text: string; voice: Voice; radio: boolean; onStart?: () => void; onEnd?: () => void }

export class Voices {
  enabled = true;
  private queue: SpeakJob[] = [];
  private speaking: SpeakJob | null = null;
  private ruVoices: SpeechSynthesisVoice[] = [];
  private seq = 0;
  private pending = new Map<string, SpeakJob>();
  private watchdog = 0;
  available = false;

  constructor() {
    const n = native();
    if (n) {
      this.available = n.ttsReady();
      onNative((ev, p) => {
        if (ev === 'tts') this.available = !!p?.ready;
        if (ev === 'ttsStart') { const j = this.pending.get(p); j?.onStart?.(); }
        if (ev === 'ttsDone') { const j = this.pending.get(p); this.pending.delete(p); if (j) this.finish(j); }
      });
    } else if ('speechSynthesis' in window) {
      const load = () => {
        this.ruVoices = speechSynthesis.getVoices().filter((v) => v.lang?.toLowerCase().startsWith('ru'));
        this.available = this.ruVoices.length > 0;
      };
      load();
      speechSynthesis.onvoiceschanged = load;
    }
  }

  /** Сколько фраз ждёт — чтобы не копить отставание от эфира. */
  backlog() { return this.queue.length + (this.speaking ? 1 : 0); }

  say(job: SpeakJob) {
    if (!this.enabled || !this.available) { job.onStart?.(); setTimeout(() => job.onEnd?.(), Math.max(900, job.text.length * 62)); return; }
    // бытовые фразы не копим
    if (!job.radio && this.backlog() > 1) { job.onStart?.(); setTimeout(() => job.onEnd?.(), job.text.length * 60); return; }
    this.queue.push(job);
    this.pump();
  }

  private pump() {
    if (this.speaking || !this.queue.length) return;
    const j = this.queue.shift()!;
    this.speaking = j;
    const pitch = j.voice.pitch * (j.radio ? 1.02 : 1);
    const rate = j.voice.rate * (j.radio ? 1.08 : 1.0);
    const n = native();
    clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => { if (this.speaking === j) this.finish(j); }, 2500 + j.text.length * 120);
    if (n) {
      const id = 'u' + this.seq++;
      this.pending.set(id, j);
      n.speak(j.text, pitch, rate, j.voice.idx, id, false);
      return;
    }
    const u = new SpeechSynthesisUtterance(j.text);
    u.lang = 'ru-RU';
    if (this.ruVoices.length) u.voice = this.ruVoices[j.voice.idx % this.ruVoices.length];
    u.pitch = Math.max(0.1, Math.min(2, pitch));
    u.rate = Math.max(0.5, Math.min(1.6, rate));
    u.volume = j.radio ? 0.95 : 0.8;
    u.onstart = () => j.onStart?.();
    u.onend = () => this.finish(j);
    u.onerror = () => this.finish(j);
    speechSynthesis.speak(u);
  }

  private finish(j: SpeakJob) {
    if (this.speaking !== j) return;
    this.speaking = null;
    clearTimeout(this.watchdog);
    j.onEnd?.();
    setTimeout(() => this.pump(), 120);
  }

  stop() {
    this.queue = [];
    const n = native();
    if (n) n.stopSpeaking(); else if ('speechSynthesis' in window) speechSynthesis.cancel();
    if (this.speaking) { const j = this.speaking; this.speaking = null; j.onEnd?.(); }
  }
}

/** Распознавание речи для приказов голосом (удержание кнопки рации). */
export class Listener2 {
  private rec: any = null;
  active = false;
  onPartial: ((t: string) => void) | null = null;
  onFinal: ((t: string) => void) | null = null;
  onError: ((msg: string) => void) | null = null;
  private lastText = '';

  constructor() {
    onNative((ev, p) => {
      if (!this.active && ev !== 'speechResult') return;
      if (ev === 'speechResult') {
        this.lastText = p.text || this.lastText;
        if (p.final) { this.active = false; if (this.lastText) this.onFinal?.(this.lastText); this.lastText = ''; }
        else this.onPartial?.(p.text);
      }
      if (ev === 'speechError') { this.active = false; if (this.lastText) { this.onFinal?.(this.lastText); this.lastText = ''; } else this.onError?.(String(p.code)); }
      if (ev === 'micPermission' && !p.granted) { this.active = false; this.onError?.('нет доступа к микрофону'); }
    });
  }

  get available(): boolean {
    const n = native();
    if (n) return n.speechAvailable();
    return !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  }

  start() {
    this.lastText = '';
    const n = native();
    this.active = true;
    if (n) { n.startListening(); return; }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { this.active = false; this.onError?.('распознавание недоступно'); return; }
    const r = new SR();
    r.lang = 'ru-RU';
    r.interimResults = true;
    r.maxAlternatives = 1;
    r.onresult = (e: any) => {
      let txt = '';
      let fin = false;
      for (let i = 0; i < e.results.length; i++) { txt += e.results[i][0].transcript; if (e.results[i].isFinal) fin = true; }
      this.lastText = txt;
      if (fin) { this.active = false; this.onFinal?.(txt); this.lastText = ''; } else this.onPartial?.(txt);
    };
    r.onerror = (e: any) => { this.active = false; if (this.lastText) { this.onFinal?.(this.lastText); this.lastText = ''; } else this.onError?.(e.error); };
    r.onend = () => { if (this.active && this.lastText) { this.active = false; this.onFinal?.(this.lastText); this.lastText = ''; } this.active = false; };
    this.rec = r;
    try { r.start(); } catch { this.active = false; }
  }

  stop() {
    const n = native();
    if (n) { n.stopListening(); return; }
    try { this.rec?.stop(); } catch { /* уже остановлено */ }
  }
}
