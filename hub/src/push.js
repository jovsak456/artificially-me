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

/** "Sat 6:30 PM" from a local "YYYY-MM-DDTHH:MM" (no time zone maths needed: it's already local). */
export function friendlyTime(local) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local ?? '');
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
}

const details = (f) => [f.due ? friendlyTime(f.due) : '', f.where || ''].filter(Boolean).join(' · ');

/** What a notification says about an item, by kind and moment. */
export function notification(f, moment) {
  const who = f.from || '';
  const kind = f.kind || 'task';
  const extra = details(f);
  if (moment === 'new') {
    const title = kind === 'task' ? (who ? `${who} asked` : 'New request') : kind === 'plan' ? (who ? `Plan with ${who}` : 'New plan') : who ? `From ${who}` : 'Worth knowing';
    return { title, body: extra ? `${f.text} · ${extra}` : f.text };
  }
  if (moment === 'changed') {
    return { title: who ? `Changed (${who})` : 'Plan changed', body: extra ? `${f.text} · now ${extra}` : f.text };
  }
  // Due.
  if (kind === 'plan' && f.remindBefore) {
    const lead = f.remindBefore >= 60 && f.remindBefore % 60 === 0 ? `${f.remindBefore / 60} hour${f.remindBefore === 60 ? '' : 's'}` : `${f.remindBefore} min`;
    return { title: `In ${lead}`, body: `${f.text}${extra ? ` · ${extra}` : ''}` };
  }
  return { title: who ? `${who} asked` : 'Reminder', body: `${f.text}${f.where ? ` · ${f.where}` : ''}` };
}

/** Push brand-new items, and changed times or places, right away. Returns how many were sent. */
export async function pushNewFollowups(store, fetchImpl = fetch) {
  const sentNew = await pushWhere(store, fetchImpl, (f) => !f.pushedNew, 'pushedNew', (f) => notification(f, 'new'));
  // A brand-new item already carries its details; only announce changes to older ones.
  const sentChanged = await pushWhere(store, fetchImpl, (f) => f.changed && f.pushedNew && !f.pushedChange, 'pushedChange', (f) => notification(f, 'changed'));
  return sentNew + sentChanged;
}

/** Push items whose reminder time has come (for plans, their lead time before). */
export async function pushDueFollowups(store, now = new Date(), fetchImpl = fetch) {
  const tz = await store.getTimeZone();
  return pushWhere(
    store,
    fetchImpl,
    (f) => {
      if (!f.due || f.pushedDue) return false;
      const at = zonedToUtc(f.due, tz);
      if (!at) return false;
      const remindAt = new Date(at.getTime() - (f.remindBefore || 0) * 60_000);
      return remindAt <= now && now - remindAt < 6 * 3600 * 1000; // skip stale ones (e.g. hub was off)
    },
    'pushedDue',
    (f) => notification(f, 'due'),
  );
}

async function pushWhere(store, fetchImpl, pick, flag, message) {
  const token = await store.getPushToken();
  if (!token) return 0;
  const list = await store.getFollowups();
  const todo = list.filter((f) => f.status === 'open' && pick(f));
  if (!todo.length) return 0;
  let sent = 0;
  for (const f of todo) {
    const r = await sendPush(token, { ...message(f), data: { followup: f.id } }, fetchImpl);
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
