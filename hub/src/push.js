// Push notifications to the phone through Expo's free push service (which talks to Apple).
const EXPO_PUSH = 'https://exp.host/--/api/v2/push/send';

export const isPushToken = (t) => typeof t === 'string' && /^Expo(nent)?PushToken\[[^\]]{8,200}\]$/.test(t);

/**
 * Send one notification. Returns 'ok', 'gone' (the app was deleted or the token is
 * stale; stop using it) or 'error'.
 */
export async function sendPush(token, { title, body, data = {} }, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(EXPO_PUSH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify([{ to: token, title, body, data, sound: 'default', priority: 'high' }]),
    });
    if (!res.ok) return 'error';
    const ticket = (await res.json())?.data?.[0];
    if (ticket?.status === 'ok') return 'ok';
    return ticket?.details?.error === 'DeviceNotRegistered' ? 'gone' : 'error';
  } catch {
    return 'error';
  }
}

/** The UTC instant of a local "YYYY-MM-DDTHH:MM" wall-clock time in `timeZone`. */
export function zonedToUtc(local, timeZone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local ?? '');
  if (!m) return null;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (!timeZone) return new Date(asUtc);
  try {
    // Find the zone's offset at that moment (twice, to settle around DST changes).
    let guess = asUtc;
    for (let i = 0; i < 2; i++) {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
          .formatToParts(new Date(guess))
          .map((p) => [p.type, p.value]),
      );
      const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
      guess = asUtc - (shown - guess);
    }
    return new Date(guess);
  } catch {
    return new Date(asUtc);
  }
}

const title = (f) => (f.from ? `${f.from} asked` : 'From your texts');

/** Push brand-new requests right away. Returns how many were sent. */
export async function pushNewFollowups(store, fetchImpl = fetch) {
  return pushWhere(store, fetchImpl, (f) => !f.pushedNew, 'pushedNew', (f) => f.text);
}

/** Push requests whose due time has come. Returns how many were sent. */
export async function pushDueFollowups(store, now = new Date(), fetchImpl = fetch) {
  const tz = await store.getTimeZone();
  return pushWhere(
    store,
    fetchImpl,
    (f) => {
      if (!f.due || f.pushedDue) return false;
      const at = zonedToUtc(f.due, tz);
      return at && at <= now && now - at < 6 * 3600 * 1000; // skip stale ones (e.g. hub was off)
    },
    'pushedDue',
    (f) => `Reminder: ${f.text}`,
  );
}

async function pushWhere(store, fetchImpl, pick, flag, bodyOf) {
  const token = await store.getPushToken();
  if (!token) return 0;
  const list = await store.getFollowups();
  const todo = list.filter((f) => f.status === 'open' && pick(f));
  if (!todo.length) return 0;
  let sent = 0;
  for (const f of todo) {
    const r = await sendPush(token, { title: title(f), body: bodyOf(f), data: { followup: f.id } }, fetchImpl);
    if (r === 'gone') {
      await store.setPushToken('');
      break;
    }
    if (r === 'ok') {
      f[flag] = true;
      sent++;
    }
  }
  if (sent) await store.saveFollowups(list);
  return sent;
}
