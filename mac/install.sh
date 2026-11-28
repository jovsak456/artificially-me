#!/bin/bash
# Beatrix: install the Mac messages sync. Run in Terminal:
#   bash <(curl -fsSL https://smith-hub.smith-hub.workers.dev/mac/install.sh)
# Safe to run again to change settings. Remove with: bash ~/.smith/uninstall.sh
set -euo pipefail

DIR="$HOME/.smith"
RAW="https://smith-hub.smith-hub.workers.dev/mac"
PLIST="$HOME/Library/LaunchAgents/com.smith.messages.plist"
LABEL="com.smith.messages"

echo "Beatrix: messages sync for your Mac"
echo "This reads your texts with one person (Messages) and, if you like, your email (Mail), and sends them to your Beatrix hub."
echo

mkdir -p "$DIR"
chmod 700 "$DIR"
trap 'echo; echo "Setup stopped at line $LINENO. Copy the message above and send it to Claude."' ERR
curl -fsSL "$RAW/smith-messages.js" -o "$DIR/smith-messages.js"

read -r -p "Hub address [https://smith-hub.smith-hub.workers.dev]: " HUB
HUB="${HUB:-https://smith-hub.smith-hub.workers.dev}"
read -r -s -p "Hub passphrase (SMITH_TOKEN; typing is hidden): " TOKEN
echo
read -r -p "Her name, as Beatrix should say it (e.g. Sam): " CONTACT
read -r -p "Her phone number(s) and/or Apple ID email, comma-separated: " HANDLES
read -r -p "Also send your email from the Mail app? (y/n) [y]: " MAIL
MAIL="${MAIL:-y}"
MAILDOMAIN=""
if [[ "$MAIL" =~ ^[Yy] ]]; then
  read -r -p "Only mail sent to this domain (your school address) [simmons.edu]: " MAILDOMAIN
  MAILDOMAIN="${MAILDOMAIN:-simmons.edu}"
fi

/usr/bin/osascript -l JavaScript - "$HUB" "$TOKEN" "$CONTACT" "$HANDLES" "$MAIL" "$MAILDOMAIN" "$DIR/config.json" <<'JXA'
function run(argv) {
  ObjC.import('Foundation');
  const [hubUrl, token, contact, handles, mail, mailDomain, path] = argv;
  const config = { hubUrl, token, contact, handles: handles.split(',').map((h) => h.trim()).filter(Boolean), mail: /^y/i.test(mail), mailDomain };
  $(JSON.stringify(config, null, 2)).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null);
  return '';
}
JXA
chmod 600 "$DIR/config.json"

mkdir -p "$(dirname "$PLIST")"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/osascript</string>
    <string>-l</string>
    <string>JavaScript</string>
    <string>$DIR/smith-messages.js</string>
  </array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$DIR/log.txt</string>
  <key>StandardErrorPath</key><string>$DIR/log.txt</string>
</dict>
</plist>
PLIST

cat > "$DIR/uninstall.sh" <<UNINSTALL
#!/bin/bash
launchctl bootout gui/\$(id -u)/$LABEL 2>/dev/null || true
rm -f "$PLIST"
rm -rf "$DIR"
echo "Beatrix messages sync removed."
UNINSTALL
chmod +x "$DIR/uninstall.sh"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo
echo "Installed. It runs every 5 minutes while the Mac is awake; log: ~/.smith/log.txt"
echo
echo "Last step, needed once: give Full Disk Access to osascript, so it can read Messages:"
echo "  System Settings → Privacy & Security → Full Disk Access → +"
echo "  press Cmd+Shift+G, type /usr/bin/osascript, click Open, and switch it on."
echo
echo "Then run this to check it works (it sends the last 14 days the first time):"
echo "  launchctl kickstart -k gui/\$(id -u)/$LABEL; sleep 15; tail -3 ~/.smith/log.txt"
