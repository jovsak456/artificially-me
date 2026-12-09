import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COOLDOWN_MS,
  EMPTY_STATE,
  MAX_REGIONS,
  type Place,
  type Settings,
  distanceMeters,
  newPlace,
  planEvent,
  presenceAt,
  pruneOutbox,
  regionsFor,
  validateHubUrl,
  normalizeHubUrl,
  hubEndpoint,
  activeHistory,
  CONVERSATION_IDLE_MS,
  clampRadius,
  DEFAULT_SETTINGS,
  greeting,
  spokenReminder,
  clampVoice,
  PITCH_RANGE,
  rankVoices,
  voiceTier,
} from '../src/core.ts';

const settings: Settings = { ...DEFAULT_SETTINGS, hubUrl: 'https://example.test', authToken: 't', deviceName: 'Phone' };
const home: Place = newPlace({
  id: 'home',
  name: 'Home',
  latitude: 52.37,
  longitude: 4.89,
  signalOnLeave: true,
  remindOnArrive: false,
});
const shop: Place = newPlace({
  id: 'shop',
  name: 'Shop',
  latitude: 52.38,
  longitude: 4.9,
  task: 'Buy milk',
  remindOnArrive: true,
  remindOnce: true,
  signalOnArrive: true,
});
const places = [home, shop];
const T = 1_800_000_000_000;

