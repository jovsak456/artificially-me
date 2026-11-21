# artificially-me — Location Reminders

Two pieces that work together:

| Folder | What it is |
|---|---|
| [`app/`](app) | A phone app (Expo / React Native, iOS + Android). It uses your phone's GPS to watch places you save. When you **arrive**, it reminds you of the task for that place. When you **leave** (or arrive), it can **send a signal** to another application. |
| [`receiver/`](receiver) | A small, dependency-free Node server that is the "other application": it receives the signals, shows them on a live web page with desktop notifications, and can run any command you like for each signal. |

## How it works

```
 phone GPS ──► OS geofence (works with the app closed)
                   │ enter / exit
                   ▼
        background task (app/src/geofence.ts)
           ├─ arrived + task  ──► local notification "You're at Shop — Buy milk"
           └─ leaving/arrived ──► HTTP POST (JSON) ──► receiver / any webhook
                                   (queued and retried if you have no signal)
```

- Uses the operating system's **geofencing**, not constant GPS polling, so battery use is low and it keeps working when the app is closed or the phone is locked.
- Ignores the "you're already here" event when tracking starts, and suppresses repeats for 3 minutes so GPS jitter at the edge of a place doesn't spam you.
- Optional **"remind once"**: the task is cleared after it's been shown, for one-off errands.
- Failed signals are stored and retried on the next event or when you open the app (kept for 24 h); the receiver drops duplicates.

### Signal format

`POST <webhook URL>` with `Authorization: Bearer <token>` (if you set one) and:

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

`event` is `"leaving"` or `"arrived"`. Because it is a plain JSON webhook you can also point the app straight at Home Assistant, IFTTT, Zapier, n8n, Node-RED, etc. instead of the included receiver.

## 1. Run the receiver

Needs Node 20+.

```bash
cd receiver
RECEIVER_TOKEN=choose-a-long-secret npm start
# open http://localhost:8787 and click "Enable desktop notifications"
```

Options (environment variables):

- `PORT` — default `8787`
- `RECEIVER_TOKEN` — shared secret; set the same value as "Access token" in the app
- `ON_SIGNAL` — command to run for each signal. Details come in as env vars
  `SIGNAL_EVENT`, `SIGNAL_PLACE`, `SIGNAL_TASK`, `SIGNAL_DEVICE`, `SIGNAL_TIME`, `SIGNAL_LAT`, `SIGNAL_LON`, `SIGNAL_JSON`. Example:
  `ON_SIGNAL='[ "$SIGNAL_EVENT" = leaving ] && notify-send "Left $SIGNAL_PLACE"'`
- `LOG_FILE` — every signal is appended here (default `signals.jsonl`; empty to disable)

Your phone has to reach this server. On the same Wi-Fi, use `http://<computer's LAN IP>:8787/signal`. For use while you're out, run it on an always-on machine/VPS behind HTTPS, or expose it with a tunnel (Tailscale, Cloudflare Tunnel, ngrok). iOS blocks plain `http://` to non-local hosts, so use HTTPS there.

## 2. Run the phone app

Background location needs native permissions that **Expo Go does not include**, so install a development build on your phone:

```bash
cd app
npm install
npx expo run:android          # Android phone via USB (Android Studio SDK installed)
npx expo run:ios --device     # iPhone (macOS + Xcode)
# or build in the cloud, no local SDKs:  npx eas-cli@latest build --profile development
```

Then in the app:

1. **Settings** → paste the webhook URL (e.g. `https://my-receiver.example/signal`), the access token and a device name → **Send test signal** to check delivery.
2. Go somewhere you care about → **+ Add my location** (or paste coordinates from a map app) → give it a name, a task, and choose:
   - *Remind me of the task when I arrive* (optionally *only once*)
   - *Send a signal when I leave* / *when I arrive*
3. Flip **Tracking** on and grant location **"Allow all the time" / "Always"** and notifications.

Tips: use a radius of 150 m or more (GPS is less precise indoors); iOS can watch at most 20 places at once; on Android, exclude the app from battery optimisation if your phone maker kills background apps aggressively.

## Development

```bash
cd app && npm test && npm run typecheck   # decision logic unit tests + TypeScript
cd receiver && npm test                    # receiver HTTP tests
```

- `app/src/core.ts` — all decision logic (pure, unit-tested)
- `app/src/geofence.ts` — background task, permissions, start/stop
- `app/src/signals.ts` — webhook delivery + retry outbox
- `app/src/notify.ts` — local notifications
- `app/src/storage.ts` — persistence (AsyncStorage)
- `app/App.tsx` — UI
