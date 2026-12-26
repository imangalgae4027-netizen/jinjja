#!/usr/bin/env bash
# 속도 재기용 시험 화면 앱(com.jinjja.testfeed)을 Gradle 없이 만들어요(javac → d8 → aapt2 → 서명). 몇 초면 끝나요.
# 사용: build.sh <만들 apk 경로>
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
OUTAPK=$(realpath -m "$1")
SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
BT=$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)
PLAT=$(ls -d "$SDK"/platforms/android-* | sort -V | tail -1)
W=$(mktemp -d)
mkdir -p "$W/classes" "$W/dex"
javac -encoding UTF-8 -source 8 -target 8 -nowarn -Xlint:-options -bootclasspath "$PLAT/android.jar" -d "$W/classes" $(find "$HERE/src" -name '*.java')
"$BT/d8" --min-api 24 --lib "$PLAT/android.jar" --output "$W/dex" $(find "$W/classes" -name '*.class')
"$BT/aapt2" link -o "$W/base.apk" -I "$PLAT/android.jar" --manifest "$HERE/AndroidManifest.xml" --min-sdk-version 24 --target-sdk-version 34
(cd "$W/dex" && zip -q "$W/base.apk" classes.dex)
"$BT/zipalign" -f -p 4 "$W/base.apk" "$W/aligned.apk"
keytool -genkeypair -keystore "$W/k.jks" -storepass android -keypass android -alias k -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=jinjja test" >/dev/null 2>&1
"$BT/apksigner" sign --ks "$W/k.jks" --ks-pass pass:android --key-pass pass:android --out "$OUTAPK" "$W/aligned.apk"
rm -rf "$W"
echo "시험 화면 앱: $OUTAPK ($(stat -c %s "$OUTAPK")바이트)"