test('arriving shows the task reminder, sends a signal and clears a one-time task', () => {
  const plan = planEvent('enter', 'shop', places, settings, EMPTY_STATE, T);
  assert.equal(plan.reminder?.title, "You're at Shop");
  assert.equal(plan.reminder?.body, 'Buy milk');
  assert.match(plan.reminder!.spoken, /You've arrived at Shop\. A reminder: buy milk\.$/);
  assert.equal(plan.signal?.event, 'arrived');
  assert.equal(plan.signal?.task, 'Buy milk');
  assert.equal(plan.signal?.device, 'Phone');
  assert.deepEqual(plan.placePatch, { task: '' });
  assert.equal(plan.state.presence.shop, 'inside');
});

test('leaving sends a leaving signal and no reminder', () => {
  const plan = planEvent('exit', 'home', places, settings, EMPTY_STATE, T);
  assert.equal(plan.reminder, null);
  assert.equal(plan.signal?.event, 'leaving');
  assert.equal(plan.signal?.place.name, 'Home');
  assert.equal(plan.signal?.timestamp, new Date(T).toISOString());
});

test('duplicate events for the same presence are ignored', () => {
  const s1 = planEvent('exit', 'home', places, settings, EMPTY_STATE, T).state;
  const again = planEvent('exit', 'home', places, settings, s1, T + 1000);
  assert.equal(again.signal, null);
  assert.equal(again.log, ''); // repeats aren't shown in Activity
});

test('boundary bounce within the cooldown does not resend', () => {
  let s = planEvent('exit', 'home', places, settings, EMPTY_STATE, T).state;
  s = planEvent('enter', 'home', places, settings, s, T + 10_000).state;
  const bounce = planEvent('exit', 'home', places, settings, s, T + 20_000);
  assert.equal(bounce.signal, null);
  assert.equal(bounce.state.presence.home, 'outside');
  const later = planEvent('exit', 'home', places, settings, { ...bounce.state, presence: { home: 'inside' } }, T + COOLDOWN_MS + 1);
  assert.equal(later.signal?.event, 'leaving');
});

test('no signal when no webhook is configured', () => {
  const plan = planEvent('exit', 'home', places, { ...settings, hubUrl: '' }, EMPTY_STATE, T);
  assert.equal(plan.signal, null);
});

test('paused and unknown places do nothing', () => {
  const paused = [{ ...home, enabled: false }];
  assert.equal(planEvent('exit', 'home', paused, settings, EMPTY_STATE, T).signal, null);
  assert.equal(planEvent('exit', 'nope', places, settings, EMPTY_STATE, T).signal, null);
});

test('reminder needs a task', () => {
  const blank = [{ ...shop, task: '  ', signalOnArrive: false }];
  const plan = planEvent('enter', 'shop', blank, settings, EMPTY_STATE, T);
  assert.equal(plan.reminder, null);
  assert.equal(plan.placePatch, null);
});

test('regionsFor only watches places with something to do and caps at the OS limit', () => {
  const idle = newPlace({ id: 'idle', latitude: 0, longitude: 0, remindOnArrive: true, task: '' });
  const r = regionsFor([home, shop, idle]);
  assert.deepEqual(r.map((x) => x.identifier), ['home', 'shop']);
  assert.equal(r[0].notifyOnEnter, false);
  assert.equal(r[0].notifyOnExit, true);
  assert.equal(r[1].notifyOnEnter, true);
  assert.equal(r[1].notifyOnExit, false);
  const many = Array.from({ length: 30 }, (_, i) => ({ ...home, id: String(i) }));
  assert.equal(regionsFor(many).length, MAX_REGIONS);
});

test('presenceAt marks places you are already inside', () => {
  const p = presenceAt(places, { latitude: 52.3701, longitude: 4.8901 });
  assert.equal(p.home, 'inside');
  assert.equal(p.shop, 'outside');
});

test('distanceMeters is roughly right', () => {
  // ~1.11 km per 0.01 degree of latitude
  const d = distanceMeters({ latitude: 0, longitude: 0 }, { latitude: 0.01, longitude: 0 });
  assert.ok(Math.abs(d - 1112) < 5, String(d));
});

test('validation helpers', () => {
  assert.equal(validateHubUrl(''), null);
  assert.equal(validateHubUrl('https://x.y/z'), null);
  assert.ok(validateHubUrl('ftp://x'));
  assert.equal(clampRadius(10), 100);
  assert.equal(clampRadius(99999), 5000);
  assert.equal(clampRadius(NaN), 100);
});

test('pruneOutbox drops stale and excess signals', () => {
  const mk = (age: number) => ({ ...planEvent('exit', 'home', places, settings, EMPTY_STATE, T - age).signal! });
  const out = pruneOutbox([mk(25 * 3600_000), mk(1000)], T);
  assert.equal(out.length, 1);
  assert.equal(pruneOutbox(Array.from({ length: 60 }, () => mk(0)), T).length, 50);
});

test('greeting follows the time of day', () => {
  const at = (h: number) => new Date(2026, 0, 1, h, 0);
  assert.equal(greeting(at(8)), 'Good morning.');
  assert.equal(greeting(at(14)), 'Good afternoon.');
  assert.equal(greeting(at(19)), 'Good evening.');
  assert.equal(greeting(at(2)), 'Hello.');
});

test('spoken reminder reads naturally', () => {
  const eve = new Date(2026, 0, 1, 19, 0);
  assert.equal(spokenReminder('Home', 'Take out the bins', eve), "Good evening. You've arrived at Home. A reminder: take out the bins.");
  assert.equal(spokenReminder('Gym', '  return   towel! ', eve), "Good evening. You've arrived at Gym. A reminder: return towel!");
  assert.equal(spokenReminder('Gym', '', eve), "Good evening. You've arrived at Gym.");
});

test('voice settings are clamped', () => {
  assert.equal(clampVoice(5, PITCH_RANGE), 2);
  assert.equal(clampVoice(0.123, PITCH_RANGE), 0.5);
  assert.equal(clampVoice(0.951, PITCH_RANGE), 0.95);
  assert.equal(clampVoice(NaN, PITCH_RANGE), 1);
});

test('voices: premium detected from identifier, novelty and non-English removed, best first', () => {
  assert.equal(voiceTier({ identifier: 'com.apple.voice.premium.en-US.Zoe', quality: 'Default' }), 'Premium');
  assert.equal(voiceTier({ identifier: 'com.apple.voice.compact.en-US.Samantha', quality: 'Enhanced' }), 'Enhanced');
  const ranked = rankVoices([
    { identifier: 'com.apple.voice.compact.en-GB.Daniel', name: 'Daniel', language: 'en-GB', quality: 'Default' },
    { identifier: 'com.apple.voice.compact.en-US.Samantha', name: 'Samantha', language: 'en-US', quality: 'Default' },
    { identifier: 'com.apple.voice.enhanced.en-US.Evan', name: 'Evan', language: 'en-US', quality: 'Enhanced' },
    { identifier: 'com.apple.voice.premium.en-US.Zoe', name: 'Zoe', language: 'en-US', quality: 'Default' },
    { identifier: 'com.apple.speech.synthesis.voice.Zarvox', name: 'Zarvox', language: 'en-US', quality: 'Default' },
    { identifier: 'com.apple.voice.compact.fr-FR.Thomas', name: 'Thomas', language: 'fr-FR', quality: 'Default' },
  ]);
  assert.deepEqual(ranked.map((v) => v.name), ['Daniel', 'Zoe', 'Evan', 'Samantha']); // British first
});

test('hub addresses: old webhook URLs and trailing slashes are normalised', () => {
  assert.equal(normalizeHubUrl(' https://hub.example/signal '), 'https://hub.example');
  assert.equal(normalizeHubUrl('https://hub.example//'), 'https://hub.example');
  assert.equal(hubEndpoint({ hubUrl: 'https://hub.example/' }, '/ask'), 'https://hub.example/ask');
  assert.equal(hubEndpoint({ hubUrl: 'https://hub.example/signal' }, '/signal'), 'https://hub.example/signal');
  assert.equal(hubEndpoint({ hubUrl: '' }, '/ask'), '');
});

test('conversation history resets after a quiet spell and is capped', () => {
  const t = (i: number, at: number) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: String(i), at });
  const turns = Array.from({ length: 30 }, (_, i) => t(i, T + i));
  assert.equal(activeHistory(turns, T + 30).length, 20);
  assert.equal(activeHistory(turns, T + 29 + CONVERSATION_IDLE_MS + 1).length, 0);
  assert.deepEqual(activeHistory([], T), []);
});

