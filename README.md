# Smith

Smith is a personal assistant — my own take on a "Jarvis" — built a piece at a time and developed mostly from a phone with Claude Code.

## What's here

| Folder | Part of Smith | Status |
|---|---|---|
| [`phone/`](phone) | **Smith for iPhone** (Expo / React Native). Today: location skills — reminds you of a task when you arrive somewhere, tells the hub when you leave or arrive. | Built; waiting on Apple Developer membership for the first iPhone build |
| [`hub/`](hub) | **Smith hub** — the always-on server that other parts of Smith talk to. Today: receives location signals, shows them live, runs a command per signal. | Built; runs anywhere with Node 20+ |
| [`mac/`](mac) | **Smith on your Mac**: sends texts with one person to the hub so Smith can follow up on requests ([docs/TEXTS.md](docs/TEXTS.md)). | Built |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | The plan: what Smith needs and in which order. | Living document |

```
            ┌──────────────── Smith for iPhone ────────────────┐
 GPS ──►    │ geofences → reminders ("You're at the shop: milk") │
            │           → signals ("leaving home")              │──── HTTPS ───► Smith hub ──► dashboard, commands,
            └───────────────────────────────────────────────────┘                (later: voice, memory, skills)
```

## Quick start

```bash
cd phone && npm install && npm test && npm run typecheck
cd hub && npm test && RECEIVER_TOKEN=some-secret npm start   # http://localhost:8787
```

Details: [`phone/README.md`](phone/README.md), [`hub/README.md`](hub/README.md).

## Working on Smith from a phone

1. Open the Claude app → **Code**, start a session on `jovsak456/artificially-me` with the **artificially-me** environment (dependencies install automatically).
2. Ask for a change. Claude works on a `claude/...` branch, runs the tests and pushes.
3. GitHub Actions re-runs the tests on every push; review and merge in the GitHub app.
4. Changes to the phone app's JavaScript reach your iPhone as over-the-air updates (EAS Update) — no rebuild needed unless native modules change.

Guidance for Claude sessions lives in [`CLAUDE.md`](CLAUDE.md).
