#!/usr/bin/env bash
# Сборка APK «Силовой отряд» без Gradle: aapt2 + javac + dx + zipalign + apksigner.
# Требуется: Debian/Ubuntu пакеты android-sdk, android-sdk-platform-23, dalvik-exchange, apksigner, zipalign; JDK 17+.
#   sudo apt-get install android-sdk android-sdk-platform-23 dalvik-exchange apksigner zipalign
# Результат: release/silovoy-otryad.apk
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WRAP="$ROOT/android-wrapper"
OUT="$ROOT/build/android"
SDK="${ANDROID_SDK:-/usr/lib/android-sdk}"
PLATFORM="$SDK/platforms/android-23/android.jar"
KS="${SILA_KEYSTORE:-$WRAP/sila-debug.jks}"
KS_PASS="${SILA_KEYSTORE_PASS:-silovoy-otryad}"
VERSION_NAME="$(node -p "require('$ROOT/package.json').version")"
VERSION_CODE="${SILA_VERSION_CODE:-$(git -C "$ROOT" rev-list --count HEAD 2>/dev/null || echo 1)}"
[ "$VERSION_CODE" -lt 1 ] && VERSION_CODE=1

DX="$(command -v dalvik-exchange || command -v dx || echo "$SDK/build-tools/29.0.3/dx")"

echo "== web build"
if [ "${SKIP_WEB:-0}" != "1" ]; then
  (cd "$ROOT" && npm run build --silent)
fi
[ -f "$ROOT/dist/index.html" ] || { echo "dist/index.html нет"; exit 1; }

echo "== icons"
[ -f "$WRAP/res/mipmap-xxhdpi/ic_launcher.png" ] || python3 "$ROOT/scripts/make_icons.py"

rm -rf "$OUT"
mkdir -p "$OUT"/{compiled,gen,classes,assets/www}
cp -r "$ROOT/dist/." "$OUT/assets/www/"

echo "== aapt2 compile/link"
aapt2 compile --dir "$WRAP/res" -o "$OUT/compiled/res.zip"
aapt2 link -I "$PLATFORM" \
  --manifest "$WRAP/AndroidManifest.xml" \
  --min-sdk-version 23 --target-sdk-version 34 \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" --replace-version \
  -A "$OUT/assets" \
  --java "$OUT/gen" \
  -o "$OUT/base.apk" \
  "$OUT/compiled/res.zip"

echo "== javac"
find "$WRAP/src" "$OUT/gen" -name '*.java' > "$OUT/sources.txt"
javac -nowarn -Xlint:-options -source 8 -target 8 -encoding UTF-8 \
  -bootclasspath "$PLATFORM" -d "$OUT/classes" @"$OUT/sources.txt"

echo "== dex"
"$DX" --dex --min-sdk-version=23 --output="$OUT/classes.dex" "$OUT/classes"

echo "== package"
cp "$OUT/base.apk" "$OUT/unaligned.apk"
(cd "$OUT" && zip -q -j unaligned.apk classes.dex)
zipalign -p -f 4 "$OUT/unaligned.apk" "$OUT/aligned.apk"

echo "== sign"
if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -storepass "$KS_PASS" -keypass "$KS_PASS" \
    -alias sila -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Silovoy Otryad Debug, O=Silovoy Otryad, C=XX" >/dev/null 2>&1
fi
mkdir -p "$ROOT/release"
apksigner sign --ks "$KS" --ks-pass "pass:$KS_PASS" --ks-key-alias sila \
  --min-sdk-version 23 --out "$ROOT/release/silovoy-otryad.apk" "$OUT/aligned.apk"
apksigner verify --min-sdk-version 23 "$ROOT/release/silovoy-otryad.apk"
rm -f "$ROOT/release/silovoy-otryad.apk.idsig"
ls -la "$ROOT/release/silovoy-otryad.apk"
echo "APK: $ROOT/release/silovoy-otryad.apk (versionCode $VERSION_CODE, $VERSION_NAME)"
