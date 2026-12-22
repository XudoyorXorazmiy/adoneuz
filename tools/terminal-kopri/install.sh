#!/bin/bash
# adone Face ID ko'prigini shu Mac'ga o'rnatadi (har 2 daqiqada, launchd). Sirlar Keychain'da bo'lishi kerak:
#   security add-generic-password -U -s adone-terminal -a admin -w      ← terminal paroli (egasi o'zi kiritadi)
#   adone-kopri/kalit — qurilma kaliti (Sozlamalar → Qurilmalar'dagi manzil oxiridagi kalit)
set -e
cd "$(dirname "$0")"
APP="$HOME/Library/Application Support/adone-kopri"
mkdir -p "$APP"
cp kopri.py "$APP/kopri.py"
if [ ! -x "$APP/facecrop" ] || [ facecrop.swift -nt "$APP/facecrop" ]; then swiftc -O facecrop.swift -o "$APP/facecrop"; fi
PY=$(command -v /opt/homebrew/bin/python3 || command -v /usr/local/bin/python3 || echo /usr/bin/python3)  # /usr/bin/python3 Xcode litsenziyasisiz ishlamaydi
PL="$HOME/Library/LaunchAgents/uz.adone.kopri.plist"
cat > "$PL" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>uz.adone.kopri</string>
  <key>ProgramArguments</key><array><string>$PY</string><string>$APP/kopri.py</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartInterval</key><integer>120</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/adone-kopri.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/adone-kopri.log</string>
</dict></plist>
PLIST
launchctl bootout "gui/$(id -u)/uz.adone.kopri" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PL"
echo "o'rnatildi: $PL (jurnal ~/Library/Logs/adone-kopri.log)"