import { applyActions, parseActions, placesForBeatrix } from '../src/core.ts';

test('parseActions keeps only well-formed actions', () => {
  const acts = parseActions([
    { type: 'set_task', placeId: 'shop', task: ' buy eggs ', remindOnce: true },
    { type: 'set_task', placeId: 'shop', task: '' },
    { type: 'add_place', name: 'Gym', task: '', remindOnce: false },
    { type: 'set_active', placeId: 'home', active: 'yes' },
    { type: 'delete_everything' },
    null,
  ]);
  assert.deepEqual(acts, [
    { type: 'set_task', placeId: 'shop', task: 'buy eggs', remindOnce: true },
    { type: 'add_place', name: 'Gym', task: '', remindOnce: false },
  ]);
  assert.deepEqual(parseActions('nope'), []);
});

test('applyActions changes tasks, pauses places and saves new ones here', () => {
  const start = [{ ...home, task: '' }, { ...shop, remindOnArrive: false }];
  const { places: next, notes } = applyActions(
    start,
    [
      { type: 'set_task', placeId: 'shop', task: 'buy eggs', remindOnce: false },
      { type: 'set_active', placeId: 'home', active: false },
      { type: 'add_place', name: 'Gym', task: 'return towel', remindOnce: true },
      { type: 'clear_task', placeId: 'gone' },
    ],
    { latitude: 1, longitude: 2 },
  );
  assert.equal(next.find((p) => p.id === 'shop')?.task, 'buy eggs');
  assert.equal(next.find((p) => p.id === 'shop')?.remindOnArrive, true);
  assert.equal(next.find((p) => p.id === 'home')?.enabled, false);
  const gym = next.find((p) => p.name === 'Gym');
  assert.ok(gym && gym.latitude === 1 && gym.task === 'return towel' && gym.remindOnce);
  assert.equal(notes.length, 1);
  assert.equal(start[1].task, 'Buy milk'); // original untouched
});

