// The Smith hub as a plain web-standard handler: (Request) => Response.
// The same code runs under Node (server.js) and on Cloudflare Workers (src/worker.js).
import { DASHBOARD } from './dashboard.js';
import { describeError, parseAsk, runAsk } from './smith.js';

const MAX_BODY = 64 * 1024;
const EVENTS = new Set(['leaving', 'arrived']);

export function validateSignal(s) {
  if (!s || typeof s !== 'object') return 'body must be a JSON object';
  if (!EVENTS.has(s.event)) return 'event must be "leaving" or "arrived"';
  if (!s.place || typeof s.place.name !== 'string') return 'place.name is required';
  if (typeof s.timestamp !== 'string' || Number.isNaN(Date.parse(s.timestamp))) return 'timestamp must be ISO-8601';
  return null;
}

/** Constant-time string comparison (no early exit on the first differing character). */
function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

/**
 * @param {object} opts
 * @param {{add(s:object):Promise<boolean>, list():Promise<object[]>}} opts.store
 * @param {string} [opts.token]         shared secret the phone sends as "Authorization: Bearer <token>"
 * @param {boolean} [opts.requireToken] refuse private endpoints when no token is configured (always true in the cloud)
 * @param {object} [opts.anthropic]     Anthropic SDK client; /ask is disabled without one
 * @param {(signal:object)=>void} [opts.onSignal]
 * @param {(msg:string)=>void} [opts.log]
 */
export function createApp({ store, token = '', requireToken = false, anthropic = null, onSignal, log = console.log }) {
  function authorized(request) {
    if (!token) return !requireToken;
    return safeEqual(request.headers.get('authorization') ?? '', `Bearer ${token}`);
  }

  async function readJson(request) {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return { tooLarge: true };
    try {
      return { body: JSON.parse(raw) };
    } catch {
      return { invalid: true };
    }
  }

  async function handleSignal(request) {
    const { body, tooLarge, invalid } = await readJson(request);
    if (tooLarge) return json(413, { error: 'too large' });
    if (invalid) return json(400, { error: 'invalid JSON' });
    const err = validateSignal(body);
    if (err) return json(400, { error: err });
    // The phone retries undelivered signals, so the same id can arrive twice.
    const added = await store.add(body);
    if (!added) return json(200, { ok: true, duplicate: true });
    log(`[${body.timestamp}] ${body.device ?? '?'} ${body.event} ${body.place.name}${body.task ? ` — ${body.task}` : ''}`);
    onSignal?.(body);
    return json(200, { ok: true });
  }

  async function handleAsk(request) {
    if (!anthropic) return json(503, { error: 'not_configured', reply: "My brain isn't connected yet. The hub needs a Claude API key." });
    const { body, tooLarge, invalid } = await readJson(request);
    if (tooLarge) return json(413, { error: 'too large' });
    if (invalid) return json(400, { error: 'invalid JSON' });
    const parsed = parseAsk(body);
    if (parsed.error) return json(400, { error: parsed.error });
    try {
      const { reply, actions, model } = await runAsk(anthropic, parsed, store);
      return json(200, { reply, actions, model });
    } catch (e) {
      const d = describeError(e);
      log(`ask failed: ${d.error}: ${e?.message ?? e}`);
      return json(d.status, { error: d.error, reply: d.reply });
    }
  }

  return {
    async handle(request) {
      const url = new URL(request.url);
      const route = `${request.method} ${url.pathname.replace(/\/+$/, '') || '/'}`;
      switch (route) {
        case 'GET /':
          return new Response(DASHBOARD, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
        case 'GET /health':
          return json(200, { ok: true, brain: Boolean(anthropic), locked: Boolean(token) });
        case 'POST /signal':
          return authorized(request) ? handleSignal(request) : json(401, { error: 'unauthorized' });
        case 'GET /signals':
          return authorized(request) ? json(200, await store.list()) : json(401, { error: 'unauthorized' });
        case 'GET /notes':
          return authorized(request) ? json(200, await store.listNotes()) : json(401, { error: 'unauthorized' });
        case 'POST /ask':
          return authorized(request) ? handleAsk(request) : json(401, { error: 'unauthorized' });
        default:
          return json(404, { error: 'not found' });
      }
    },
  };
}
