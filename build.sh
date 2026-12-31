#!/bin/bash
set -e
cd "$(dirname "$0")"
ROOT="$PWD/.."
export JAVA_HOME="$ROOT/jdk-17.0.21.1+2"
export PATH="$JAVA_HOME/bin:$PATH"
BT="$ROOT/sdk/build-tools/android-14"
AJAR="$ROOT/sdk/platforms/android-34/android.jar"
rm -rf build build-assets dist && mkdir -p build/classes build/dex
python3 update/build-package.py --out dist --assets-out build-assets
"$BT/aapt2" compile --dir app/res -o build/res.zip
"$BT/aapt2" link -o build/app-unsigned.apk -I "$AJAR" \
  --manifest app/AndroidManifest.xml -A build-assets build/res.zip
javac -encoding UTF-8 -source 8 -target 8 -cp "$AJAR" -d build/classes \
  app/src/pl/mad3d/skaner/MainActivity.java
"$BT/d8" --lib "$AJAR" --min-api 26 --output build/dex \
  $(find build/classes -name '*.class')
cd build && zip -q app-unsigned.apk -j dex/classes.dex && cd ..
"$BT/zipalign" -f 4 build/app-unsigned.apk build/app-aligned.apk
"$BT/apksigner" sign --ks "$ROOT/debug.keystore" --ks-pass pass:android \
  --key-pass pass:android --out build/skaner-3d.apk build/app-aligned.apk
"$BT/apksigner" verify --verbose build/skaner-3d.apk
"$BT/aapt2" dump badging build/skaner-3d.apk | head -8
ls -lh build/skaner-3d.apk
