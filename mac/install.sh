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
rm -f "$DIR/state.json"  # start over: re-send recent texts/email (the hub ignores duplicates)
trap 'echo; echo "Setup stopped at line $LINENO. Copy the message above and send it to Claude."' ERR
curl -fsSL "$RAW/smith-messages.js" -o "$DIR/smith-messages.js"

# Build a small app, "Beatrix Sync", that runs the script. Full Disk Access is granted to
# this app only (not to osascript, which would open the door for every script on the Mac).
# The app is a fixed launcher for ~/.smith/smith-messages.js, so updating the script later
# doesn't change the app and doesn't need the permission granted again.
APPDIR="$HOME/Applications"
APP="$APPDIR/Beatrix Sync.app"
LAUNCHER_VERSION=2
mkdir -p "$APPDIR"
REBUILT=0
if [ ! -d "$APP" ] || [ "$(cat "$DIR/.launcher-version" 2>/dev/null)" != "$LAUNCHER_VERSION" ]; then
  rm -rf "$APP"
  cat > "$DIR/launcher.js" <<'LAUNCHER'
function run() {
  ObjC.import('Foundation');
  const app = Application.currentApplication();
  app.includeStandardAdditions = true;
  const home = ObjC.unwrap($.NSHomeDirectory());
  return app.doShellScript(`/usr/bin/osascript -l JavaScript '${home}/.smith/smith-messages.js'`);
}
LAUNCHER
  /usr/bin/osacompile -l JavaScript -o "$APP" "$DIR/launcher.js"
  /usr/bin/plutil -replace LSUIElement -bool true "$APP/Contents/Info.plist"
  /usr/bin/plutil -replace CFBundleIdentifier -string "com.artificiallyme.beatrix-sync" "$APP/Contents/Info.plist"
  /usr/bin/plutil -replace CFBundleName -string "Beatrix Sync" "$APP/Contents/Info.plist"
  /usr/bin/codesign --force --deep --sign - "$APP" 2>/dev/null
  echo "$LAUNCHER_VERSION" > "$DIR/.launcher-version"
  REBUILT=1
fi

read -r -p "Hub address [https://smith-hub.smith-hub.workers.dev]: " HUB
HUB="${HUB:-https://smith-hub.smith-hub.workers.dev}"
read -r -s -p "Hub passphrase (SMITH_TOKEN; typing is hidden): " TOKEN
echo
read -r -p "Her name, as Beatrix should say it (e.g. Sam): " CONTACT
read -r -p "Her phone number, e.g. 555 123 4567 (if she also texts from an email, add it after a comma): " HANDLES
echo "Email: sender, subject and first lines of inbox mail go to your hub and Claude. If it is work email, check your employer allows this."
read -r -p "Also send your email from the Mail app? (y/n) [n]: " MAIL
MAIL="${MAIL:-n}"
MAILDOMAIN=""
if [[ "$MAIL" =~ ^[Yy] ]]; then
  read -r -p "Only mail sent to this domain, the part after @ (e.g. company.com), or Enter for all mail: " MAILDOMAIN
  MAILDOMAIN="${MAILDOMAIN#*@}"
fi

/usr/bin/osascript -l JavaScript - "$HUB" "$TOKEN" "$CONTACT" "$HANDLES" "$MAIL" "$MAILDOMAIN" "$DIR/config.json" <<'JXA'
function run(argv) {
  ObjC.import('Foundation');
  const [hubUrl, token, contact, handles, mail, mailDomain, path] = argv;
  // Join digit groups typed with commas ("563,599,9274") back into one number.
  const parts = handles.split(',').map((h) => h.trim()).filter(Boolean);
  const list = [];
  for (const p of parts) {
    const digits = p.replace(/\D/g, '');
    const prev = list[list.length - 1];
    if (!p.includes('@') && digits.length < 7 && prev !== undefined && !prev.includes('@') && prev.replace(/\D/g, '').length < 10) list[list.length - 1] = prev + digits;
    else list.push(p);
  }
  const config = { hubUrl, token, contact, handles: list, mail: /^y/i.test(mail), mailDomain };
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
    <string>$APP/Contents/MacOS/applet</string>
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
rm -rf "$DIR" "$APP"
echo "Beatrix sync removed. Also remove Beatrix Sync from System Settings → Privacy & Security → Full Disk Access."
UNINSTALL
chmod +x "$DIR/uninstall.sh"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo
echo "Installed. It runs every 5 minutes while the Mac is awake; log: ~/.smith/log.txt"
echo
if [ "$REBUILT" = 1 ]; then
  echo "Last step: give Full Disk Access to the Beatrix Sync app (only this app):"
  echo "  System Settings → Privacy & Security → Full Disk Access → +"
  echo "  press Cmd+Shift+G, type ~/Applications, choose \"Beatrix Sync\", click Open, and switch it on."
  echo "  (If Beatrix Sync is already in the list from an earlier install, remove it with − and add it again.)"
  echo "  If you added osascript earlier, select it in that list and remove it with −."
fi
echo
echo "Then run this to check it works (it sends the last 14 days the first time):"
echo "  launchctl kickstart -k gui/\$(id -u)/$LABEL; sleep 15; tail -3 ~/.smith/log.txt"
