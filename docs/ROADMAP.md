# Smith roadmap

Smith grows as a set of small, working pieces. Each step should be usable on its own and testable from a phone.

## Shape of the system

- **Smith for iPhone** (`phone/`) — senses (location, later microphone), speaks, shows notifications. Talks to the hub.
- **Smith hub** (`hub/`) — always on. Receives events, keeps memory, runs skills, talks to the language model, speaks back.
- **Skills** — small, self-contained abilities (location reminders, calendar, home control…). Each one: what triggers it, what it does, tests.

## Milestones

### 1. Location skill — *built, first iPhone build done*
- [x] Geofenced arrival reminders and leaving/arrived signals (`phone/`)
- [x] Hub receives signals, dashboard, per-signal command (`hub/`)
- [x] Expo project, cloud builds and over-the-air updates configured
- [x] Apple Developer membership → App Store Connect API key → register iPhone → first `preview` build
- [ ] Try it out on the iPhone: places, arrival reminders, test signal
- [ ] Host the hub somewhere always-on (or send signals to ntfy.sh as a phone-only alternative)

### 2. Smith speaks
- [x] Spoken reminders on the phone using the iPhone's built-in Enhanced/Premium voices (free, on-device)
- [x] Voice picker with pitch/speed and preview in Settings
- [ ] Pick and tune Smith's voice on the phone: calm, warm, measured, American
- [ ] Later: an original designed voice from a voice-design service (e.g. ElevenLabs Voice Design), used by the hub

Voice rule: Smith's voice is **original**. No cloning or imitating a real person's or a character actor's voice.

### 3. Smith listens and talks back
- [ ] Push-to-talk in the phone app → speech-to-text
- [ ] Hub sends the text to a language model with Smith's personality and the available skills as tools
- [ ] Reply spoken back in Smith's voice
- [ ] Later: wake word ("Smith"), hands-free

### 4. Smith remembers
- [ ] Hub stores notes, preferences and past events (start with SQLite)
- [ ] Skills can read and write memory ("remind me next time I'm at the shop…")

### 5. More skills
- [ ] Calendar and email (e.g. Microsoft 365 / Google)
- [ ] Home automation (Home Assistant)
- [ ] Daily briefing

## Decisions so far

| Decision | Why |
|---|---|
| Expo / React Native for the phone | One codebase, cloud builds and OTA updates — workable without a computer |
| Zero-dependency Node for the hub | Runs anywhere, nothing to maintain until we need more |
| Plain JSON webhooks between parts | Easy to test, and any other service can join in |
| Develop from the phone with Claude Code | Sessions start ready via the `artificially-me` cloud environment |
