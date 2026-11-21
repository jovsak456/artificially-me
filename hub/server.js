// Smith hub for running on your own computer or any Node host (Node 20+).
// In the cloud the same app runs on Cloudflare Workers (src/worker.js).
//
// Environment:
//   PORT               default 8787
//   SMITH_TOKEN        shared secret; the phone sends "Authorization: Bearer <token>"
//                      (RECEIVER_TOKEN is still accepted as the old name)
//   ANTHROPIC_API_KEY  enables POST /ask (Smith's brain)
//   ON_SIGNAL          optional shell command run for every signal; details are passed
//                      as env vars SIGNAL_EVENT, SIGNAL_PLACE, SIGNAL_TASK, SIGNAL_DEVICE,
//                      SIGNAL_TIME, SIGNAL_LAT, SIGNAL_LON and SIGNAL_JSON
//   LOG_FILE           default ./signals.jsonl (set to "" to disable)

import http from 'node:http';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { createApp, validateSignal } from './src/app.js';
import { memoryStore } from './src/stores.js';

export { validateSignal };

function runHook(command, signal) {
  const child = spawn(command, {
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

/** Wrap the web-standard app in a Node http server. */
export function createHubServer({ token = '', onSignal = '', logFile = '', anthropic = null, store = memoryStore() } = {}) {
  const app = createApp({
    store,
    token,
    anthropic,
    onSignal: (signal) => {
      if (logFile) appendFile(logFile, JSON.stringify(signal) + '\n').catch((e) => console.error('log write failed:', e.message));
      if (onSignal) runHook(onSignal, signal);
    },
  });

  return http.createServer(async (req, res) => {
    try {
      const url = `http://${req.headers.host ?? 'localhost'}${req.url}`;
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        body: hasBody ? Readable.toWeb(req) : undefined,
        duplex: 'half',
      });
      const response = await app.handle(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal' }));
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8787);
  const token = process.env.SMITH_TOKEN ?? process.env.RECEIVER_TOKEN ?? '';
  const server = createHubServer({
    token,
    onSignal: process.env.ON_SIGNAL ?? '',
    logFile: process.env.LOG_FILE ?? 'signals.jsonl',
    anthropic: process.env.ANTHROPIC_API_KEY ? new Anthropic() : null,
  });
  server.listen(port, () => {
    console.log(`Smith hub listening on http://0.0.0.0:${port}`);
    console.log(`  Smith app hub address: http://<this-computer's-address>:${port}`);
    if (!token) console.log('  WARNING: SMITH_TOKEN not set; anyone who can reach this port can use the hub.');
    if (!process.env.ANTHROPIC_API_KEY) console.log('  Note: ANTHROPIC_API_KEY not set; "ask Smith" is off.');
  });
}
