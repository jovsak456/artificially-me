import { test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { createHubServer, validateSignal } from './server.js';
import { createApp } from './src/app.js';
import { memoryStore, kvStore } from './src/stores.js';
import { search, terms, MAX_CORE } from './src/memory.js';
import { runJournal, JOURNAL_SCHEMA } from './src/journal.js';
import { fetchWeather, todayQuery, buildBriefingRequest } from './src/briefing.js';
import { describeCalendar, eventsOn, calendarToolToAction } from './src/calendar.js';
import { mergeMessages, applyFollowupUpdates, parseIngest, FOLLOWUP_SCHEMA } from './src/messages.js';
import { zonedToUtc, pushDueFollowups, isPushToken } from './src/push.js';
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
  assert.match(p.messages[2].content, /^<context>\nIt is now Saturday, November 21, 7:42 PM for the user\.\n\nCalendar: not shared \(the user can allow calendar access in the Beatrix app\)\.\n\nPlace reminders \(Tracking\) are switched off in the app\.\nNo saved places yet\.\n<\/context>\n\nShould I go for a walk\?$/);
  assert.deepEqual(p.tools.filter((t) => !t.type).map((t) => t.name), ['set_place_task', 'clear_place_task', 'add_place_here', 'add_place_at', 'set_place_text', 'add_reminder', 'complete_followup', 'add_calendar_event', 'remember', 'forget', 'recall', 'set_place_active']);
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
    assert.match(await (await fetch(base)).text(), /What Beatrix remembers/);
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

// --- requests from texts ----------------------------------------------------

test('messages from the Mac and the iPhone shortcut are merged without duplicates', () => {
  const fromShortcut = { id: '', from: 'them', text: 'Can you grab milk?', at: '2026-11-23T17:00:30.000Z' };
  let { conversation, added } = mergeMessages([], [fromShortcut]);
  assert.equal(added.length, 1);
  // The Mac later sends the same message with its id and exact time.
  ({ conversation, added } = mergeMessages(conversation, [
    { id: 'guid-1', from: 'them', text: 'can you grab  milk?', at: '2026-11-23T17:00:00.000Z' },
    { id: 'guid-2', from: 'me', text: 'Sure', at: '2026-11-23T17:01:00.000Z' },
  ]));
  assert.equal(added.length, 1);
  assert.deepEqual(conversation.map((m) => [m.id, m.from]), [['guid-1', 'them'], ['guid-2', 'me']]);
  ({ added } = mergeMessages(conversation, [{ id: 'guid-2', from: 'me', text: 'Sure', at: '2026-11-23T17:01:00.000Z' }]));
  assert.equal(added.length, 0);
  assert.deepEqual(parseIngest({ messages: [{ from: 'her', text: 'x' }, { from: 'them', text: ' ' }, { from: 'me', text: 'ok' }] }).messages.length, 1);
});

const u = (o) => ({ action: 'add', id: '', kind: 'task', text: '', when: '', where: '', place_id: '', remind_before_minutes: 0, ...o });

test('items: tasks, plans and details are kept with exact times and places; changes update in place', () => {
  const now = new Date('2026-11-23T18:00:00Z');
  const places = [{ id: 'shop', name: 'Shop' }];
  let { followups, changed } = applyFollowupUpdates([], [
    u({ text: 'Pick up milk', place_id: 'shop' }),
    u({ kind: 'plan', text: "Dinner at Mom's", when: '2026-11-28T18:00', where: "Mom's house", remind_before_minutes: 60 }),
    u({ kind: 'plan', text: 'Parent evening', when: '2026-11-25T19:00', where: 'School hall' }), // no lead given → 30
    u({ kind: 'info', text: 'School is closed Monday' }),
    u({ text: 'pick up milk', place_id: 'shop' }), // duplicate
    u({ text: 'Bad time', when: 'tomorrow' }),
  ], { places, contact: 'Sam', now });
  assert.equal(changed, 5);
  assert.deepEqual(followups.map((f) => [f.id, f.kind, f.text, f.due, f.where, f.placeId, f.remindBefore]), [
    ['f1', 'task', 'Pick up milk', '', '', 'shop', 0],
    ['f2', 'plan', "Dinner at Mom's", '2026-11-28T18:00', "Mom's house", '', 60],
    ['f3', 'plan', 'Parent evening', '2026-11-25T19:00', 'School hall', '', 30],
    ['f4', 'info', 'School is closed Monday', '', '', '', 0],
    ['f5', 'task', 'Bad time', '', '', '', 0],
  ]);
  // "Make it 6:30": same item, new time, flagged as changed.
  followups[1].pushedNew = true;
  followups[1].pushedDue = true;
  ({ followups, changed } = applyFollowupUpdates(followups, [
    { ...u({ kind: 'plan', text: "Dinner at Mom's", when: '2026-11-28T18:30', where: "Mom's house", remind_before_minutes: 60 }), action: 'update', id: 'f2' },
    { ...u({}), action: 'done', id: 'f1' },
    { ...u({}), action: 'update', id: 'f99' },
  ], { places, contact: 'Sam', now }));
  assert.equal(changed, 2);
  const dinner = followups.find((f) => f.id === 'f2');
  assert.deepEqual([dinner.due, dinner.changed, dinner.pushedDue, followups.filter((f) => f.kind === 'plan').length], ['2026-11-28T18:30', true, false, 2]);
  assert.equal(followups.find((f) => f.id === 'f1').status, 'done');
  ({ followups } = applyFollowupUpdates(followups, [u({ text: 'Book dinner' })], { places, contact: 'Sam', now }));
  assert.equal(followups.at(-1).id, 'f6'); // ids keep counting up
});

test('texts flow: ingest asks Claude, the phone syncs items, Smith sees and completes them', async () => {
  const store = memoryStore();
  const app0 = createApp({ store, token: 't', log: () => {} });
  const sync0 = await (await app0.handle(req('POST', '/sync', { token: 't', body: { places: [{ id: 'shop', name: 'Shop' }] } }))).json();
  assert.deepEqual(sync0.followups, []);

  const claude = fakeClaude((params) => {
    if (params.output_config?.format) {
      assert.deepEqual(params.output_config.format.schema, FOLLOWUP_SCHEMA);
      const c = params.messages[0].content;
      assert.match(c, /Sam: Can you get milk on your way home\?/);
      assert.match(c, /id shop: Shop/);
      return textReply(JSON.stringify({ updates: [{ action: 'add', id: '', kind: 'task', text: 'Pick up milk', when: '', where: '', place_id: 'shop', remind_before_minutes: 0 }] }));
    }
    const last = params.messages.at(-1);
    if (typeof last.content === 'string') {
      assert.match(last.content, /Things not to miss, from texts and email \(tasks, plans and details\):\n- \[f1\] \(task\) Pick up milk, from Sam, saved place Shop \(shop\)/);
      return { model: MODEL, stop_reason: 'tool_use', content: [toolUse('d', 'complete_followup', { followup_id: 'f1', status: 'done' })] };
    }
    assert.equal(last.content[0].content, 'Marked "Pick up milk" as done.');
    return textReply('Great, I ticked that off.');
  });
  const app = createApp({ store, token: 't', anthropic: claude, log: () => {} });
  const ingest = await (await app.handle(req('POST', '/messages', { token: 't', body: { contact: 'Sam', messages: [{ from: 'them', text: 'Can you get milk on your way home?', at: '2026-11-23T17:00:00Z' }] } }))).json();
  assert.deepEqual([ingest.added, ingest.changed, ingest.followups.length], [1, 1, 1]);
  const again = await (await app.handle(req('POST', '/messages', { token: 't', body: { contact: 'Sam', messages: [{ from: 'them', text: 'Can you get milk on your way home?', at: '2026-11-23T17:02:00Z' }] } }))).json();
  assert.equal(again.added, 0);
  assert.equal(claude.calls.length, 1);

  const sync = await (await app.handle(req('POST', '/sync', { token: 't', body: { places: [] } }))).json();
  assert.deepEqual([sync.contact, sync.followups[0].placeId], ['Sam', 'shop']);

  const r = await (await app.handle(req('POST', '/ask', { token: 't', body: { text: 'I got the milk' } }))).json();
  assert.equal(r.reply, 'Great, I ticked that off.');
  assert.deepEqual((await (await app.handle(req('POST', '/sync', { token: 't', body: {} }))).json()).followups, []);
  assert.equal((await app.handle(req('POST', '/messages', { body: { messages: [] } }))).status, 401);
});

test('a follow-up can be ticked off from the phone', async () => {
  const store = memoryStore();
  await store.saveFollowups([{ id: 'f1', text: 'Call plumber', status: 'open', createdAt: 'x', updatedAt: 'x' }]);
  const app = createApp({ store, token: 't', log: () => {} });
  assert.equal((await app.handle(req('POST', '/followups/done', { token: 't', body: { id: 'f1' } }))).status, 200);
  assert.equal((await app.handle(req('POST', '/followups/done', { token: 't', body: { id: 'f1' } }))).status, 404);
});

test('a large first batch from the Mac is accepted', async () => {
  const app = createApp({ store: memoryStore(), log: () => {} });
  const messages = Array.from({ length: 300 }, (_, i) => ({ id: `g${i}`, from: i % 2 ? 'me' : 'them', text: `message ${i} `.repeat(20), at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString() }));
  const r = await (await app.handle(req('POST', '/messages', { body: { contact: 'Sam', messages } }))).json();
  assert.equal(r.added, 300);
});

test('the iPhone shortcut can send one message without a list', () => {
  const p = parseIngest({ contact: 'Sam', text: 'Call me when you leave' });
  assert.deepEqual([p.contact, p.messages.length, p.messages[0].from], ['Sam', 1, 'them']);
});

// --- push notifications -----------------------------------------------------

const TOKEN = 'ExponentPushToken[abcdefghij123456]';
const expoPush = (sent, answer = 'ok') => async (url, init) => {
  if (!url.startsWith('https://exp.host/')) return { ok: false };
  sent.push(JSON.parse(init.body)[0]);
  return { ok: true, json: async () => ({ data: [answer === 'ok' ? { status: 'ok', id: 'x' } : { status: 'error', details: { error: answer } }] }) };
};

test('local due times convert to UTC in the user\'s time zone, across DST', () => {
  assert.equal(zonedToUtc('2026-11-24T09:00', 'America/Chicago').toISOString(), '2026-11-24T15:00:00.000Z'); // CST
  assert.equal(zonedToUtc('2026-07-01T09:00', 'America/Chicago').toISOString(), '2026-07-01T14:00:00.000Z'); // CDT
  assert.equal(zonedToUtc('2026-11-24T09:00', '').toISOString(), '2026-11-24T09:00:00.000Z');
  assert.equal(zonedToUtc('tomorrow', 'UTC'), null);
  assert.ok(isPushToken(TOKEN));
  assert.ok(!isPushToken('hello'));
});

test('push: new items and changes at once with their details; plans ahead of time, tasks on time', async () => {
  const store = memoryStore();
  await store.setTimeZone('America/Chicago');
  const sent = [];
  let reply = { updates: [
    { action: 'add', id: '', kind: 'task', text: 'Call the plumber', when: '2026-11-24T09:00', where: '', place_id: '', remind_before_minutes: 0 },
    { action: 'add', id: '', kind: 'plan', text: "Dinner at Mom's", when: '2026-11-24T18:00', where: "Mom's house", place_id: '', remind_before_minutes: 60 },
  ] };
  const claude = fakeClaude(() => textReply(JSON.stringify(reply)));
  const app = createApp({ store, token: 't', anthropic: claude, log: () => {}, fetchImpl: expoPush(sent) });
  assert.equal((await (await app.handle(req('POST', '/sync', { token: 't', body: { pushToken: TOKEN } }))).json()).push, true);

  await app.handle(req('POST', '/messages', { token: 't', body: { contact: 'Sam', text: 'Call the plumber tomorrow at 9. Dinner at Mom’s tomorrow at 6!' } }));
  assert.deepEqual(sent.map((n) => [n.title, n.body]), [
    ['Sam asked', 'Call the plumber · Tue 9:00 AM'],
    ['Plan with Sam', "Dinner at Mom's · Tue 6:00 PM · Mom's house"],
  ]);

  // She changes the time: one "Changed" push, no duplicate item.
  reply = { updates: [{ action: 'update', id: 'f2', kind: 'plan', text: "Dinner at Mom's", when: '2026-11-24T18:30', where: "Mom's house", place_id: '', remind_before_minutes: 60 }] };
  await app.handle(req('POST', '/messages', { token: 't', body: { contact: 'Sam', text: 'Make it 6:30' } }));
  assert.deepEqual(sent.at(-1), { ...sent.at(-1), title: 'Changed (Sam)', body: "Dinner at Mom's · now Tue 6:30 PM · Mom's house" });

  // Task at 9:00 Chicago (15:00Z); plan one hour before 18:30 Chicago (00:30Z next day) → 23:30Z.
  assert.equal(await pushDueFollowups(store, new Date('2026-11-24T14:55:00Z'), expoPush(sent)), 0);
  assert.equal(await pushDueFollowups(store, new Date('2026-11-24T15:01:00Z'), expoPush(sent)), 1);
  assert.equal(sent.at(-1).body, 'Call the plumber');
  assert.equal(await pushDueFollowups(store, new Date('2026-11-24T23:25:00Z'), expoPush(sent)), 0);
  assert.equal(await pushDueFollowups(store, new Date('2026-11-24T23:31:00Z'), expoPush(sent)), 1);
  assert.deepEqual([sent.at(-1).title, sent.at(-1).body], ['In 1 hour', "Dinner at Mom's · Tue 6:30 PM · Mom's house"]);
  assert.equal(await pushDueFollowups(store, new Date('2026-11-24T23:36:00Z'), expoPush(sent)), 0);
});

test('a deleted app stops pushes; failed sends are retried next time', async () => {
  const store = memoryStore();
  await store.setPushToken(TOKEN);
  await store.saveFollowups([{ id: 'f1', text: 'x', due: '2026-11-24T09:00', status: 'open', createdAt: 'a', updatedAt: 'a' }]);
  const sent = [];
  assert.equal(await pushDueFollowups(store, new Date('2026-11-24T09:01:00Z'), async () => ({ ok: false })), 0);
  assert.equal((await store.getFollowups())[0].pushedDue, undefined); // will retry
  assert.equal(await pushDueFollowups(store, new Date('2026-11-24T09:02:00Z'), expoPush(sent, 'DeviceNotRegistered')), 0);
  assert.equal(await store.getPushToken(), '');
});

test('diagnostics record outcomes of voice and briefing requests, without content', async () => {
  const store = memoryStore();
  const tts = async () => { throw new Error('AiError: 5007 text too long'); };
  const app = createApp({ store, token: 't', tts, log: () => {} });
  await app.handle(req('GET', '/speak?text=' + encodeURIComponent('Good morning, Josh.'), { token: 't' }));
  const d = await (await app.handle(req('GET', '/diag'))).json();
  assert.equal(d.length, 1);
  assert.deepEqual([d[0].route, d[0].status, d[0].textLength, d[0].error], ['/speak', 503, 19, 'voice_unavailable']);
  assert.match(d[0].detail, /text too long/);
  assert.equal(JSON.stringify(d).includes('Josh'), false);
});

test('when the free voice allowance runs out, the hub says so cheaply until midnight UTC', async () => {
  const store = memoryStore();
  let calls = 0;
  const tts = async () => { calls++; return new Response('rate limited', { status: 429 }); };
  const app = createApp({ store, token: 't', tts, log: () => {} });
  assert.equal((await app.handle(req('GET', '/speak?check=1', { token: 't' }))).status, 204);
  assert.equal((await app.handle(req('GET', '/speak?text=hi', { token: 't' }))).status, 503);
  const check = await app.handle(req('GET', '/speak?check=1', { token: 't' }));
  assert.equal(check.status, 503);
  assert.match((await check.json()).until, /T00:00:00\.000Z$/);
  assert.equal((await app.handle(req('GET', '/speak?text=hi', { token: 't' }))).status, 503);
  assert.equal(calls, 1); // no more voice requests until the reset
});

test('briefing gives movement times in the user\'s local time, not UTC', () => {
  const r = buildBriefingRequest({
    memories: [], plans: [], places: [], trackingOn: true, localTime: 'Sunday 7:30 AM', weather: '',
    signals: [{ event: 'arrived', place: { name: 'Home' }, timestamp: '2026-11-23T04:02:00.000Z' }],
    timeZone: 'America/Chicago',
  });
  const c = r.messages[0].content;
  assert.match(c, /Sun, Nov 22, 10:02 PM: arrived at Home/);
  assert.doesNotMatch(c, /T04:02/);
});

// --- email ------------------------------------------------------------------

import { parseEmailIngest, mergeEmails, EMAIL_SCHEMA } from './src/email.js';

test('emails from the Mac: new ones are read once, deadlines and meetings become items with the sender', async () => {
  const store = memoryStore();
  await store.setTimeZone('America/Chicago');
  const sent = [];
  const claude = fakeClaude((params) => {
    assert.deepEqual(params.output_config.format.schema, EMAIL_SCHEMA);
    const c = params.messages[0].content;
    assert.match(c, /From: Professor Lee <lee@simmons\.edu>\nSubject: Essay deadline/);
    assert.doesNotMatch(c, /Old newsletter/); // already seen before
    return textReply(JSON.stringify({ updates: [
      { action: 'add', id: '', kind: 'task', text: 'Submit the essay', when: '2026-11-28T17:00', where: '', place_id: '', remind_before_minutes: 1440, from: 'Professor Lee' },
    ] }));
  });
  await store.saveEmails([{ id: 'old', from: 'News', subject: 'Old newsletter', snippet: '', at: '2026-11-20T00:00:00.000Z' }]);
  await store.setPushToken(TOKEN);
  const app = createApp({ store, token: 't', anthropic: claude, log: () => {}, fetchImpl: expoPush(sent) });
  const body = { emails: [
    { id: 'old', from: 'News', subject: 'Old newsletter', snippet: '', at: '2026-11-20T00:00:00Z' },
    { id: 'm1', from: 'Professor Lee', fromAddress: 'lee@simmons.edu', subject: 'Essay deadline', snippet: 'Please submit by Friday 5pm.', at: '2026-11-24T15:00:00Z' },
  ] };
  const r = await (await app.handle(req('POST', '/email', { token: 't', body }))).json();
  assert.deepEqual([r.added, r.changed], [1, 1]);
  const item = (await store.getFollowups())[0];
  assert.deepEqual([item.text, item.from, item.source, item.due, item.remindBefore], ['Submit the essay', 'Professor Lee', 'email', '2026-11-28T17:00', 1440]);
  assert.deepEqual([sent[0].title, sent[0].body], ['Professor Lee asked', 'Submit the essay · Sat 5:00 PM']);
  // Sending the same batch again costs nothing.
  assert.equal((await (await app.handle(req('POST', '/email', { token: 't', body }))).json()).added, 0);
  assert.equal(claude.calls.length, 1);
  assert.equal((await app.handle(req('POST', '/email', { body }))).status, 401);
});

test('email input is checked and trimmed', () => {
  const p = parseEmailIngest({ emails: [{ id: 'a', subject: 'x'.repeat(400), snippet: 'y' }, { subject: 'no id' }] });
  assert.equal(p.emails.length, 1);
  assert.equal(p.emails[0].subject.length, 300);
  assert.ok(parseEmailIngest({}).error);
  assert.equal(mergeEmails([], [{ id: 'a', at: 'x' }, { id: 'a', at: 'x' }]).added.length, 1);
});

test('the hub serves the Mac installer and script, nothing else under /mac/', async () => {
  const app = createApp({ store: memoryStore(), token: 't', log: () => {} });
  const sh = await app.handle(req('GET', '/mac/install.sh'));
  assert.equal(sh.status, 200);
  assert.match(await sh.text(), /RAW="https:\/\/smith-hub\.smith-hub\.workers\.dev\/mac"/);
  assert.match(await (await app.handle(req('GET', '/mac/smith-messages.js'))).text(), /function syncMail/);
  assert.equal((await app.handle(req('GET', '/mac/config.json'))).status, 404);
});

// --- quick capture ----------------------------------------------------------

test('quick capture: "Bee, note…" becomes a don\'t-miss item with time and who, reminded later but not pushed now', async () => {
  const store = memoryStore();
  await store.setTimeZone('America/Chicago');
  await store.setPushToken(TOKEN);
  const sent = [];
  const claude = fakeClaude((params) => {
    const last = params.messages.at(-1);
    if (typeof last.content === 'string') {
      return { model: MODEL, stop_reason: 'tool_use', content: [toolUse('n1', 'add_reminder', {
        kind: 'task', text: 'Budget breakdown for Lee', when: '2026-12-11T17:00', where: '', from: 'Lee', remind_before_minutes: 1440,
      })] };
    }
    assert.equal(last.content[0].content, 'Added f1: Budget breakdown for Lee, 2026-12-11T17:00.');
    return textReply('Noted: budget breakdown for Lee, Friday at five.');
  });
  const app = createApp({ store, token: 't', anthropic: claude, log: () => {}, fetchImpl: expoPush(sent) });
  const r = await (await app.handle(req('POST', '/ask', { token: 't', body: { text: 'Bee, note: Lee wants the budget breakdown by Friday at 5' } }))).json();
  assert.equal(r.reply, 'Noted: budget breakdown for Lee, Friday at five.');
  const [item] = await store.getFollowups();
  assert.deepEqual([item.source, item.from, item.due, item.remindBefore, item.pushedNew], ['note', 'Lee', '2026-12-11T17:00', 1440, true]);
  assert.equal(sent.length, 0); // no "new item" push for something you just said
  // A day before 5 PM Friday Chicago = Thu 23:00Z.
  assert.equal(await pushDueFollowups(store, new Date('2026-12-10T23:01:00Z'), expoPush(sent)), 1);
  assert.deepEqual([sent[0].title, sent[0].body], ['Lee asked', 'Budget breakdown for Lee']);
  // The phone sees it on sync.
  const sync = await (await app.handle(req('POST', '/sync', { token: 't', body: {} }))).json();
  assert.equal(sync.followups[0].source, 'note');
});
