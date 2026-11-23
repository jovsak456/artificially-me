# Beatrix for iPhone

The phone side of Beatrix. Today it handles **location**: it watches places you save and
- reminds you of a place's task when you **arrive**, and
- sends a **signal** to the Beatrix hub (or any webhook) when you **leave** or arrive.

## How it works

```
 phone GPS ──► OS geofence (works with the app closed)
                   │ enter / exit
                   ▼
        background task (src/geofence.ts)
           ├─ arrived + task  ──► local notification "You're at Shop — Buy milk"
           └─ leaving/arrived ──► HTTP POST (JSON) ──► Beatrix hub / any webhook
                                   (queued and retried if you have no signal)
```

- Uses the operating system's **geofencing**, not constant GPS polling, so battery use is low and it keeps working when the app is closed or the phone is locked.
- Ignores the "you're already here" event when tracking starts, and suppresses repeats for 3 minutes so GPS jitter at the edge of a place doesn't spam you.
- Optional **"remind once"**: the task is cleared after it's been shown, for one-off errands.
- Failed signals are stored and retried on the next event or when you open the app (kept for 24 h); the hub drops duplicates.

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

`event` is `"leaving"` or `"arrived"`. Because it is a plain JSON webhook you can also point the app straight at Home Assistant, IFTTT, Zapier, n8n, Node-RED, etc. instead of the Beatrix hub.

## Run it on a phone

Background location needs native permissions that **Expo Go does not include**, so install a development build on your phone:

```bash
cd phone
npm install
npx expo run:android          # Android phone via USB (Android Studio SDK installed)
npx expo run:ios --device     # iPhone (macOS + Xcode)
# or build in the cloud, no local SDKs:  npx eas-cli@latest build --platform ios --profile preview
```

Then in the app:

1. **Settings** → paste the webhook URL (e.g. `https://my-hub.example/signal`), the access token and a device name → **Send test signal** to check delivery.
2. Go somewhere you care about → **+ Add my location** (or paste coordinates from a map app) → give it a name, a task, and choose:
   - *Remind me of the task when I arrive* (optionally *only once*)
   - *Send a signal when I leave* / *when I arrive*
3. Flip **Tracking** on and grant location **"Allow all the time" / "Always"** and notifications.

Tips: use a radius of 150 m or more (GPS is less precise indoors); iOS can watch at most 20 places at once; on Android, exclude the app from battery optimisation if your phone maker kills background apps aggressively.

## Cloud builds and updates (no computer needed)

The project is linked to Expo (`@joshovsaks-team/location-reminders` — keep that slug). Profiles live in `eas.json`:

- `preview` — internal-distribution build for registered iPhones, receives updates on channel `preview`.
- `production` — App Store / TestFlight build, channel `production`.

```bash
npx eas-cli@latest build --platform ios --profile preview      # new native build
npx eas-cli@latest update --channel preview --message "..."   # push JS changes to installed builds
```

## Development

```bash
npm test && npm run typecheck   # decision logic unit tests + TypeScript
```

- `src/core.ts` — all decision logic (pure, unit-tested)
- `src/geofence.ts` — background task, permissions, start/stop
- `src/signals.ts` — webhook delivery + retry outbox
- `src/notify.ts` — local notifications
- `src/storage.ts` — persistence (AsyncStorage)
- `App.tsx` — UI
