// Smith hub: Smith's always-on server (zero dependencies).
// Today it receives location signals from the Smith phone app.
//
//   POST /signal    <- the phone app sends JSON here
//   GET  /          live dashboard (browser notifications for each signal)
//   GET  /signals   recent signals as JSON
//   GET  /stream    Server-Sent Events feed of new signals
//
// Environment:
//   PORT            default 8787
//   RECEIVER_TOKEN  if set, requests must send "Authorization: Bearer <token>"
//   ON_SIGNAL       optional shell command run for every signal; details are passed
//                   as env vars SIGNAL_EVENT, SIGNAL_PLACE, SIGNAL_TASK, SIGNAL_DEVICE,
//                   SIGNAL_TIME, SIGNAL_LAT, SIGNAL_LON and SIGNAL_JSON
//   LOG_FILE        default ./signals.jsonl (set to "" to disable)

import http from 'node:http';
import { spawn } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MAX_BODY = 16 * 1024;
const KEEP = 200;
const EVENTS = new Set(['leaving', 'arrived']);

export function validateSignal(s) {
  if (!s || typeof s !== 'object') return 'body must be a JSON object';
  if (!EVENTS.has(s.event)) return 'event must be "leaving" or "arrived"';
  if (!s.place || typeof s.place.name !== 'string') return 'place.name is required';
  if (typeof s.timestamp !== 'string' || Number.isNaN(Date.parse(s.timestamp))) return 'timestamp must be ISO-8601';
  return null;
}

function tokenOk(header, token) {
  if (!token) return true;
  const got = Buffer.from(String(header ?? ''));
  const want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export function createReceiver({ token = '', onSignal = '', logFile = '' } = {}) {
  const signals = [];
  const seen = new Set();
  const clients = new Set();

  const send = (res, code, body, type = 'application/json') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };

  function deliver(signal) {
    signals.unshift(signal);
    signals.length = Math.min(signals.length, KEEP);
    const line = `data: ${JSON.stringify(signal)}\n\n`;
    for (const c of clients) c.write(line);
    console.log(`[${signal.timestamp}] ${signal.device ?? '?'} ${signal.event} ${signal.place.name}${signal.task ? ` — ${signal.task}` : ''}`);
    if (logFile) appendFile(logFile, JSON.stringify(signal) + '\n').catch((e) => console.error('log write failed:', e.message));
    if (onSignal) {
      const child = spawn(onSignal, {
        shell: true,
        stdio: 'inherit',
        env: {
          ...process.env,
          SIGNAL_EVENT: signal.event,
          SIGNAL_PLACE: signal.place.name,
          SIGNAL_TASK: signal.task ?? '',
          SIGNAL_DEVICE: signal.device ?? '',
          SIGNAL_TIME: signal.timestamp,
          SIGNAL_LAT: String(signal.place.latitude ?? ''),
          SIGNAL_LON: String(signal.place.longitude ?? ''),
          SIGNAL_JSON: JSON.stringify(signal),
        },
      });
      child.on('error', (e) => console.error('ON_SIGNAL failed:', e.message));
    }
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'POST' && url.pathname === '/signal') {
      if (!tokenOk(req.headers.authorization, token)) return send(res, 401, { error: 'unauthorized' });
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          send(res, 413, { error: 'too large' });
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (res.writableEnded) return;
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return send(res, 400, { error: 'invalid JSON' });
        }
        const err = validateSignal(body);
        if (err) return send(res, 400, { error: err });
        // The phone retries undelivered signals, so the same id can arrive twice.
        if (body.id && seen.has(body.id)) return send(res, 200, { ok: true, duplicate: true });
        if (body.id) seen.add(body.id);
        if (seen.size > 5000) seen.clear();
        deliver(body);
        send(res, 200, { ok: true });
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/signals') return send(res, 200, signals);

    if (req.method === 'GET' && url.pathname === '/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') return send(res, 200, DASHBOARD, 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
    send(res, 404, { error: 'not found' });
  });

  server.on('close', () => {
    for (const c of clients) c.end();
  });
  return { server, signals };
}

const DASHBOARD = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Smith Hub</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --text:#101828; --muted:#667085; --line:#e4e7ec; --leave:#b54708; --arrive:#067647; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0c111d; --card:#161b26; --text:#f5f5f6; --muted:#94969c; --line:#333741; --leave:#fdb022; --arrive:#47cd89; } }
  body { margin:0; font:15px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--text); }
  main { max-width:720px; margin:0 auto; padding:24px 16px; }
  h1 { font-size:22px; margin:0 0 4px; }
  .muted { color:var(--muted); font-size:13px; }
  button { font:inherit; padding:6px 12px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--text); cursor:pointer; }
  ul { list-style:none; padding:0; margin:16px 0; }
  li { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:12px 14px; margin-bottom:8px; }
  .ev { font-weight:600; } .leaving { color:var(--leave); } .arrived { color:var(--arrive); }
</style></head>
<body><main>
  <h1>Smith · location signals</h1>
  <p class="muted"><span id="status">Connecting…</span> · <button id="notify">Enable desktop notifications</button></p>
  <ul id="list"></ul>
  <p id="empty" class="muted">No signals yet. Use “Send test signal” in the phone app’s settings.</p>
</main>
<script>
  const list = document.getElementById('list'), empty = document.getElementById('empty');
  const label = { leaving: 'is leaving', arrived: 'arrived at' };
  function render(s, prepend) {
    empty.hidden = true;
    const li = document.createElement('li');
    const t = new Date(s.timestamp).toLocaleString();
    const head = document.createElement('div');
    const ev = document.createElement('span'); ev.className = 'ev ' + s.event;
    ev.textContent = (s.device || 'Phone') + ' ' + (label[s.event] || s.event) + ' ' + s.place.name;
    head.appendChild(ev);
    const meta = document.createElement('div'); meta.className = 'muted'; meta.textContent = t;
    li.appendChild(head); li.appendChild(meta);
    if (s.task) { const task = document.createElement('div'); task.textContent = 'Task: ' + s.task; li.appendChild(task); }
    prepend ? list.prepend(li) : list.appendChild(li);
  }
  fetch('signals').then(r => r.json()).then(a => a.forEach(s => render(s, false)));
  const es = new EventSource('stream');
  es.onopen = () => document.getElementById('status').textContent = 'Live';
  es.onerror = () => document.getElementById('status').textContent = 'Reconnecting…';
  es.onmessage = (m) => {
    const s = JSON.parse(m.data); render(s, true);
    if (window.Notification && Notification.permission === 'granted')
      new Notification((s.device || 'Phone') + ' ' + (label[s.event] || s.event) + ' ' + s.place.name, { body: s.task || '' });
  };
  const btn = document.getElementById('notify');
  if (!window.Notification || Notification.permission === 'granted') btn.hidden = true;
  btn.onclick = () => Notification.requestPermission().then(p => { if (p === 'granted') btn.hidden = true; });
</script></body></html>`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8787);
  const { server } = createReceiver({
    token: process.env.RECEIVER_TOKEN ?? '',
    onSignal: process.env.ON_SIGNAL ?? '',
    logFile: process.env.LOG_FILE ?? 'signals.jsonl',
  });
  server.listen(port, () => {
    console.log(`Smith hub listening on http://0.0.0.0:${port}`);
    console.log(`  phone app webhook URL: http://<this-computer's-address>:${port}/signal`);
    if (!process.env.RECEIVER_TOKEN) console.log('  WARNING: RECEIVER_TOKEN not set; anyone who can reach this port can post signals.');
  });
}