test('applyActions without a location skips new places with a note', () => {
  const { places: next, notes } = applyActions([home], [{ type: 'add_place', name: 'Gym', task: '', remindOnce: false }], null);
  assert.equal(next.length, 1);
  assert.match(notes[0], /couldn't get your location/);
  assert.deepEqual(Object.keys(placesForBeatrix([home])[0]).sort(), ['enabled', 'id', 'name', 'remindOnce', 'task']);
});

import { parseClock, formatClock, localDate, shouldAutoPlayBriefing } from '../src/core.ts';

test('briefing time parsing', () => {
  assert.deepEqual(parseClock('7:30'), { hour: 7, minute: 30 });
  assert.deepEqual(parseClock(' 19:05 '), { hour: 19, minute: 5 });
  assert.equal(parseClock('25:00'), null);
  assert.equal(parseClock('7.30'), null);
  assert.equal(formatClock({ hour: 7, minute: 5 }), '07:05');
  assert.equal(localDate(new Date(2026, 0, 9, 23, 59)), '2026-01-09');
});

test('briefing auto-plays once a day, between the briefing time and noon', () => {
  const s = { ...DEFAULT_SETTINGS, briefingTime: '07:30' };
  const at = (h: number, m = 0) => new Date(2026, 10, 22, h, m);
  assert.equal(shouldAutoPlayBriefing(at(7, 29), s, ''), false);
  assert.equal(shouldAutoPlayBriefing(at(7, 30), s, ''), true);
  assert.equal(shouldAutoPlayBriefing(at(9), s, '2026-11-21'), true);
  assert.equal(shouldAutoPlayBriefing(at(9), s, '2026-11-22'), false);
  assert.equal(shouldAutoPlayBriefing(at(12), s, ''), false);
  assert.equal(shouldAutoPlayBriefing(at(9), { ...s, briefingAutoPlay: false }, ''), false);
  assert.equal(shouldAutoPlayBriefing(at(9), { ...s, briefingEnabled: false }, ''), false);
});

import { speakUrl, CLOUD_VOICES } from '../src/core.ts';

test('cloud voice URL', () => {
  assert.equal(CLOUD_VOICES[0].id, 'neptune');
  assert.equal(speakUrl({ hubUrl: 'https://hub.example/', cloudVoice: 'neptune' }, ' Good evening & welcome '), 'https://hub.example/speak?voice=neptune&text=Good%20evening%20%26%20welcome');
  assert.equal(speakUrl({ hubUrl: 'https://hub.example', cloudVoice: '' }, 'hi'), '');
  assert.equal(speakUrl({ hubUrl: '', cloudVoice: 'neptune' }, 'hi'), '');
  assert.equal(speakUrl({ hubUrl: 'https://h', cloudVoice: 'neptune' }, 'x'.repeat(3000)).length, 'https://h/speak?voice=neptune&text='.length + 2000);
});

import { eventTimes, eventForBeatrix } from '../src/core.ts';

test('calendar: event times from Smith are local, all-day events span the day', () => {
  const t = eventTimes({ start: '2026-11-28T10:00', durationMinutes: 30, allDay: false })!;
  assert.deepEqual([t.startDate.getHours(), t.startDate.getMinutes(), t.startDate.getDate()], [10, 0, 28]);
  assert.equal(t.endDate.getTime() - t.startDate.getTime(), 30 * 60_000);
  assert.equal(eventTimes({ start: '2026-11-28T10:00', durationMinutes: 0, allDay: false })!.endDate.getHours(), 11);
  const d = eventTimes({ start: '2026-12-01', durationMinutes: 0, allDay: true })!;
  assert.deepEqual([d.startDate.getDate(), d.endDate.getDate(), d.startDate.getHours()], [1, 2, 0]);
  assert.equal(eventTimes({ start: '2026-12-01', durationMinutes: 60, allDay: false }), null);
  assert.equal(eventTimes({ start: 'friday', durationMinutes: 60, allDay: true }), null);
});

test('calendar: events are shaped for Smith, actions are validated', () => {
  const allDay = eventForBeatrix({ title: 'Trip', startDate: new Date(2026, 11, 1), endDate: new Date(2026, 11, 2), allDay: true, location: null });
  assert.deepEqual([allDay.start, allDay.end, allDay.location], ['2026-12-01', '2026-12-02', '']);
  const timed = eventForBeatrix({ startDate: '2026-11-24T16:00:00.000Z', endDate: '2026-11-24T17:00:00.000Z' });
  assert.deepEqual([timed.title, timed.start, timed.allDay], ['Untitled event', '2026-11-24T16:00:00.000Z', false]);
  assert.deepEqual(parseActions([
    { type: 'add_event', title: 'Dentist', start: '2026-11-28T10:00', durationMinutes: 60, allDay: false, location: '' },
    { type: 'add_event', title: 'Bad', start: 'tomorrow', durationMinutes: 60, allDay: false },
  ]).map((a) => a.type), ['add_event']);
});

import { hasText, smsUrl, looksLikeNumber } from '../src/core.ts';

test('texts: offered on the right event, once per cooldown, and the place is watched for it', () => {
  const office = newPlace({ id: 'office', name: 'Office', latitude: 1, longitude: 1, remindOnArrive: false,
    textWhen: 'arrive', textTo: '+1 555 123 4567', textToName: 'Sam', textMessage: "I'm at the office" });
  assert.ok(hasText(office));
  const r = regionsFor([office])[0];
  assert.deepEqual([r.notifyOnEnter, r.notifyOnExit], [true, false]);

  const arrive = planEvent('enter', 'office', [office], settings, EMPTY_STATE, T);
  assert.deepEqual(arrive.text, { to: '+1 555 123 4567', name: 'Sam', message: "I'm at the office" });
  assert.equal(planEvent('exit', 'office', [office], settings, EMPTY_STATE, T).text, null);
  let s = planEvent('exit', 'office', [office], settings, arrive.state, T + 1000).state;
  assert.equal(planEvent('enter', 'office', [office], settings, s, T + 2000).text, null); // bounce
  assert.ok(!hasText({ ...office, textMessage: ' ' }));
  assert.equal(regionsFor([{ ...office, textWhen: '' }]).length, 0);
});

test('texts: Smith sets them up with a number from Contacts, or turns them off', () => {
  const office = newPlace({ id: 'office', name: 'Office', latitude: 1, longitude: 1 });
  const acts = parseActions([
    { type: 'set_text', placeId: 'office', when: 'leave', recipient: 'Sam', message: 'On my way home' },
    { type: 'set_text', placeId: 'office', when: 'arrive', recipient: '', message: 'x' },
    { type: 'set_text', placeId: 'office', when: 'off', recipient: '', message: '' },
  ]);
  assert.equal(acts.length, 2);
  const resolved = { ...acts[0], number: '+15551234567', name: 'Sam Smith' } as typeof acts[0];
  const on = applyActions([office], [resolved], null);
  assert.deepEqual(
    [on.places[0].textWhen, on.places[0].textTo, on.places[0].textToName, on.places[0].textMessage],
    ['leave', '+15551234567', 'Sam Smith', 'On my way home'],
  );
  assert.equal(placesForBeatrix(on.places)[0].text?.to, 'Sam Smith');
  const notFound = applyActions([office], [acts[0]], null);
  assert.match(notFound.notes[0], /couldn't find a phone number for Sam/);
  assert.equal(applyActions(on.places, [acts[1]], null).places[0].textWhen, '');
});

test('texts: Messages link and number detection', () => {
  assert.equal(smsUrl('+1 (555) 123-4567', "I'm here & safe"), 'sms:+15551234567&body=I%27m%20here%20%26%20safe'.replace('%27', "'"));
  assert.ok(looksLikeNumber('+1 555 123 4567'));
  assert.ok(!looksLikeNumber('Sam'));
});

import { searchQueries, pickNearest } from '../src/core.ts';

test('place search: try the user\'s city first, pick the nearest match', () => {
  assert.deepEqual(searchQueries('Target on Main Street', 'Springfield', 'Illinois'), ['Target on Main Street, Springfield, Illinois', 'Target on Main Street']);
  assert.deepEqual(searchQueries('123 Elm St, Springfield', 'Springfield', 'Illinois'), ['123 Elm St, Springfield']);
  assert.deepEqual(searchQueries('  ', 'x', null), []);
  const near = { latitude: 39.78, longitude: -89.65 };
  const far = { latitude: 37.2, longitude: -93.29 };
  assert.equal(pickNearest([far, near], { latitude: 39.8, longitude: -89.6 }), near);
  assert.equal(pickNearest([far, near], null), far);
  assert.equal(pickNearest([], null), null);
});

test('Smith can add a place found by search; unfound searches leave a note', () => {
  const acts = parseActions([{ type: 'add_place', name: 'Shop', task: 'buy batteries', remindOnce: true, query: 'Target on Main Street' }]);
  assert.equal(acts[0].type === 'add_place' && acts[0].query, 'Target on Main Street');
  const found = applyActions([], [{ ...acts[0], latitude: 39.78, longitude: -89.65 } as typeof acts[0]], { latitude: 0, longitude: 0 });
  assert.deepEqual([found.places[0].name, found.places[0].latitude, found.places[0].task], ['Shop', 39.78, 'buy batteries']);
  const missing = applyActions([], acts, { latitude: 0, longitude: 0 }); // must not fall back to "here"
  assert.equal(missing.places.length, 0);
  assert.match(missing.notes[0], /couldn't find "Target on Main Street"/);
});

import { parseFollowups, followupDue, followupPlaceIds, followupTitle } from '../src/core.ts';

test('follow-ups from texts: parsed, due times local, their places watched for arrival', () => {
  const f = parseFollowups([
    { id: 'f1', text: 'Pick up milk', from: 'Sam', due: '', placeId: 'shop' },
    { id: 'f2', text: 'Call the plumber', from: 'Sam', due: '2026-11-24T09:00', placeId: '' },
    { id: '', text: 'no id' },
    'junk',
  ]);
  assert.deepEqual(f.map((x) => x.id), ['f1', 'f2']);
  const due = followupDue(f[1])!;
  assert.deepEqual([due.getDate(), due.getHours(), due.getMinutes()], [24, 9, 0]);
  assert.equal(followupDue(f[0]), null);
  assert.deepEqual([...followupPlaceIds(f)], ['shop']);
  assert.equal(followupTitle(f[0]), 'Sam asked');
  assert.equal(followupTitle({ from: '' }), 'From your texts');

  // A place with nothing else set up is still watched for arrival when a request is tied to it.
  const plainShop = newPlace({ id: 'shop', name: 'Shop', latitude: 1, longitude: 1, task: '', signalOnArrive: false });
  assert.equal(regionsFor([plainShop]).length, 0);
  const r = regionsFor([plainShop], followupPlaceIds(f));
  assert.deepEqual([r.length, r[0].notifyOnEnter, r[0].notifyOnExit], [1, true, false]);
  assert.equal(regionsFor([{ ...plainShop, enabled: false }], followupPlaceIds(f)).length, 0);
});

import { followupRemindAt, followupEvent } from '../src/core.ts';

test('items from texts: kinds, plan lead times and calendar events', () => {
  const [plan, info] = parseFollowups([
    { id: 'f2', kind: 'plan', text: "Dinner at Mom's", from: 'Sam', due: '2026-11-28T18:30', where: "Mom's house", placeId: '', remindBefore: 60 },
    { id: 'f3', kind: 'weird', text: 'School closed Monday', from: 'Sam', due: '', placeId: '', remindBefore: -5 },
  ]);
  assert.deepEqual([plan.kind, info.kind, info.remindBefore], ['plan', 'task', 0]);
  const at = followupRemindAt(plan)!;
  assert.deepEqual([at.getHours(), at.getMinutes()], [17, 30]);
  assert.deepEqual(followupEvent(plan), { type: 'add_event', title: "Dinner at Mom's", start: '2026-11-28T18:30', durationMinutes: 60, allDay: false, location: "Mom's house" });
  assert.equal(followupEvent(info), null);
  assert.equal(followupTitle(plan), 'Plan with Sam');
});

test('Activity shows what happened in plain words, nothing for quiet arrivals or repeats', () => {
  assert.equal(planEvent('enter', 'shop', places, settings, EMPTY_STATE, T).log, 'Arrived at Shop: reminded you: Buy milk, told your hub');
  assert.equal(planEvent('exit', 'home', places, settings, EMPTY_STATE, T).log, 'Left Home: told your hub');
  assert.equal(planEvent('enter', 'home', places, settings, EMPTY_STATE, T).log, ''); // nothing to do on arriving home
  assert.equal(planEvent('exit', 'nowhere', places, settings, EMPTY_STATE, T).log, '');
});

import { pickBeatrixVoice } from '../src/core.ts';

test("Beatrix's voice: Serena Premium if downloaded, else the best British female voice", () => {
  const v = (identifier: string, name: string, language: string) => ({ identifier, name, language, quality: 'Default' });
  const all = rankVoices([
    v('com.apple.voice.compact.en-GB.Daniel', 'Daniel', 'en-GB'),
    v('com.apple.voice.enhanced.en-GB.Kate', 'Kate', 'en-GB'),
    v('com.apple.voice.premium.en-GB.Serena', 'Serena', 'en-GB'),
    v('com.apple.voice.premium.en-US.Zoe', 'Zoe', 'en-US'),
  ]);
  assert.equal(pickBeatrixVoice(all), 'com.apple.voice.premium.en-GB.Serena');
  assert.equal(pickBeatrixVoice(all.filter((x) => x.name !== 'Serena')), 'com.apple.voice.enhanced.en-GB.Kate');
  assert.equal(pickBeatrixVoice(all.filter((x) => x.language === 'en-GB' && x.name === 'Daniel')), 'com.apple.voice.compact.en-GB.Daniel');
  assert.equal(pickBeatrixVoice([]), '');
  assert.equal(DEFAULT_SETTINGS.cloudVoice, ''); // iPhone voice by default
});

test('quick-capture notes keep their source', () => {
  const [n] = parseFollowups([{ id: 'f1', kind: 'task', text: 'Budget for Lee', from: 'Lee', source: 'note' }]);
  assert.equal(n.source, 'note');
  assert.equal(parseFollowups([{ id: 'f2', kind: 'task', text: 'x', source: 'weird' }])[0].source, 'text');
});
