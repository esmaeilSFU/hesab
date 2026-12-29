#!/usr/bin/env bash
# Opens the release build on a virtual phone, presses Back, and saves a backup. Used by .github/workflows/play.yml.
# The virtual phone can be slow, so every check waits for its result instead of looking once.
set -euo pipefail
app=ca.paragenic.hesab
mkdir -p shots
picture() { adb exec-out screencap -p > "shots/$1.png"; }
fail() { echo "$1"; picture failed; adb logcat -d | grep -i -E 'capacitor|chromium/|Console|AndroidRuntime|ActivityTaskManager' | tail -80; exit 1; }

# until_true "what is wrong otherwise" command...: tries for about 40 seconds.
until_true() {
  local message=$1; shift
  for _ in $(seq 20); do if "$@"; then return 0; fi; sleep 2; done
  fail "$message"
}
front() { adb shell dumpsys activity activities | grep -E 'ResumedActivity' | grep -q "$app"; }
left() { ! front; }
# The text on the page proves that the web app itself runs, not just an empty window.
read_screen() {
  rm -f shots/ui.xml
  adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 && adb pull /sdcard/ui.xml shots/ui.xml > /dev/null 2>&1
}
# The element whose whole text or label matches the pattern.
find_line() { read_screen && line=$(grep -oiE "<node [^>]*(text|content-desc)=\"$1\"[^>]*>" shots/ui.xml | tail -1) && [ -n "$line" ]; }
gone() { read_screen && ! grep -q "$1" shots/ui.xml; }
sees() { until_true "Can't find \"$1\" on the screen" find_line "$1"; }
press() {
  sees "$1"
  local x y
  read -r x y < <(grep -oE 'bounds="[^"]*"' <<< "$line" | grep -oE '[0-9]+' | tr '\n' ' ' | awk '{print int(($1+$3)/2), int(($2+$4)/2)}')
  adb shell input tap "$x" "$y"; sleep 2
}

adb install -r android/app/build/outputs/apk/release/app-release.apk
adb logcat -c
adb shell am start -W -n "$app/.MainActivity"
until_true "The app did not stay open" front
sees "Start my budget"
picture 1-start

# The button can be below the edge of a small screen: scroll down first.
adb shell input swipe 160 450 160 100 300; sleep 2
# Open "More options", then Back must close it and stay in the app; Back again leaves the app.
press "More options"
sees "Restore from a backup"
picture 2-more-options
adb shell input keyevent 4
until_true "Back did not close the sheet" gone "Restore from a backup"
sleep 3
picture 3-after-back
front || fail "Back left the app instead of closing the sheet"
adb shell input keyevent 4
until_true "Back did not leave the app" left
adb shell monkey -p "$app" -c android.intent.category.LAUNCHER 1 > /dev/null
until_true "The app did not open again" front

# A backup must really arrive on the phone: start a budget, save a backup in Android's save screen, read the file.
press "Start my budget"
press "Skip"
press "OK"
press "Settings"
press "Backup &amp; import.*"
press "Save full backup"
sees "Save"
picture 4-save-screen
press "Save"
backup_there() { adb shell 'cat /sdcard/Download/hesab-backup-*.json 2>/dev/null' > shots/backup.json && [ -s shots/backup.json ]; }
until_true "The backup file is not on the phone" backup_there
sleep 1; backup_there
picture 5-saved
node -e 'const b = JSON.parse(require("fs").readFileSync("shots/backup.json", "utf8")); if (b.app !== "hesab" || !b.data.categories.length) throw new Error("The backup is not complete"); console.log("Backup saved with", b.data.categories.length, "categories")'

if adb logcat -d | grep -A20 "FATAL EXCEPTION"; then echo "The app crashed"; exit 1; fi
echo "The app opens, Back works, and a backup is saved."
