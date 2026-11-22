import { test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { createHubServer, validateSignal } from './server.js';
import { createApp } from './src/app.js';
import { memoryStore, kvStore } from './src/stores.js';
import { MODEL, REFUSAL_REPLY, buildRequest, parseAsk, toolToAction, MAX_ROUNDS } from './src/smith.js';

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
  assert.match(p.messages[2].content, /^<context>\nIt is now Saturday, November 21, 7:42 PM for the user\.\n\nYou have no notes about the user yet\.\n\nReminders are switched off in the app\.\nNo saved places yet\.\n<\/context>\n\nShould I go for a walk\?$/);
  assert.deepEqual(p.tools.map((t) => t.name), ['set_place_task', 'clear_place_task', 'add_place_here', 'remember', 'forget', 'set_place_active']);
  assert.ok(p.tools.every((t) => t.strict === true && t.input_schema.additionalProperties === false));
  assert.equal('tool_choice' in p, false);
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
    assert.match(await (await fetch(base)).text(), /What Smith remembers/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// --- reminder tools ---------------------------------------------------------

const toolUse = (id, name, input) => ({ type: 'tool_use', id, name, input });
const places = [
  { id: 'shop', name: 'Shop', task: 'buy milk', enabled: true },
  { id: 'gym', name: 'Gym', task: '', enabled: false },
];

test('Smith adds to a task with a tool, gets the result back, and the phone receives the action', async () => {
  const claude = fakeClaude((params) => {
    const last = params.messages[params.messages.length - 1];
    if (typeof last.content === 'string') {
      assert.match(last.content, /id shop, "Shop", task: "buy milk"/);
      assert.match(last.content, /id gym, "Gym", no task, paused/);
      return { model: MODEL, stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 's' }, toolUse('t1', 'set_place_task', { place_id: 'shop', task: 'buy milk and eggs', remind_once: true })] };
    }
    // Second round: the assistant turn came back unchanged, then the tool result.
    assert.equal(params.messages.at(-2).content[0].type, 'thinking');
    assert.deepEqual(last.content, [{ type: 'tool_result', tool_use_id: 't1', content: 'Task for "Shop" set to "buy milk and eggs".' }]);
    return textReply("Done. I'll remind you about milk and eggs at the shop.");
  });
  const app = createApp({ store: memoryStore(), anthropic: claude, log: () => {} });
  const r = await (await app.handle(req('POST', '/ask', { body: { text: 'add eggs to my shop list', places, trackingOn: true } }))).json();
  assert.equal(r.reply, "Done. I'll remind you about milk and eggs at the shop.");
  assert.deepEqual(r.actions, [{ type: 'set_task', placeId: 'shop', task: 'buy milk and eggs', remindOnce: true }]);
  assert.equal(claude.calls.length, 2);
});

test('tool calls for unknown places come back as errors and produce no action', async () => {
  const claude = fakeClaude((params) => {
    const last = params.messages.at(-1);
    if (typeof last.content === 'string') return { model: MODEL, stop_reason: 'tool_use', content: [toolUse('t1', 'clear_place_task', { place_id: 'office' })] };
    assert.equal(last.content[0].is_error, true);
    return textReply("I don't have a place called office saved.");
  });
  const app = createApp({ store: memoryStore(), anthropic: claude, log: () => {} });
  const r = await (await app.handle(req('POST', '/ask', { body: { text: 'clear the office task', places } }))).json();
  assert.deepEqual(r.actions, []);
  assert.match(r.reply, /office/);
});

test('the tool loop stops after a few rounds', async () => {
  let n = 0;
  const claude = fakeClaude(() => ({ model: MODEL, stop_reason: 'tool_use', content: [toolUse(`t${++n}`, 'set_place_active', { place_id: 'gym', active: true })] }));
  const app = createApp({ store: memoryStore(), anthropic: claude, log: () => {} });
  const r = await (await app.handle(req('POST', '/ask', { body: { text: 'resume the gym', places } }))).json();
  assert.equal(claude.calls.length, MAX_ROUNDS);
  assert.equal(r.reply, 'Done.');
  assert.equal(r.actions.length, MAX_ROUNDS);
});

test('toolToAction covers every tool and keeps its working copy current', () => {
  const copy = places.map((p) => ({ ...p, paused: p.enabled === false }));
  assert.deepEqual(toolToAction('add_place_here', { name: ' Gym 2 ', task: '', remind_once: false }, copy).action, { type: 'add_place', name: 'Gym 2', task: '', remindOnce: false });
  assert.equal(copy.length, 3);
  assert.deepEqual(toolToAction('set_place_active', { place_id: 'gym', active: true }, copy).action, { type: 'set_active', placeId: 'gym', active: true });
  assert.equal(copy[1].paused, false);
  assert.ok(toolToAction('set_place_task', { place_id: 'shop', task: '  ', remind_once: false }, copy).error);
  assert.ok(toolToAction('add_place_here', { name: '', task: '', remind_once: false }, copy).error);
  assert.ok(toolToAction('launch_rocket', {}, copy).error);
});

test('parseAsk validates places', () => {
  assert.ok(parseAsk({ text: 'hi', places: 'nope' }).error);
  assert.ok(parseAsk({ text: 'hi', places: [{ name: 'x' }] }).error);
  const ok = parseAsk({ text: 'hi', places, trackingOn: true });
  assert.equal(ok.places[1].paused, true);
  assert.equal(ok.trackingOn, true);
});

// --- memory -----------------------------------------------------------------

test('Smith remembers and forgets notes, sees them with every question, and they show on /notes', async () => {
  const store = memoryStore();
  await store.addNote('Likes long walks.');
  const claude = fakeClaude((params) => {
    const last = params.messages.at(-1);
    if (typeof last.content === 'string') {
      assert.match(last.content, /Your notes about the user:\n- \[n1\] Likes long walks\./);
      return { model: MODEL, stop_reason: 'tool_use', content: [
        toolUse('a', 'forget', { note_id: 'n1' }),
        toolUse('b', 'remember', { note: 'Is vegetarian.' }),
        toolUse('c', 'forget', { note_id: 'n9' }),
      ] };
    }
    assert.deepEqual(last.content.map((r) => r.is_error === true), [false, false, true]);
    assert.equal(last.content[1].content, 'Saved as n2: Is vegetarian.');
    return textReply("Got it, I'll remember you're vegetarian.");
  });
  const app = createApp({ store, token: 't', anthropic: claude, log: () => {} });
  const r = await (await app.handle(req('POST', '/ask', { token: 't', body: { text: "I'm vegetarian now, forget the walks" } }))).json();
  assert.deepEqual(r.actions, []);
  const notes = await (await app.handle(req('GET', '/notes', { token: 't' }))).json();
  assert.deepEqual(notes.map((n) => [n.id, n.text]), [['n2', 'Is vegetarian.']]);
  assert.equal((await app.handle(req('GET', '/notes'))).status, 401);
});

test('memory is capped and notes are trimmed', async () => {
  const store = memoryStore();
  for (let i = 0; i < 100; i++) assert.ok(await store.addNote(`note ${i}`));
  assert.equal(await store.addNote('one too many'), null);
  const kvData = new Map();
  const kv = kvStore({ get: async (k) => (kvData.has(k) ? JSON.parse(kvData.get(k)) : null), put: async (k, v) => kvData.set(k, v) });
  const long = await kv.addNote('x'.repeat(500));
  assert.equal(long.text.length, 300);
  assert.equal((await kv.addNote('second')).id, 'n2');
  await kv.deleteNote('n2');
  assert.equal((await kv.addNote('third')).id, 'n3'); // ids are never reused
});
