// The Beatrix hub as a plain web-standard handler: (Request) => Response.
// The same code runs under Node (server.js) and on Cloudflare Workers (src/worker.js).
import { DASHBOARD } from './dashboard.js';
import { describeError, parseAsk, parsePlaces, runAsk } from './smith.js';
import { getBriefing, parseBriefing } from './briefing.js';
import { runJournal } from './journal.js';
import { DEFAULT_VOICE, MAX_SPEAK_TEXT, VOICES } from './voices.js';
import { ingestEmails, ingestMessages, parseIngest } from './messages.js';
import { parseEmailIngest } from './email.js';
import { MAC_FILES } from './mac-files.js';
import { isPushToken, pushNewFollowups } from './push.js';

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
/**
 * @param {(text:string, voice:string) => Promise<Response>} [opts.tts] text-to-speech; /speak is off without it
 */
export function createApp({ store, token = '', requireToken = false, anthropic = null, tts = null, onSignal, log = console.log, fetchImpl = (...a) => fetch(...a) }) {
  function authorized(request) {
    if (!token) return !requireToken;
    return safeEqual(request.headers.get('authorization') ?? '', `Bearer ${token}`);
  }

  async function readJson(request, limit = MAX_BODY) {
    const raw = await request.text();
    if (raw.length > limit) return { tooLarge: true };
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
      if (parsed.places.length) await store.savePlacesSnapshot(parsed.places).catch(() => {});
      const { reply, actions, model } = await runAsk(anthropic, parsed, store);
      // Kept briefly so the nightly journal can summarise the day; skipped when the user asks for privacy.
      if (!parsed.private) await store.logExchange(parsed.text, reply).catch(() => {});
      if (parsed.timeZone) await store.setTimeZone(parsed.timeZone).catch(() => {});
      return json(200, { reply, actions, model });
    } catch (e) {
      const d = describeError(e);
      log(`ask failed: ${d.error}: ${e?.message ?? e}`);
      return json(d.status, { error: d.error, reply: d.reply });
    }
  }

  // Outcome of voice and briefing requests, kept briefly to diagnose problems. Only timings,
  // sizes, status codes and error names: never what was said.
  const DIAG_ROUTES = new Set(['/speak', '/briefing']);
  async function diag(route, started, response, extra = {}) {
    try {
      if (response.status >= 400) {
        const body = await response.clone().json().catch(() => ({}));
        extra = { ...extra, error: body.error, detail: body.detail };
      }
      await store.addDiag({ at: new Date().toISOString(), route, status: response.status, ms: Date.now() - started, ...extra });
    } catch {}
  }

  return {
    async handle(request) {
      const url = new URL(request.url);
      if (DIAG_ROUTES.has(url.pathname) && request.method !== 'OPTIONS' && !url.searchParams.get('check')) {
        const started = Date.now();
        const textLength = (url.searchParams.get('text') ?? '').length || undefined;
        const response = await this.route(request, url);
        await diag(url.pathname, started, response, textLength ? { textLength } : {});
        return response;
      }
      if (request.method === 'GET' && url.pathname === '/diag') return json(200, await store.listDiag());
      // The Mac installer and script (no secrets in them), so setup doesn't depend on GitHub.
      const macFile = request.method === 'GET' && url.pathname.startsWith('/mac/') ? MAC_FILES[url.pathname.slice(5)] : undefined;
      if (macFile !== undefined) return new Response(macFile, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
      return this.route(request, url);
    },

    async route(request, url) {
      const route = `${request.method} ${url.pathname.replace(/\/+$/, '') || '/'}`;
      switch (route) {
        case 'GET /':
          return new Response(DASHBOARD, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
        case 'GET /health':
          return json(200, { ok: true, brain: Boolean(anthropic), voice: Boolean(tts), locked: Boolean(token) });
        case 'POST /signal':
          return authorized(request) ? handleSignal(request) : json(401, { error: 'unauthorized' });
        case 'GET /signals':
          return authorized(request) ? json(200, await store.list()) : json(401, { error: 'unauthorized' });
        case 'GET /memories':
          if (!authorized(request)) return json(401, { error: 'unauthorized' });
          return json(200, url.searchParams.get('q') ? await store.searchMemories(url.searchParams.get('q'), 50) : await store.listMemories());
        case 'POST /messages': {
          // Texts from the Mac script or the iPhone shortcut.
          if (!authorized(request)) return json(401, { error: 'unauthorized' });
          // The Mac's first run sends up to 300 messages at once.
          const { body, tooLarge, invalid } = await readJson(request, 1024 * 1024);
          if (tooLarge) return json(413, { error: 'too large' });
          if (invalid) return json(400, { error: 'invalid JSON' });
          const input = parseIngest(body);
          if (input.error) return json(400, { error: input.error });
          try {
            const result = await ingestMessages(anthropic, store, input);
            // New requests reach the phone right away (if it has registered for push).
            if (result.changed) await pushNewFollowups(store, fetchImpl).catch(() => 0);
            return json(200, result);
          } catch (e) {
            const d = describeError(e);
            log(`messages failed: ${d.error}: ${e?.message ?? e}`);
            return json(d.status, { error: d.error });
          }
        }
        case 'POST /email': {
          // Emails from the Mac's Mail app.
          if (!authorized(request)) return json(401, { error: 'unauthorized' });
          const { body, tooLarge, invalid } = await readJson(request, 1024 * 1024);
          if (tooLarge) return json(413, { error: 'too large' });
          if (invalid) return json(400, { error: 'invalid JSON' });
          const input = parseEmailIngest(body);
          if (input.error) return json(400, { error: input.error });
          try {
            const result = await ingestEmails(anthropic, store, input);
            if (result.changed) await pushNewFollowups(store, fetchImpl).catch(() => 0);
            return json(200, result);
          } catch (e) {
            const d = describeError(e);
            log(`email failed: ${d.error}: ${e?.message ?? e}`);
            return json(d.status, { error: d.error });
          }
        }
        case 'POST /sync': {
          // The phone checks in: it shares its places and gets the open follow-ups.
          if (!authorized(request)) return json(401, { error: 'unauthorized' });
          const { body, invalid } = await readJson(request);
          if (invalid) return json(400, { error: 'invalid JSON' });
          const places = parsePlaces(body?.places);
          if (places.error) return json(400, { error: places.error });
          if (places.places.length) await store.savePlacesSnapshot(places.places);
          if (isPushToken(body?.pushToken)) await store.setPushToken(body.pushToken);
          const followups = (await store.getFollowups()).filter((f) => f.status === 'open');
          return json(200, { followups, contact: await store.getContact(), push: Boolean(await store.getPushToken()) });
        }
        case 'POST /followups/done': {
          if (!authorized(request)) return json(401, { error: 'unauthorized' });
          const { body, invalid } = await readJson(request);
          if (invalid || typeof body?.id !== 'string') return json(400, { error: 'id is required' });
          const list = await store.getFollowups();
          const f = list.find((x) => x.id === body.id && x.status === 'open');
          if (!f) return json(404, { error: 'not found' });
          f.status = body.dropped === true ? 'dropped' : 'done';
          f.updatedAt = new Date().toISOString();
          await store.saveFollowups(list);
          return json(200, { ok: true });
        }
        case 'GET /speak': {
          // Beatrix's words as audio in the chosen voice. GET so the phone's audio player can stream it.
          if (!authorized(request)) return json(401, { error: 'unauthorized' });
          if (!tts) return json(503, { error: 'no_voice' });
          // The free daily voice allowance, once used up, stays used up until midnight UTC.
          const pausedUntil = await store.getVoicePausedUntil();
          const paused = pausedUntil && Date.now() < Date.parse(pausedUntil);
          // ?check=1: a cheap "is the voice available?" for the phone, before it starts playing.
          if (url.searchParams.get('check')) return paused ? json(503, { error: 'voice_unavailable', until: pausedUntil }) : new Response(null, { status: 204 });
          if (paused) return json(503, { error: 'voice_unavailable', detail: 'daily allowance used', until: pausedUntil });
          const text = (url.searchParams.get('text') ?? '').trim();
          const voice = url.searchParams.get('voice') || DEFAULT_VOICE;
          if (!text) return json(400, { error: 'text is required' });
          if (text.length > MAX_SPEAK_TEXT) return json(400, { error: `text is longer than ${MAX_SPEAK_TEXT} characters` });
          if (!VOICES.includes(voice)) return json(400, { error: 'unknown voice' });
          const usedUp = async () => {
            const midnight = new Date();
            midnight.setUTCHours(24, 0, 0, 0);
            await store.setVoicePausedUntil(midnight.toISOString());
          };
          try {
            const audio = await tts(text, voice);
            if (!audio.ok) {
              log(`speak failed: ${audio.status}`);
              if (audio.status === 429) await usedUp();
              return json(503, { error: 'voice_unavailable', detail: `upstream ${audio.status}` });
            }
            return new Response(audio.body, { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=86400' } });
          } catch (e) {
            // e.g. the free daily allowance is used up: the phone falls back to its own voice.
            const message = String(e?.message ?? e);
            log(`speak failed: ${message}`);
            if (/429|limit|exceeded|neurons|quota/i.test(message)) await usedUp();
            return json(503, { error: 'voice_unavailable', detail: message.slice(0, 160) });
          }
        }
        case 'POST /briefing': {
          if (!authorized(request)) return json(401, { error: 'unauthorized' });
          if (!anthropic) return json(503, { error: 'not_configured', reply: "My brain isn't connected yet." });
          const { body, invalid } = await readJson(request);
          if (invalid) return json(400, { error: 'invalid JSON' });
          const input = parseBriefing(body, parsePlaces);
          if (input.error) return json(400, { error: input.error });
          try {
            return json(200, await getBriefing(anthropic, store, input, fetchImpl));
          } catch (e) {
            const d = describeError(e);
            log(`briefing failed: ${d.error}: ${e?.message ?? e}`);
            return json(d.status, { error: d.error, reply: d.reply });
          }
        }
        case 'POST /journal/run': {
          // Normally runs nightly on a schedule; this lets you run it by hand.
          if (!authorized(request)) return json(401, { error: 'unauthorized' });
          if (!anthropic) return json(503, { error: 'not_configured' });
          try {
            return json(200, await runJournal(anthropic, store));
          } catch (e) {
            const d = describeError(e);
            return json(d.status, { error: d.error });
          }
        }
        case 'POST /memories/delete': {
          if (!authorized(request)) return json(401, { error: 'unauthorized' });
          const { body, invalid } = await readJson(request);
          if (invalid || typeof body?.id !== 'string') return json(400, { error: 'id is required' });
          const removed = await store.deleteMemory(body.id);
          return removed ? json(200, { ok: true, removed }) : json(404, { error: 'not found' });
        }
        case 'POST /ask':
          return authorized(request) ? handleAsk(request) : json(401, { error: 'unauthorized' });
        default:
          return json(404, { error: 'not found' });
      }
    },
  };
}
