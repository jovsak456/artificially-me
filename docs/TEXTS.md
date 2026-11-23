# Smith follows up on texts

Smith can keep track of what one person (e.g. your wife) asks you in texts, and follow up with you at the right time or place.

## How it works

1. Her messages (and, from the Mac, your replies) reach your Smith hub.
2. For each new batch, Smith (Claude Sonnet 5.5) updates a list of **open requests**: "Pick up milk" (at the Shop), "Call the plumber" (tomorrow 9:00). Requests are closed when your replies or hers show they're handled.
3. Your iPhone shows them on Smith's home screen ("From Sam"), reminds you when you arrive at the place, notifies you at the due time, and Smith mentions them in conversation and the morning briefing. Tick one off on the home screen, or tell Smith "I got the milk".

Messages and requests are kept on your hub only (last 1,000 messages). Cost: one small Claude request per batch of new messages.

Apple doesn't let iPhone apps read Messages, so the messages come from two places. Use either or both; duplicates are ignored.

## A. iPhone Shortcuts automation (instant, her messages only)

In the **Shortcuts** app:

1. **Automation** tab → **+** → **Message**.
2. **Sender** → choose her contact. Leave **Message Contains** empty. Choose **Run Immediately** (and turn off **Notify When Run**) → **Next**.
3. **New Blank Automation** → add the action **Get Contents of URL**:
   - URL: `https://smith-hub.smith-hub.workers.dev/messages`
   - Tap the arrow (›) to show more: **Method** `POST`
   - **Headers** → Add new header: key `Authorization`, value `Bearer ` followed by your hub passphrase (one space after Bearer).
   - **Request Body** `JSON`, add two fields:
     - Text `contact` = her name, e.g. `Sam`
     - Text `text` = tap the field, choose the **Shortcut Input** variable, then tap it and choose **Content**.
4. **Done**.

Test: ask her to text you something like "can you pick up bread?". Within a minute it appears on Smith's home screen (open Smith, or pull up the hub page).

## B. Mac (your replies and history too)

See [`mac/README.md`](../mac/README.md). In short, in Terminal on the Mac:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/jovsak456/artificially-me/master/mac/install.sh)
```

then give **Full Disk Access** to `/usr/bin/osascript`. It runs every 5 minutes while the Mac is awake.

## Limits

- Timed reminders are scheduled when Smith on the iPhone checks in with the hub (when you open it, or after you talk to Smith). A request that arrives while the app stays closed shows up next time you open it; instant push notifications are a later step.
- Only 1-to-1 conversations (no group chats).
- It's her words being analysed; worth letting her know.
