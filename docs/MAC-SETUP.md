# Mac setup checklist

Do this once at the Mac. It connects your **texts with Sam** (Messages) and your **work email** (Mail) to Beatrix. About 10 minutes.

Easiest: open this Claude chat on the Mac (claude.ai/code) and say "I'm at my Mac". Claude can walk you through it, or, if you allow this chat to connect to your Mac, run the steps for you. Only step 4 must be done by you.

1. **Messages:** open the Messages app and check your conversation with Sam is there. If not: Messages → Settings → iMessage → turn on **Enable Messages in iCloud**.
2. **Mail:** open the Mail app and check your work inbox is there. If not: Mail → Settings → Accounts → **+** → Microsoft Exchange, and sign in with your work address.
3. **Install** (Terminal):
   ```bash
   bash <(curl -fsSL https://smith-hub.smith-hub.workers.dev/mac/install.sh)
   ```
   Answer: hub address (press Enter), hub passphrase, her name, her phone number(s), `y` for email, and your email domain (the part after @, e.g. company.com).
4. **Allow access** (you must do this yourself): System Settings → Privacy & Security → **Full Disk Access** → **+** → press **Cmd+Shift+G**, type `~/Applications`, choose **Beatrix Sync**, **Open**, switch it on. This gives access to Beatrix's small sync app only. If you added `osascript` there earlier, remove it with **−**.
5. **Check:**
   ```bash
   launchctl kickstart -k gui/$(id -u)/com.smith.messages; sleep 20; tail -3 ~/.smith/log.txt
   ```
   You should see something like `Texts: sent 42. Email: sent 17.` (the first run sends the last 14 days of texts and 3 days of email).

**What this permission means:** Full Disk Access lets the Beatrix Sync app read protected data on your Mac (Messages, Mail and more). The app only reads your 1-to-1 chat with one person and inbox mail to your work or school address, and only sends them to your own hub (then Anthropic's Claude to find requests and deadlines). Switch it off any time in the same list. If it's work email, check your employer's policy first: email details go to your hub and to Anthropic's Claude.

Afterwards it runs every 5 minutes while the Mac is awake. Log: `~/.smith/log.txt`. Remove: `bash ~/.smith/uninstall.sh`.
