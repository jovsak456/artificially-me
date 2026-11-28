# Beatrix on your Mac: messages sync

Sends your texts with one person (e.g. your wife), both hers and yours, and optionally your email from the Mail app (e.g. your Simmons inbox), to your Beatrix hub, so Beatrix can keep track of what's asked and planned and follow up with you. Step-by-step: `docs/MAC-SETUP.md`.

- Reads `~/Library/Messages/chat.db` for the 1-to-1 conversation only (no group chats). Read-only: it never sends or changes messages.
- Uses only tools built into macOS: `osascript`, `sqlite3`, `curl`.
- First run sends the last 14 days; after that only new messages. Runs every 5 minutes while the Mac is awake and catches up after sleep.

## Install

1. Open the Messages app on the Mac and check your conversation with her is there. If it isn't, turn on **Messages → Settings → iMessage → Enable Messages in iCloud**.
2. Open **Terminal** and paste:
   ```bash
   bash <(curl -fsSL https://raw.githubusercontent.com/jovsak456/artificially-me/master/mac/install.sh)
   ```
   It asks for the hub address, your hub passphrase, her name, and her phone number(s) / Apple ID email.
3. Give **Full Disk Access** to `/usr/bin/osascript`: **System Settings → Privacy & Security → Full Disk Access → +**, press **Cmd+Shift+G**, type `/usr/bin/osascript`, **Open**, switch it on. (Apple protects the Messages database, so this step can only be done by you.)
4. Check it: `launchctl kickstart -k gui/$(id -u)/com.smith.messages; sleep 15; tail -3 ~/.smith/log.txt` should say "Sent N message(s)". (A manual `--dry-run` from Terminal only works if Terminal itself has Full Disk Access.)

## Day to day

- Log: `~/.smith/log.txt`
- Change settings: run the install command again.
- Remove: `bash ~/.smith/uninstall.sh`

## Tests (in the repo)

```bash
node --test mac/test.js
```
