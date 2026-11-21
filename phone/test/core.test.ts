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
  validateWebhookUrl,
  clampRadius,
} from '../src/core.ts';

const settings: Settings = { webhookUrl: 'https://example.test/hook', authToken: 't', deviceName: 'Phone' };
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
  assert.deepEqual(plan.reminder, { title: "You're at Shop", body: 'Buy milk' });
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
  assert.match(again.log, /duplicate/);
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
  const plan = planEvent('exit', 'home', places, { ...settings, webhookUrl: '' }, EMPTY_STATE, T);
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
  assert.equal(validateWebhookUrl(''), null);
  assert.equal(validateWebhookUrl('https://x.y/z'), null);
  assert.ok(validateWebhookUrl('ftp://x'));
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
