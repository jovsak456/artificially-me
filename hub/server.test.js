import { test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { createHubServer, validateSignal } from './server.js';
import { createApp } from './src/app.js';
import { memoryStore, kvStore } from './src/stores.js';
import { search, terms, MAX_CORE } from './src/memory.js';
import { runJournal, JOURNAL_SCHEMA } from './src/journal.js';
import { fetchWeather, todayQuery } from './src/briefing.js';
import { describeCalendar, eventsOn, calendarToolToAction } from './src/calendar.js';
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
  assert.match(p.messages[2].content, /^<context>\nIt is now Saturday, November 21, 7:42 PM for the user\.\n\nCalendar: not shared \(the user can allow calendar access in the Smith app\)\.\n\nReminders are switched off in the app\.\nNo saved places yet\.\n<\/context>\n\nShould I go for a walk\?$/);
  assert.deepEqual(p.tools.filter((t) => !t.type).map((t) => t.name), ['set_place_task', 'clear_place_task', 'add_place_here', 'add_place_at', 'set_place_text', 'add_calendar_event', 'remember', 'forget', 'recall', 'set_place_active']);
  // Prompt + core profile are cached; nothing per-question in the system blocks.
  assert.equal(p.system.length, 2);
  assert.deepEqual(p.system[1].cache_control, { type: 'ephemeral' });
  assert.match(p.system[1].text, /^Core profile/);
  const own = p.tools.filter((t) => t.type === undefined);
  assert.ok(own.every((t) => t.strict === true && t.input_schema.additionalProperties === false));
  assert.deepEqual(p.tools.at(-1), { type: 'web_search_20260209', name: 'web_search', max_uses: 3 });
  assert.equal('tool_choice' in p, false);
  assert.doesNotMatch(JSON.stringify(p.system), /November 21|7:42/); // stays stable so it can be cached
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
    assert.deepEqual(health, { ok: true, brain: true, voice: false, locked: true });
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

const fakeKv = () => {
  const data = new Map();
  return { data, get: async (k) => (data.has(k) ? JSON.parse(data.get(k)) : null), put: async (k, v) => void data.set(k, v) };
};

test('Smith remembers core facts and notes, recalls them, and forgets', async () => {
  const store = memoryStore();
  await store.addMemory('core', 'Is vegetarian.');
  await store.addMemory('note', "Sam's favourite restaurant is Lotus Thai on 5th Street.");
  const claude = fakeClaude((params) => {
    const last = params.messages.at(-1);
    if (typeof last.content === 'string') {
      assert.match(params.system[1].text, /\[m1\] Is vegetarian\./);
      assert.match(params.system[1].text, /holds 1 note and 0 journal entries/);
      assert.doesNotMatch(params.system[1].text, /Lotus/); // notes are looked up, not always sent
      return { model: MODEL, stop_reason: 'tool_use', content: [
        toolUse('a', 'recall', { query: 'Sam restaurants' }),
        toolUse('b', 'remember', { text: 'Partner is called Sam.', core: true }),
        toolUse('c', 'forget', { memory_id: 'm99' }),
      ] };
    }
    assert.match(last.content[0].content, /\[m2\] \(note, \d{4}-\d{2}-\d{2}\) Sam's favourite restaurant is Lotus Thai/);
    assert.equal(last.content[1].content, 'Saved to the core profile as m3: Partner is called Sam.');
    assert.equal(last.content[2].is_error, true);
    return textReply('Sam loves Lotus Thai on 5th Street.');
  });
  const app = createApp({ store, token: 't', anthropic: claude, log: () => {} });
  const r = await (await app.handle(req('POST', '/ask', { token: 't', body: { text: "Where should I take Sam? She's my partner.", timeZone: 'America/Chicago' } }))).json();
  assert.equal(r.reply, 'Sam loves Lotus Thai on 5th Street.');
  assert.equal(await store.getTimeZone(), 'America/Chicago');
  assert.equal((await store.listExchanges()).length, 1);

  const all = await (await app.handle(req('GET', '/memories', { token: 't' }))).json();
  assert.deepEqual(all.map((m) => m.kind), ['core', 'note', 'core']);
  const found = await (await app.handle(req('GET', '/memories?q=lotus', { token: 't' }))).json();
  assert.deepEqual(found.map((m) => m.id), ['m2']);
  assert.equal((await app.handle(req('POST', '/memories/delete', { token: 't', body: { id: 'm2' } }))).status, 200);
  assert.equal((await app.handle(req('POST', '/memories/delete', { token: 't', body: { id: 'm2' } }))).status, 404);
  assert.equal((await app.handle(req('GET', '/memories'))).status, 401);
});

test('private questions are answered but never logged for the journal', async () => {
  const store = memoryStore();
  const app = createApp({ store, anthropic: fakeClaude(() => textReply('OK.')), log: () => {} });
  await app.handle(req('POST', '/ask', { body: { text: 'secret plans', private: true } }));
  assert.equal((await store.listExchanges()).length, 0);
});

test('core profile is capped, ids are never reused, and old notes move into the core profile', async () => {
  const kv = fakeKv();
  kv.data.set('notes', JSON.stringify([{ id: 'n1', text: 'Is vegetarian.', at: '2026-11-22T00:00:00Z' }]));
  const store = kvStore(kv);
  const migrated = await store.listMemories();
  assert.deepEqual(migrated.map((m) => [m.id, m.kind, m.text]), [['m1', 'core', 'Is vegetarian.']]);
  assert.equal(kv.data.get('notes'), '[]');
  for (let i = 1; i < MAX_CORE; i++) assert.ok(!(await store.addMemory('core', `fact ${i}`)).error);
  assert.match((await store.addMemory('core', 'one too many')).error, /core profile is full/);
  const note = await store.addMemory('note', 'x'.repeat(500));
  assert.equal(note.text.length, 300);
  await store.deleteMemory(note.id);
  assert.notEqual((await store.addMemory('note', 'again')).id, note.id);
});

test('recall search matches word forms and ranks rarer words higher', () => {
  assert.deepEqual(terms('Restaurants Sam liked'), ['restaurant', 'sam', 'lik']);
  const mem = [
    { id: 'a', text: 'Sam liked the Thai restaurant', at: '2026-11-01T00:00:00Z' },
    { id: 'b', text: 'Went to a restaurant for lunch', at: '2026-11-02T00:00:00Z' },
    { id: 'c', text: 'Dentist is Dr. Patel', at: '2026-11-03T00:00:00Z' },
  ];
  assert.deepEqual(search(mem, 'which restaurants did Sam like?').map((m) => m.id), ['a', 'b']);
  assert.deepEqual(search(mem, 'the of and'), []);
});

// --- journal ----------------------------------------------------------------

test('nightly journal summarises the day, saves new facts once, and clears the log', async () => {
  const store = memoryStore();
  await store.addMemory('core', 'Is vegetarian.', '2026-11-20T00:00:00Z');
  await store.setTimeZone('America/Chicago');
  await store.logExchange('Find me a vegetarian taco place', 'Try Verde on Main.', '2026-11-22T01:00:00Z');
  await store.add({ id: 's', event: 'arrived', place: { name: 'Gym' }, timestamp: '2026-11-22T00:30:00Z' });
  const claude = fakeClaude((params) => {
    assert.deepEqual(params.output_config.format, { type: 'json_schema', schema: JOURNAL_SCHEMA });
    const content = params.messages[0].content;
    assert.match(content, /User: Find me a vegetarian taco place/);
    assert.match(content, /Arrived at Gym/);
    assert.match(content, /Sat 6:30 PM\] Arrived at Gym/); // local time, not UTC
    return textReply(JSON.stringify({
      entry: 'Went to the gym in the evening and asked for a vegetarian taco place; Smith suggested Verde on Main.',
      new_memories: [{ text: 'Is vegetarian.', core: true }, { text: 'Likes tacos.', core: false }],
    }));
  });
  const out = await runJournal(claude, store, new Date('2026-11-22T09:00:00Z'));
  assert.equal(out.added, 1); // "Is vegetarian." was already known
  const mems = await store.listMemories();
  assert.deepEqual(mems.map((m) => m.kind), ['core', 'journal', 'note']);
  assert.equal((await store.listExchanges()).length, 0);
  // Nothing new since: no second call.
  assert.deepEqual(await runJournal(claude, store, new Date('2026-11-23T09:00:00Z')), { skipped: true });
  assert.equal(claude.calls.length, 1);
});

test('journal can be run by hand and needs the token', async () => {
  const store = memoryStore();
  const app = createApp({ store, token: 't', anthropic: fakeClaude(() => textReply('{}')), log: () => {} });
  assert.equal((await app.handle(req('POST', '/journal/run'))).status, 401);
  assert.deepEqual(await (await app.handle(req('POST', '/journal/run', { token: 't' }))).json(), { skipped: true });
});

// --- morning briefing -------------------------------------------------------

const openMeteo = (calls) => async (url) => {
  calls.push(url);
  return { ok: true, json: async () => ({ daily: { temperature_2m_max: [71.6], temperature_2m_min: [48.2], precipitation_probability_max: [40], weather_code: [61] } }) };
};

test('briefing is written once per day from profile, journal, plans, reminders and weather', async () => {
  const store = memoryStore();
  await store.addMemory('core', 'Name is Josh.');
  await store.addMemory('note', 'Dentist appointment on Saturday November 22 at 10am.');
  await store.addMemory('note', 'Likes tacos.');
  await store.addMemory('journal', 'Went to the gym and planned a dinner with Sam.', '2026-11-21T09:00:00Z');
  const weatherCalls = [];
  const claude = fakeClaude((params) => {
    const c = params.messages[0].content;
    assert.match(c, /Weather today: light rain, high 72°F, low 48°F, 40% chance of rain\./);
    assert.match(c, /Name is Josh\./);
    assert.match(c, /Dentist appointment on Saturday November 22/);
    assert.match(c, /planned a dinner with Sam/);
    assert.match(c, /id shop, "Shop", task: "buy milk"/);
    assert.equal(params.tools, undefined);
    return textReply('Good morning, Josh. Light rain today, so take an umbrella. Your dentist is at ten.');
  });
  const app = createApp({ store, token: 't', anthropic: claude, log: () => {}, fetchImpl: openMeteo(weatherCalls) });
  const body = { localDate: '2026-11-22', localTime: 'Saturday 7:30 AM', latitude: 41.87811, longitude: -87.62979, places, trackingOn: true };
  const first = await (await app.handle(req('POST', '/briefing', { token: 't', body }))).json();
  assert.equal(first.cached, false);
  assert.match(first.text, /umbrella/);
  assert.match(weatherCalls[0], /latitude=41\.88&longitude=-87\.63/); // rounded for privacy
  const again = await (await app.handle(req('POST', '/briefing', { token: 't', body }))).json();
  assert.deepEqual([again.cached, again.text], [true, first.text]);
  await app.handle(req('POST', '/briefing', { token: 't', body: { ...body, refresh: true } }));
  assert.equal(claude.calls.length, 2);
});

test('briefing works without weather, checks input, and needs the token', async () => {
  const store = memoryStore();
  const claude = fakeClaude((params) => {
    assert.match(params.messages[0].content, /Weather: unavailable\./);
    return textReply('Good morning.');
  });
  const failingFetch = async () => { throw new Error('offline'); };
  const app = createApp({ store, token: 't', anthropic: claude, log: () => {}, fetchImpl: failingFetch });
  assert.equal((await app.handle(req('POST', '/briefing', { body: { localDate: '2026-11-22' } }))).status, 401);
  assert.equal((await app.handle(req('POST', '/briefing', { token: 't', body: { localDate: 'today' } }))).status, 400);
  const r = await (await app.handle(req('POST', '/briefing', { token: 't', body: { localDate: '2026-11-22', latitude: 1, longitude: 2 } }))).json();
  assert.equal(r.text, 'Good morning.');
  assert.equal(await fetchWeather({}, failingFetch), '');
});

test('todayQuery names the day several ways', () => {
  assert.equal(todayQuery('2026-11-22'), 'Sunday November 22 2026-11-22 today tomorrow');
});

// --- voice ------------------------------------------------------------------

test('speak returns audio in the chosen voice, checks input, and reports failures', async () => {
  const calls = [];
  const tts = async (text, voice) => {
    calls.push([text, voice]);
    if (voice === 'zeus') throw new Error('daily allowance used up');
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } });
  };
  const app = createApp({ store: memoryStore(), token: 't', tts, log: () => {} });
  const ok = await app.handle(req('GET', '/speak?text=' + encodeURIComponent('Good evening.'), { token: 't' }));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [1, 2, 3]);
  assert.deepEqual(calls[0], ['Good evening.', 'neptune']);
  assert.equal((await app.handle(req('GET', '/speak?text=hi&voice=odysseus', { token: 't' }))).status, 200);
  assert.equal(calls[1][1], 'odysseus');
  assert.equal((await app.handle(req('GET', '/speak?text=hi&voice=zeus', { token: 't' }))).status, 503);
  assert.equal((await app.handle(req('GET', '/speak?text=hi&voice=hal9000', { token: 't' }))).status, 400);
  assert.equal((await app.handle(req('GET', '/speak?text=', { token: 't' }))).status, 400);
  assert.equal((await app.handle(req('GET', '/speak?text=hi'))).status, 401);
  assert.equal((await createApp({ store: memoryStore(), log: () => {} }).handle(req('GET', '/speak?text=hi'))).status, 503);
});

