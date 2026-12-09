# Beatrix on your Mac: messages sync

Sends your texts with one person (e.g. your wife), both hers and yours, and optionally your email from the Mail app (e.g. your Simmons inbox), to your Beatrix hub, so Beatrix can keep track of what's asked and planned and follow up with you. Step-by-step: `docs/MAC-SETUP.md`.

- Reads `~/Library/Messages/chat.db` for the 1-to-1 conversation only (no group chats). Read-only: it never sends or changes messages.
- Uses only tools built into macOS (`osacompile`, `sqlite3`, `curl`). The installer builds a small background launcher app, **Beatrix Sync**, that runs `~/.smith/smith-messages.js`, so Full Disk Access can be limited to it and script updates don't need the permission granted again.
- First run sends the last 14 days; after that only new messages. Runs every 5 minutes while the Mac is awake and catches up after sleep.

## Install

1. Open the Messages app on the Mac and check your conversation with her is there. If it isn't, turn on **Messages → Settings → iMessage → Enable Messages in iCloud**.
2. Open **Terminal** and paste:
   ```bash
   bash <(curl -fsSL https://smith-hub.smith-hub.workers.dev/mac/install.sh)
   ```
   It asks for the hub address, your hub passphrase, her name, and her phone number(s) / Apple ID email.
3. Give **Full Disk Access** to the **Beatrix Sync** app the installer built (in `~/Applications`): **System Settings → Privacy & Security → Full Disk Access → +**, press **Cmd+Shift+G**, type `~/Applications`, choose **Beatrix Sync**, **Open**, switch it on. Only this app gets access, not every script on the Mac. (Apple protects the Messages and Mail data, so this step can only be done by you.)
4. Check it: `launchctl kickstart -k gui/$(id -u)/com.smith.messages; sleep 15; tail -3 ~/.smith/log.txt` should say "Sent N message(s)". (A manual `--dry-run` from Terminal only works if Terminal itself has Full Disk Access.)

## Day to day

- Log: `~/.smith/log.txt`
- Change settings: run the install command again.
- Remove: `bash ~/.smith/uninstall.sh`

## Tests (in the repo)

```bash
node --test mac/test.js
```
