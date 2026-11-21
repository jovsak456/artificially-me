import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReceiver, validateSignal } from './server.js';

const signal = (over = {}) => ({
  id: 'abc',
  event: 'leaving',
  place: { id: 'home', name: 'Home', latitude: 1, longitude: 2 },
  task: null,
  device: 'Phone',
  timestamp: '2026-11-21T08:00:00.000Z',
  ...over,
});

async function withServer(opts, fn) {
  const { server, signals } = createReceiver(opts);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, signals);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const post = (base, body, headers = {}) =>
  fetch(`${base}/signal`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('accepts a valid signal and lists it', async () => {
  await withServer({}, async (base) => {
    assert.equal((await post(base, signal())).status, 200);
    const list = await (await fetch(`${base}/signals`)).json();
    assert.equal(list.length, 1);
    assert.equal(list[0].place.name, 'Home');
  });
});

test('rejects a wrong or missing token', async () => {
  await withServer({ token: 's3cret' }, async (base, signals) => {
    assert.equal((await post(base, signal())).status, 401);
    assert.equal((await post(base, signal(), { Authorization: 'Bearer nope' })).status, 401);
    assert.equal((await post(base, signal(), { Authorization: 'Bearer s3cret' })).status, 200);
    assert.equal(signals.length, 1);
  });
});

test('rejects malformed bodies', async () => {
  await withServer({}, async (base) => {
    assert.equal((await post(base, '{nope')).status, 400);
    assert.equal((await post(base, signal({ event: 'teleported' }))).status, 400);
  });
});

test('ignores retried duplicates', async () => {
  await withServer({}, async (base, signals) => {
    await post(base, signal());
    const r = await (await post(base, signal())).json();
    assert.equal(r.duplicate, true);
    assert.equal(signals.length, 1);
  });
});

test('validateSignal', () => {
  assert.equal(validateSignal(signal()), null);
  assert.ok(validateSignal(signal({ timestamp: 'yesterday' })));
  assert.ok(validateSignal(null));
});
