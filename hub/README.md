# Beatrix hub

The always-on part of Beatrix. The phone app talks to it to:

- **ask Beatrix** (`POST /ask`): your question goes to Claude (Sonnet 5.5) with Beatrix's personality, and the reply comes back to be spoken;
- **report location signals** (`POST /signal`): "leaving Home", "arrived at Gym".

The same code runs in two places:

| Where | Entry point | Storage | Cost |
|---|---|---|---|
| Cloudflare Workers (the real hub) | `src/worker.js` | Workers KV | Free plan |
| Your own computer / any Node 20+ host | `server.js` | Memory + `signals.jsonl` | — |

The only running cost is Claude usage, billed per question by Anthropic.

## Endpoints

| Method | Path | Auth | What |
|---|---|---|---|
| `POST` | `/ask` | token | `{ "text": "…", "history": [{ "role": "user"\|"assistant", "text": "…" }], "localTime": "…" }` → `{ "reply": "…" }` |
| `POST` | `/signal` | token | Location signal (format below) |
| `GET` | `/signals` | token | Recent signals as JSON |
| `GET` | `/memories` | token | Everything Beatrix remembers; `?q=words` searches notes and journal |
| `POST` | `/memories/delete` | token | `{ "id": "m12" }` |
| `GET` | `/speak` | token | `?text=…&voice=neptune` → MP3 in that voice (Deepgram Aura 2 on Workers AI) |
| `POST` | `/briefing` | token | `{ localDate, localTime, latitude?, longitude?, units, places, trackingOn, refresh? }` → today's spoken briefing (cached per day) |
| `POST` | `/journal/run` | token | Write the journal now (normally nightly at 09:00 UTC) |
| `GET` | `/` | — | Dashboard (asks for the token, then shows signals live) |
| `GET` | `/health` | — | `{ ok, brain, locked }` |

"token" means the request must send `Authorization: Bearer <SMITH_TOKEN>`. On Cloudflare the hub refuses private endpoints entirely until `SMITH_TOKEN` is set, so nobody else can spend your Claude credit.

## Deploy to Cloudflare

1. Create the KV namespace once and put its id in `wrangler.toml`:
   `npx wrangler@4.166.0 kv namespace create SMITH_KV`
2. `npm run deploy`
3. In the Cloudflare dashboard → **Workers & Pages → smith-hub → Settings → Variables and Secrets**, add two **Secrets**:
   - `ANTHROPIC_API_KEY`: your Claude API key from console.anthropic.com
   - `SMITH_TOKEN`: a long passphrase; enter the same one in the Beatrix app's settings

## Run locally

```bash
npm install
SMITH_TOKEN=some-secret ANTHROPIC_API_KEY=sk-ant-… npm start     # http://localhost:8787
```

Extra options for local runs: `ON_SIGNAL` (a shell command run per signal, details in `SIGNAL_*` env vars), `LOG_FILE` (default `signals.jsonl`), `PORT`.

## Signal format

```json
{
  "id": "m3x1k2ab12cd",
  "event": "leaving",
  "place": { "id": "…", "name": "Home", "latitude": 52.3702, "longitude": 4.8952 },
  "task": "Lock the door",
  "device": "My phone",
  "timestamp": "2026-11-21T08:00:00.000Z"
}
```

## Beatrix's memory

`src/memory.js` and `src/stores.js`. Three kinds, all in Workers KV:

- **core**: up to 50 essentials, sent with every question in a cached part of the prompt;
- **note**: long-term facts (up to 5,000 memories in total), found with the `recall` tool's word search;
- **journal**: one entry per day, written by `src/journal.js` from the day's conversations and location signals.

Questions marked `private` by the app are answered but never written to the journal.

## Beatrix's personality

`src/smith.js` holds the system prompt, model and request settings. Keep the system prompt free of dates and other per-request values so it can be cached; the user's local time is added to each question instead.

## Tests

```bash
npm test
```
