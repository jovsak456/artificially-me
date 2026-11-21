import { test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { createHubServer, validateSignal } from './server.js';
import { createApp } from './src/app.js';
import { memoryStore, kvStore } from './src/stores.js';
import { MODEL, REFUSAL_REPLY, buildRequest, parseAsk } from './src/smith.js';

const signal = (over = {}) => ({
  id: 'abc',
  event: 'leaving',
  place: { id: 'home', name: 'Home', latitude: 1, longitude: 2 },
  task: null,
  device: 'Phone',
  timestamp: '2026-11-21T08:00:00.000Z',
  ...over,
});

const req = (method, path, { body, token } = {}) =>
  new Request(`http://hub.test${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

function fakeClaude(respond) {
  const calls = [];
  return {
    calls,
    beta: { messages: { create: async (params) => { calls.push(params); return respond(params); } } },
  };
}
const textReply = (text) => ({ model: MODEL, stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] });

// --- signals --------------------------------------------------------------

test('accepts a valid signal and lists it', async () => {
  const app = createApp({ store: memoryStore(), log: () => {} });
  assert.equal((await app.handle(req('POST', '/signal', { body: signal() }))).status, 200);
  const list = await (await app.handle(req('GET', '/signals'))).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].place.name, 'Home');
});

test('token protects signals and the list', async () => {
  const app = createApp({ store: memoryStore(), token: 's3cret', log: () => {} });
  assert.equal((await app.handle(req('POST', '/signal', { body: signal() }))).status, 401);
  assert.equal((await app.handle(req('POST', '/signal', { body: signal(), token: 'nope' }))).status, 401);
  assert.equal((await app.handle(req('POST', '/signal', { body: signal(), token: 's3cret' }))).status, 200);
  assert.equal((await app.handle(req('GET', '/signals'))).status, 401);
  assert.equal((await app.handle(req('GET', '/signals', { token: 's3cret' }))).status, 200);
});

test('requireToken refuses everything private when no token is configured', async () => {
  const app = createApp({ store: memoryStore(), requireToken: true, anthropic: fakeClaude(() => textReply('hi')), log: () => {} });
  assert.equal((await app.handle(req('POST', '/signal', { body: signal() }))).status, 401);
  assert.equal((await app.handle(req('POST', '/ask', { body: { text: 'hi' } }))).status, 401);
  assert.equal((await app.handle(req('GET', '/'))).status, 200);
});

test('rejects malformed signals', async () => {
  const app = createApp({ store: memoryStore(), log: () => {} });
  assert.equal((await app.handle(req('POST', '/signal', { body: '{nope' }))).status, 400);
  assert.equal((await app.handle(req('POST', '/signal', { body: signal({ event: 'teleported' }) }))).status, 400);
});

test('ignores retried duplicates and calls onSignal once', async () => {
  const seen = [];
  const app = createApp({ store: memoryStore(), onSignal: (s) => seen.push(s), log: () => {} });
  await app.handle(req('POST', '/signal', { body: signal() }));
  const r = await (await app.handle(req('POST', '/signal', { body: signal() }))).json();
  assert.equal(r.duplicate, true);
  assert.equal(seen.length, 1);
});

test('KV store keeps a capped, de-duplicated list', async () => {
  const data = new Map();
  const kv = { get: async (k) => (data.has(k) ? JSON.parse(data.get(k)) : null), put: async (k, v) => data.set(k, v) };
  const store = kvStore(kv);
  assert.equal(await store.add(signal({ id: '1' })), true);
  assert.equal(await store.add(signal({ id: '1' })), false);
  for (let i = 2; i < 250; i++) await store.add(signal({ id: String(i) }));
  const list = await store.list();
  assert.equal(list.length, 200);
  assert.equal(list[0].id, '249');
});

test('validateSignal', () => {
  assert.equal(validateSignal(signal()), null);
  assert.ok(validateSignal(signal({ timestamp: 'yesterday' })));
  assert.ok(validateSignal(null));
});

// --- ask Smith ------------------------------------------------------------

test('ask sends Sonnet 5.5 the question with history, time and fallbacks, and returns the reply', async () => {
  const claude = fakeClaude(() => textReply('It is a fine evening for a walk.'));
  const app = createApp({ store: memoryStore(), token: 't', anthropic: claude, log: () => {} });
  const r = await app.handle(req('POST', '/ask', {
    token: 't',
    body: {
      text: 'Should I go for a walk?',
      localTime: 'Saturday, November 21, 7:42 PM',
      history: [
        { role: 'assistant', text: 'dropped: conversations must start with the user' },
        { role: 'user', text: 'Hello Smith' },
        { role: 'assistant', text: 'Good evening.' },
      ],
    },
  }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).reply, 'It is a fine evening for a walk.');
  const p = claude.calls[0];
  assert.equal(p.model, 'claude-sonnet-5-5');
  assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(p.fallbacks, 'default');
  assert.equal(p.output_config.effort, 'low');
  assert.equal(p.thinking, undefined);
  assert.equal('temperature' in p, false);
  assert.deepEqual(p.messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.match(p.messages[2].content, /^\(It is now Saturday, November 21, 7:42 PM for the user\.\)\n\nShould I go for a walk\?$/);
  assert.doesNotMatch(p.system, /2026|November/); // stays stable so it can be cached
});

test('ask handles refusals, bad input, missing brain and API errors', async () => {
  const refusing = fakeClaude(() => ({ model: MODEL, stop_reason: 'refusal', content: [] }));
  let app = createApp({ store: memoryStore(), anthropic: refusing, log: () => {} });
  assert.equal((await (await app.handle(req('POST', '/ask', { body: { text: 'x' } }))).json()).reply, REFUSAL_REPLY);
  assert.equal((await app.handle(req('POST', '/ask', { body: { text: '   ' } }))).status, 400);
  assert.equal((await app.handle(req('POST', '/ask', { body: { text: 'x', history: [{ role: 'robot', text: 'x' }] } }))).status, 400);

  app = createApp({ store: memoryStore(), log: () => {} });
  const missing = await app.handle(req('POST', '/ask', { body: { text: 'hi' } }));
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).reply, /brain/);

  const failing = fakeClaude(() => { throw new Anthropic.APIConnectionError({ message: 'down' }); });
  app = createApp({ store: memoryStore(), anthropic: failing, log: () => {} });
  const down = await app.handle(req('POST', '/ask', { body: { text: 'hi' } }));
  assert.equal(down.status, 504);
  assert.match((await down.json()).reply, /couldn't reach Claude/);
});

test('parseAsk and buildRequest limits', () => {
  assert.ok(parseAsk({ text: 'x'.repeat(2001) }).error);
  const long = parseAsk({ text: 'hi', history: Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: String(i) })) });
  assert.equal(long.history.length, 20);
  assert.equal(buildRequest(long).messages.length, 21);
});

// --- Node adapter -----------------------------------------------------------

test('Node server serves the app end to end', async () => {
  const server = createHubServer({ token: 'tok', anthropic: fakeClaude(() => textReply('Hello.')) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await (await fetch(`${base}/health`)).json();
    assert.deepEqual(health, { ok: true, brain: true, locked: true });
    const post = await fetch(`${base}/signal`, { method: 'POST', headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' }, body: JSON.stringify(signal()) });
    assert.equal(post.status, 200);
    const ask = await fetch(`${base}/ask`, { method: 'POST', headers: { Authorization: 'Bearer tok' }, body: JSON.stringify({ text: 'Hi' }) });
    assert.equal((await ask.json()).reply, 'Hello.');
    assert.match(await (await fetch(base)).text(), /Smith · location signals/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