// --- calendar ---------------------------------------------------------------

const calendar = [
  { title: 'Dentist', start: '2026-11-24T16:00:00.000Z', end: '2026-11-24T17:00:00.000Z', allDay: false, location: 'Main St Clinic' },
  { title: "Sam's birthday", start: '2026-11-26', end: '2026-11-27', allDay: true, location: '' },
];

test('calendar is described in local time and passed with each question', async () => {
  assert.equal(
    describeCalendar(calendar, 'America/Chicago'),
    "Calendar, next 7 days:\n- Tue, Nov 24, 10:00 AM–11:00 AM: Dentist (Main St Clinic)\n- Thu, Nov 26, all day: Sam's birthday",
  );
  assert.equal(describeCalendar([], 'UTC'), 'Calendar, next 7 days: nothing scheduled.');
  const claude = fakeClaude((params) => {
    assert.match(params.messages.at(-1).content, /Tue, Nov 24, 10:00 AM–11:00 AM: Dentist/);
    return textReply('Your dentist is Tuesday at ten.');
  });
  const app = createApp({ store: memoryStore(), anthropic: claude, log: () => {} });
  const r = await app.handle(req('POST', '/ask', { body: { text: 'when is the dentist?', calendar, timeZone: 'America/Chicago' } }));
  assert.equal(r.status, 200);
  assert.equal((await app.handle(req('POST', '/ask', { body: { text: 'x', calendar: [{ title: 'no times' }] } }))).status, 400);
});

