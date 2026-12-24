#!/usr/bin/env bash
# Runs the UI tests on the connected emulator or phone. Build the two APKs
# first (:app:assembleDebug :app:assembleDebugAndroidTest). Pictures: /tmp/shots.
set -euo pipefail
cd "$(dirname "$0")"
node ../server.mjs & trap "kill $!" EXIT
# On a busy machine the server can start after the first test does.
curl -s -o /dev/null --retry 30 --retry-delay 1 --retry-connrefused localhost:4700/__reset
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w net.localhostlabs.crumb.demo.test/androidx.test.runner.AndroidJUnitRunner | tee /tmp/android-tests.txt
mkdir -p /tmp/shots
adb pull /sdcard/Android/data/net.localhostlabs.crumb.demo/files /tmp/shots || true
# am instrument exits 0 also when a test failed.
grep -q "^OK (" /tmp/android-tests.txt
