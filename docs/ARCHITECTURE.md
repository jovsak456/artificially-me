# Beatrix: how it fits together

The map of Beatrix: every part, how they connect, and how each feature flows. **Keep this up to date with every change** (see CLAUDE.md). A drawn version for the phone lives in `docs/architecture.html` and is republished as an artifact with each change.

_Last updated: 2026-12-09 (quick capture: dictated notes become Don't miss items with time, place and reminders)._

## 1. The parts and how they connect

```mermaid
flowchart TB
  subgraph PHONE["📱 iPhone: Beatrix app (Expo / React Native)"]
    UI["Home screen<br/>Talk · Briefing · From Sam · Places · Activity"]
    GEO["Geofencing<br/>(background location)"]
    STT["Speech recognition<br/>(on-device)"]
    PLAY["Voice<br/>(iPhone Serena Premium;<br/>optional cloud voice)"]
    CAL["Calendar"]
    CON["Contacts"]
    NOTI["Notifications<br/>(local + push)"]
    STORE[("Phone storage<br/>places, settings, log")]
  end

  subgraph MAC["💻 Mac"]
    MS["Beatrix Sync app<br/>(smith-messages.js, every 5 min, launchd;<br/>Full Disk Access for this app only)"]
    CHAT[("Messages chat.db")]
    MAIL[("Mail index<br/>(work inbox)")]
  end

  SC["📲 iPhone Shortcuts<br/>'message from Sam' automation"]

  subgraph CF["☁️ Cloudflare (free plan): Beatrix hub"]
    HUB["Worker: hub/src/app.js"]
    KV[("KV storage<br/>memory, texts, items,<br/>signals, briefing, diag")]
    AI["Workers AI<br/>Deepgram Aura 2 voice"]
    CRON["Crons<br/>09:00 UTC journal<br/>every 5 min due pushes"]
  end

  subgraph OUT["🌐 Outside services"]
    CLAUDE["Anthropic Claude<br/>Sonnet 5.5 + web search"]
    METEO["Open-Meteo<br/>weather (free)"]
    EXPO["Expo push → Apple APNs"]
    EAS["Expo EAS<br/>builds + updates"]
    GH["GitHub<br/>code, tests"]
  end

  UI -- "ask · briefing · sync · signals" --> HUB
  PLAY -- "speak (MP3)" --> HUB
  GEO --> NOTI
  GEO -- "leaving / arrived" --> HUB
  STT --> UI
  CAL --> UI
  CON --> UI
  UI --> STORE
  CHAT --> MS -- "texts (both sides)" --> HUB
  MAIL --> MS -- "new email" --> HUB
  SC -- "her new texts" --> HUB
  HUB <--> KV
  HUB --> AI
  HUB --> CLAUDE
  HUB --> METEO
  HUB --> EXPO --> NOTI
  CRON --> HUB
  GH -. "deploy" .-> HUB
  GH -. "build / update" .-> EAS -. "install / OTA" .-> PHONE
```

| Part | Where | What it does |
|---|---|---|
| Beatrix app | `phone/` | Talk, briefing, places and reminders, texts on arrival, "From Sam" items, settings |
| Beatrix hub | `hub/` on Cloudflare Workers | Beatrix's brain (Claude), voice (Workers AI), memory, texts and items, pushes, briefing, journal |
| Mac sync | `mac/` | Sends the 1-to-1 conversation with one contact (Messages) and new work email (Mail) to the hub; setup: `docs/MAC-SETUP.md` |
| Shortcuts automation | iPhone Shortcuts (setup in `docs/TEXTS.md`) | Forwards her new texts to the hub instantly |

## 2. Talking to Beatrix

```mermaid
sequenceDiagram
  actor You
  participant App as Beatrix app
  participant Hub as Hub (/ask)
  participant C as Claude Sonnet 5.5
  participant V as Workers AI voice
  You->>App: Hold to talk (or type)
  App->>App: On-device speech → text
  App->>Hub: question + recent turns + time, places, calendar (7 days)
  Hub->>Hub: add memory profile, recent journal, items from texts
  Hub->>C: prompt + tools
  loop up to 4 rounds
    C-->>Hub: tool calls (reminders, calendar, texts, memory, web search…)
    Hub->>Hub: run memory/items tools, turn place/calendar tools into actions
  end
  C-->>Hub: spoken answer
  Hub-->>App: reply + actions
  App->>App: apply actions (places, calendar, Contacts lookup, map search)
  App->>Hub: /speak?check=1 (voice available today?)
  alt available
    App->>Hub: /speak reply
    Hub->>V: text → MP3 (Neptune)
    V-->>App: audio (iPhone voice if no sound within 8–20 s)
  else free daily allowance used up (until midnight UTC)
    App->>App: iPhone voice straight away
  end
```

Beatrix's tools: set/clear a place's task · add place here · add place by address/name · pause/resume a place · text someone on arrival/leaving · add calendar event · **add a note to Don't miss (quick capture)** · tick off an item · remember · forget · recall · web search (max 3).

## 3. Arriving at or leaving a place

```mermaid
flowchart TD
  G["iPhone geofence: enter / exit"] --> P{"planEvent<br/>(phone/src/core.ts)"}
  P -->|repeat or nothing to do| Q["stay quiet (not logged)"]
  P -->|task on arrival| R["notification + speak it (Neptune)"]
  P -->|signal on| S["POST /signal to hub<br/>(retried if offline)"]
  P -->|text on| T["'Text Sam?' notification →<br/>tap → Messages, ready to send"]
  G -->|arrival| F["items from texts tied to this place<br/>→ notification"]
  R & S & T & F --> A["Activity: what Beatrix did"]
```

## 4. Texts and email → never miss a time or place

```mermaid
flowchart TD
  M1["Mac: Messages chat.db<br/>(hers + yours, every 5 min)"] --> IN
  M2["Shortcuts: her new text<br/>(instant)"] --> IN
  M3["Mac: Mail inbox<br/>(every 5 min)"] --> EM["POST /email<br/>new emails only"] --> AN
  IN["POST /messages<br/>merge, drop duplicates"] --> AN["Claude reads the conversation<br/>→ add / update / done / drop"]
  AN --> ITEMS[("Items in KV<br/>task · plan · info<br/>when · where · place · lead time")]
  ITEMS --> PN["Push now:<br/>new item · 'Changed: now 6:30'"]
  CR["Cron every 5 min"] --> DUE{"time to remind?<br/>plans: lead time before<br/>tasks: at the time"}
  ITEMS --> DUE --> PD["Push reminder"]
  ITEMS --> SYNC["App /sync →<br/>Don't miss card · + Add to calendar<br/>arrival reminders at the place"]
  ITEMS --> CTX["Beatrix mentions them in answers<br/>and the morning briefing"]
```

## 5. Morning briefing

```mermaid
sequenceDiagram
  participant N as 07:30 notification
  participant App as Beatrix app
  participant Hub as Hub (/briefing)
  participant W as Open-Meteo
  participant C as Claude
  N->>App: tap (or first open before noon)
  App->>Hub: date, time, rough location, places, calendar
  alt already written today
    Hub-->>App: cached text (free)
  else
    Hub->>W: today's weather
    Hub->>C: profile, today's plans/items, calendar, journal, reminders, weather
    C-->>Hub: 4–7 spoken sentences
    Hub-->>App: text (cached for the day)
  end
  App->>Hub: /speak → Neptune reads it
  App->>App: mark played only after it's spoken
```

## 6. Memory and the nightly journal

```mermaid
flowchart LR
  ASK["Conversations<br/>(not private ones)"] --> LOG[("exchanges")]
  SIG["Movements"] --> J
  LOG --> J["Cron 09:00 UTC:<br/>Claude writes the journal"]
  J --> MEM[("Memory in KV<br/>core profile (≤50, always sent, cached)<br/>notes (searched with recall)<br/>journal (daily)")]
  TALK["remember / forget tools"] --> MEM
  MEM --> PAGE["Hub page: browse, search,<br/>delete, export"]
```

## 7. Building and shipping

```mermaid
flowchart LR
  DEV["Claude Code session<br/>(branch claude/…)"] --> T["tests: phone 34, hub 42, mac 3<br/>(+ GitHub Actions)"]
  T --> PR["Pull request → you merge"]
  DEV --> D1["wrangler deploy → hub live"]
  DEV --> D2["eas update → app JS on next open"]
  DEV --> D3["eas build (new native module)<br/>→ install link"]
```

## Hub endpoints

| Method | Path | Used by | Purpose |
|---|---|---|---|
| POST | `/ask` | App | Talk to Beatrix (Claude + tools) |
| GET | `/speak` | App | Text → Neptune MP3 |
| POST | `/briefing` | App | Morning briefing (cached per day) |
| POST | `/sync` | App | Share places + push token, get items from texts |
| POST | `/followups/done` | App | Tick an item off |
| POST | `/signal` | App | Leaving / arrived signals |
| POST | `/messages` | Mac, Shortcuts | Texts in |
| POST | `/email` | Mac | New emails in (Mail app) |
| GET | `/memories`, POST `/memories/delete` | Hub page | Memory manager |
| POST | `/journal/run` | Hub page | Write the journal now |
| GET | `/signals` | Hub page | Recent movements |
| GET | `/`, `/health`, `/diag` | You, Claude | Hub page, status, diagnostics (no content) |
| GET | `/mac/install.sh`, `/mac/smith-messages.js` | Mac setup | The Mac installer and script (no secrets; served by the hub since the repo is private) |

All except `/`, `/health`, `/diag` and `/mac/…` need the hub passphrase.

## Where data lives

| Data | Where | Kept |
|---|---|---|
| Places, settings, activity, chat turns | iPhone app storage | On the phone |
| Calendar, contacts | iPhone | Read when needed, never stored on the hub |
| Memory (profile, notes, journal) | Cloudflare KV | Until deleted (≤5,000) |
| Texts with Sam, items from texts and email | Cloudflare KV | Last 1,000 messages; open items + last 100 closed |
| Emails (sender, subject, first lines) | Cloudflare KV | Last 500 |
| Signals, briefing, diagnostics | Cloudflare KV | Last 200 / 7 days / 40 |
| Secrets (Claude key, passphrase) | Cloudflare dashboard | Never in code or chat |

## Running costs

| What | Cost |
|---|---|
| Cloudflare Workers, KV, crons, Workers AI voice | Free plan. The Neptune voice has a small free daily allowance; once it's used up the hub pauses the voice until midnight UTC and Beatrix uses the iPhone voice |
| Expo builds, updates, push | Free |
| Open-Meteo weather | Free |
| Claude Sonnet 5.5 | Pay per use: conversations, briefing (1/day), journal (1/night), one per batch of texts, web search ≈1¢ per search |
| Apple Developer Program | $99/year |