test('add_calendar_event becomes an action for the phone', async () => {
  assert.deepEqual(calendarToolToAction({ title: 'Dentist', start: '2026-11-28T10:00', duration_minutes: 30, all_day: false, location: '' }).action,
    { type: 'add_event', title: 'Dentist', start: '2026-11-28T10:00', durationMinutes: 30, allDay: false, location: '' });
  assert.deepEqual(calendarToolToAction({ title: 'Trip', start: '2026-12-01', duration_minutes: 0, all_day: true, location: 'Denver' }).action,
    { type: 'add_event', title: 'Trip', start: '2026-12-01', durationMinutes: 0, allDay: true, location: 'Denver' });
  assert.ok(calendarToolToAction({ title: 'X', start: 'next Friday', duration_minutes: 60, all_day: false, location: '' }).error);
  assert.ok(calendarToolToAction({ title: '', start: '2026-11-28T10:00', duration_minutes: 60, all_day: false, location: '' }).error);
  assert.ok(calendarToolToAction({ title: 'X', start: '2026-11-28T10:00', duration_minutes: 2, all_day: false, location: '' }).error);

  const claude = fakeClaude((params) => {
    if (typeof params.messages.at(-1).content === 'string') {
      return { model: MODEL, stop_reason: 'tool_use', content: [toolUse('c1', 'add_calendar_event', { title: 'Dentist', start: '2026-11-28T10:00', duration_minutes: 60, all_day: false, location: '' })] };
    }
    return textReply("Added the dentist on Friday at ten.");
  });
  const app = createApp({ store: memoryStore(), anthropic: claude, log: () => {} });
  const r = await (await app.handle(req('POST', '/ask', { body: { text: 'put dentist on friday at 10' } }))).json();
  assert.deepEqual(r.actions, [{ type: 'add_event', title: 'Dentist', start: '2026-11-28T10:00', durationMinutes: 60, allDay: false, location: '' }]);
});

