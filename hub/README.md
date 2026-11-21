# Smith hub

The always-on part of Smith. Other parts of Smith send it events; it shows them, logs them and acts on them. Zero dependencies — just Node 20+.

Today it receives **location signals** from Smith for iPhone.

## Run it

Needs Node 20+.

```bash
cd hub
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

## Endpoints

| Method | Path | What |
|---|---|---|
| `POST` | `/signal` | Receive a signal (JSON, see below) |
| `GET` | `/` | Live dashboard with browser notifications |
| `GET` | `/signals` | Recent signals as JSON |
| `GET` | `/stream` | Server-Sent Events feed |
| `GET` | `/health` | Health check |

## Signal format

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

`event` is `"leaving"` or `"arrived"`. Because it is a plain JSON webhook you can also point the app straight at Home Assistant, IFTTT, Zapier, n8n, Node-RED, etc. instead of the hub.

## Tests

```bash
npm test
```
