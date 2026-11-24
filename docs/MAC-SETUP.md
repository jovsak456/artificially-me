# Mac setup checklist

Do this once at the Mac. It connects your **texts with Sam** (Messages) and your **Simmons email** (Mail) to Beatrix. About 10 minutes.

Easiest: open this Claude chat on the Mac (claude.ai/code) and say "I'm at my Mac". Claude can walk you through it, or, if you allow this chat to connect to your Mac, run the steps for you. Only step 4 must be done by you.

1. **Messages:** open the Messages app and check your conversation with Sam is there. If not: Messages → Settings → iMessage → turn on **Enable Messages in iCloud**.
2. **Mail:** open the Mail app and check your Simmons inbox is there. If not: Mail → Settings → Accounts → **+** → Microsoft Exchange, and sign in with your Simmons address.
3. **Install** (Terminal):
   ```bash
   bash <(curl -fsSL https://raw.githubusercontent.com/jovsak456/artificially-me/master/mac/install.sh)
   ```
   Answer: hub address (press Enter), hub passphrase, her name, her phone number(s), `y` for email, and your email domain (press Enter for simmons.edu).
4. **Allow access** (you must do this yourself): System Settings → Privacy & Security → **Full Disk Access** → **+** → press **Cmd+Shift+G**, type `/usr/bin/osascript`, **Open**, switch it on.
5. **Check:**
   ```bash
   launchctl kickstart -k gui/$(id -u)/com.smith.messages; sleep 20; tail -3 ~/.smith/log.txt
   ```
   You should see something like `Texts: sent 42. Email: sent 17.` (the first run sends the last 14 days of texts and 3 days of email).

Afterwards it runs every 5 minutes while the Mac is awake. Log: `~/.smith/log.txt`. Remove: `bash ~/.smith/uninstall.sh`.