test('briefing includes only today\'s events', async () => {
  assert.deepEqual(eventsOn(calendar, '2026-11-24', 'America/Chicago').map((e) => e.title), ['Dentist']);
  assert.deepEqual(eventsOn(calendar, '2026-11-26', 'America/Chicago').map((e) => e.title), ["Sam's birthday"]);
  const claude = fakeClaude((params) => {
    const c = params.messages[0].content;
    assert.match(c, /Today's calendar:\n- Tue, Nov 24, 10:00 AM–11:00 AM: Dentist/);
    assert.doesNotMatch(c, /birthday/);
    return textReply('Good morning.');
  });
  const app = createApp({ store: memoryStore(), anthropic: claude, log: () => {}, fetchImpl: async () => ({ ok: false }) });
  const r = await app.handle(req('POST', '/briefing', { body: { localDate: '2026-11-24', calendar, timeZone: 'America/Chicago' } }));
  assert.equal(r.status, 200);
});

// --- texts ------------------------------------------------------------------

test('Smith sets up a text on arrival; the phone gets an action and later reports it in context', () => {
  const copy = [{ id: 'office', name: 'Office', task: '', remindOnce: false, paused: false, text: null }];
  const on = toolToAction('set_place_text', { place_id: 'office', when: 'arrive', recipient: 'Sam', message: "I'm here" }, copy);
  assert.deepEqual(on.action, { type: 'set_text', placeId: 'office', when: 'arrive', recipient: 'Sam', message: "I'm here" });
  assert.ok(toolToAction('set_place_text', { place_id: 'office', when: 'arrive', recipient: '', message: 'x' }, copy).error);
  assert.ok(toolToAction('set_place_text', { place_id: 'nope', when: 'off', recipient: '', message: '' }, copy).error);
  assert.equal(toolToAction('set_place_text', { place_id: 'office', when: 'off', recipient: '', message: '' }, copy).action.when, 'off');

  const parsed = parseAsk({ text: 'hi', places: [{ id: 'office', name: 'Office', text: { when: 'leave', to: 'Sam Smith', message: 'On my way' } }] });
  assert.match(buildRequest(parsed).messages.at(-1).content, /texts Sam Smith "On my way" when leaving/);
});

test('add_place_at sends a map search to the phone', () => {
  const copy = [];
  const out = toolToAction('add_place_at', { name: 'Shop', search: 'Target on Main Street', task: 'buy batteries', remind_once: true }, copy);
  assert.deepEqual(out.action, { type: 'add_place', name: 'Shop', task: 'buy batteries', remindOnce: true, query: 'Target on Main Street' });
  assert.equal(copy.length, 1);
  assert.ok(toolToAction('add_place_at', { name: 'Shop', search: '', task: '', remind_once: false }, copy).error);
});

// --- web search -------------------------------------------------------------

test('a paused web search is resumed by sending the turn back unchanged', async () => {
  let n = 0;
  const searching = [
    { type: 'server_tool_use', id: 'srv1', name: 'web_search', input: { query: 'library hours' } },
  ];
  const claude = fakeClaude((params) => {
    n++;
    if (n === 1) return { model: MODEL, stop_reason: 'pause_turn', content: searching };
    assert.deepEqual(params.messages.at(-1), { role: 'assistant', content: searching });
    return { model: MODEL, stop_reason: 'end_turn', content: [
      { type: 'web_search_tool_result', tool_use_id: 'srv1', content: [] },
      { type: 'text', text: 'The library is open until 8 tonight.' },
    ] };
  });
  const app = createApp({ store: memoryStore(), anthropic: claude, log: () => {} });
  const r = await (await app.handle(req('POST', '/ask', { body: { text: 'when does the library close?' } }))).json();
  assert.equal(r.reply, 'The library is open until 8 tonight.');
  assert.equal(n, 2);
});
