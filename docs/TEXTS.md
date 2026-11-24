# Beatrix follows up on texts (and email)

Beatrix can keep track of what one person (e.g. your wife) asks you in texts, and follow up with you at the right time or place.

## How it works

1. Her messages (and, from the Mac, your replies) reach your Beatrix hub.
2. For each new batch, Beatrix (Claude Sonnet 5.5) keeps a list of everything you shouldn't miss, with exact times and places:
   - **To do**: "Pick up milk" (at the Shop), "Call the plumber" (tomorrow 9:00);
   - **Plans**: "Dinner at Mom's", Saturday 6:30 PM, Mom's house; you're reminded ahead of time (30 minutes, or more when travel is involved);
   - **Notes**: "School is closed Monday".
   When she changes a time or place, the same item is updated and you get a "Changed" alert. Items close when your replies or hers show they're handled.
3. Your iPhone shows them on Beatrix's home screen ("From Sam", soonest first, with 🕒 time and 📍 place). New items and changes are pushed at once; plans are pushed ahead of time and tasks at their time; tasks tied to a place remind you when you arrive. Plans have **+ Add to calendar**. Beatrix mentions them in conversation and reads today's plans in the morning briefing. Tick one off on the home screen, or tell Beatrix "I got the milk".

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

Test: ask her to text you something like "can you pick up bread?". Within a minute it appears on Beatrix's home screen (open Beatrix, or pull up the hub page).

## B. Mac (your replies and history too)

See [`mac/README.md`](../mac/README.md). In short, in Terminal on the Mac:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/jovsak456/artificially-me/master/mac/install.sh)
```

then give **Full Disk Access** to `/usr/bin/osascript`. It runs every 5 minutes while the Mac is awake.

## Limits

- Only 1-to-1 conversations (no group chats).
- It's her words being analysed; worth letting her know.

## Email

The Mac script can also read your **Simmons email** from the Mac's Mail app (sender, subject, date and the first lines). Beatrix turns deadlines, meetings, times and places into the same "Don't miss" items, marked "· email". Newsletters and mass mail are ignored unless they contain something that clearly applies to you. Set it up with the Mac install (it asks); see `docs/MAC-SETUP.md`.
