#!/usr/bin/env bash
# Opens the release build on a virtual phone, takes pictures and presses Back. Used by .github/workflows/play.yml.
set -euo pipefail
app=io.github.esmaeilsfu.hesab
mkdir -p shots
front() { adb shell dumpsys activity activities | grep -E 'ResumedActivity' | grep -q "$app"; }

adb install -r android/app/build/outputs/apk/release/app-release.apk
adb logcat -c
adb shell am start -W -n "$app/.MainActivity"
sleep 15
adb exec-out screencap -p > shots/1-start.png
front || { echo "The app did not stay open"; adb logcat -d | tail -150; exit 1; }

# The text on the page proves that the web app itself runs, not just an empty window.
adb shell uiautomator dump /sdcard/ui.xml > /dev/null
adb pull /sdcard/ui.xml shots/ui.xml
grep -q "Start my budget" shots/ui.xml || { echo "The start screen is missing"; adb logcat -d | grep -i -E 'capacitor|chromium|AndroidRuntime' | tail -80; exit 1; }

# The button can be below the edge of a small screen: scroll down and read the page again.
adb shell input swipe 160 450 160 100 300; sleep 2
adb shell uiautomator dump /sdcard/ui.xml > /dev/null
adb pull /sdcard/ui.xml shots/ui.xml
# Open "More options", then Back must close it and stay in the app; Back again leaves the app.
read -r x y < <(grep -oE 'text="More options"[^>]*bounds="[^"]*"' shots/ui.xml | head -1 | grep -oE '[0-9]+' | tail -4 | tr '\n' ' ' | awk '{print int(($1+$3)/2), int(($2+$4)/2)}')
adb shell input tap "$x" "$y"; sleep 3
adb exec-out screencap -p > shots/2-more-options.png
adb shell uiautomator dump /sdcard/ui.xml > /dev/null; adb pull /sdcard/ui.xml shots/ui2.xml
grep -q "Restore from a backup" shots/ui2.xml || { echo "More options did not open"; exit 1; }
adb shell input keyevent 4; sleep 3
adb exec-out screencap -p > shots/3-after-back.png
front || { echo "Back left the app instead of closing the sheet"; exit 1; }
adb shell uiautomator dump /sdcard/ui.xml > /dev/null; adb pull /sdcard/ui.xml shots/ui3.xml
if grep -q "Restore from a backup" shots/ui3.xml; then echo "Back did not close the sheet"; exit 1; fi
adb shell input keyevent 4; sleep 3
if front; then echo "Back did not leave the app"; exit 1; fi
adb shell monkey -p "$app" -c android.intent.category.LAUNCHER 1 > /dev/null; sleep 2
adb logcat -d | grep -A20 "FATAL EXCEPTION" && { echo "The app crashed"; exit 1; }
echo "The app opens, and Back works."
