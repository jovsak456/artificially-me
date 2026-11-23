# Beatrix roadmap

Beatrix grows as a set of small, working pieces. Each step should be usable on its own and testable from a phone.

## Shape of the system

- **Beatrix for iPhone** (`phone/`) — senses (location, later microphone), speaks, shows notifications. Talks to the hub.
- **Beatrix hub** (`hub/`) — always on. Receives events, keeps memory, runs skills, talks to the language model, speaks back.
- **Skills** — small, self-contained abilities (location reminders, calendar, home control…). Each one: what triggers it, what it does, tests.

## Milestones

### 1. Location skill — *built, first iPhone build done*
- [x] Geofenced arrival reminders and leaving/arrived signals (`phone/`)
- [x] Hub receives signals, dashboard, per-signal command (`hub/`)
- [x] Expo project, cloud builds and over-the-air updates configured
- [x] Apple Developer membership → App Store Connect API key → register iPhone → first `preview` build
- [ ] Try it out on the iPhone: places, arrival reminders, test signal
- [x] Host the hub somewhere always-on (Cloudflare Workers)

### 2. Beatrix speaks
- [x] Spoken reminders on the phone using the iPhone's built-in Enhanced/Premium voices (free, on-device)
- [x] Voice picker with pitch/speed and preview in Settings
- [ ] Pick and tune Beatrix's voice on the phone: calm, warm, measured, American
- [x] Cloud voice: Deepgram Aura 2 on Cloudflare Workers AI via the hub (`GET /speak`), default Neptune, chosen in Settings; iPhone voice as offline fallback

Voice rule: Beatrix's voice is **original**. No cloning or imitating a real person's or a character actor's voice.

### 3. Beatrix listens and talks back
- [x] Push-to-talk in the phone app → on-device speech-to-text
- [x] Hub sends the text to Claude (Sonnet 5.5) with Beatrix's personality
- [x] Deploy the hub to Cloudflare Workers (free) and connect the app — Beatrix answers by voice
- [x] Beatrix manages place reminders by voice (tools on the hub; the phone applies the changes)
- [x] Add places by address or name (typed in the place editor, or by voice), found with the iPhone's geocoder near the user
- [ ] More skills as tools
- [x] Reply spoken back in Beatrix's voice
- [ ] Later: wake word ("Beatrix"), hands-free

### 4. Beatrix remembers
- [x] Beatrix remembers notes and preferences (remember/forget tools, stored in Workers KV, shown on the hub page)
- [x] Two layers: core profile (always in the cached prompt) + long-term notes looked up with a recall tool
- [x] Nightly journal (Cloudflare cron, 09:00 UTC): summary of the day + new lasting facts; private conversations excluded
- [x] Hub page as memory manager: browse, search, delete, export, run the journal by hand
- [ ] Meaning-based search (Workers AI embeddings) if word search falls short
- [ ] Move memory to D1 if it outgrows KV (needs D1 permission on the Cloudflare token)
- [ ] Memory across skills (e.g. use what Beatrix knows when setting reminders)

### 5. More skills
- [x] Web search (Claude's web_search tool, max 3 per question)
- [x] Requests from texts with one person: iPhone Shortcuts automation and/or Mac sync → hub keeps open follow-ups (time/place) → phone reminds; see docs/TEXTS.md
- [x] Push notifications from the hub (Expo push; APNs key on Expo): new items and changes at once, due ones by a 5-minute cron
- [x] Don't miss times and places from texts: tasks, plans and notes with exact time/place; changes update in place; plans reminded ahead; add plans to the calendar
- [x] Morning briefing: daily notification, spoken summary (weather from Open-Meteo, reminders, plans in memory, yesterday's journal), cached per day
- [x] Calendar: the iPhone's calendars (next 7 days) with each question and in the briefing; Beatrix adds events on request
- [x] Texts on arrival/leaving: notification → Messages with the text ready (Apple requires the user to tap Send); set up by voice or in the place editor, recipient looked up in Contacts
- [ ] Fully automatic texts (Shortcuts automation, or an SMS service from the hub, which costs money)
- [ ] Email (needs an Outlook/Gmail connection; iPhone apps can't read mail)
- [ ] Calendar: move or cancel events
- [ ] Home automation (Home Assistant)

## Decisions so far

| Decision | Why |
|---|---|
| Expo / React Native for the phone | One codebase, cloud builds and OTA updates — workable without a computer |
| Hub as a web-standard handler on Cloudflare Workers (free), also runnable on Node | Always on at no cost; only Claude usage is paid |
| Claude Sonnet 5.5 at low effort for conversation | User's choice: good answers at roughly $4–6/month |
| Plain JSON webhooks between parts | Easy to test, and any other service can join in |
| Develop from the phone with Claude Code | Sessions start ready via the `artificially-me` cloud environment |
