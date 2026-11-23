import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { pushToken } from './push';
import { followupRemindAt, followupTitle, hubEndpoint, parseFollowups, placesForBeatrix, type Followup, type Place, type Settings } from './core';

const KEY = 'lr.followups';
const NOTIFIED_KEY = 'lr.followupsNotified';
const PREFIX = 'followup-';

export async function loadFollowups(): Promise<{ followups: Followup[]; contact: string }> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return { followups: [], contact: '' };
}

function authHeaders(settings: Settings): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.authToken.trim()) h.Authorization = `Bearer ${settings.authToken.trim()}`;
  return h;
}

/**
 * Check in with the hub: share places, get the open requests from texts, keep them
 * locally (so arrival reminders work offline) and schedule the timed ones.
 * Returns the list, or null if the hub couldn't be reached.
 */
export async function syncFollowups(settings: Settings, places: Place[]): Promise<{ followups: Followup[]; contact: string } | null> {
  const url = hubEndpoint(settings, '/sync');
  if (!url) return null;
  try {
    const token = await pushToken();
    const res = await fetch(url, {
      method: 'POST',
      headers: authHeaders(settings),
      body: JSON.stringify({ places: placesForBeatrix(places), ...(token ? { pushToken: token } : {}) }),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { followups?: unknown; contact?: string; push?: boolean };
    const data = { followups: parseFollowups(body.followups), contact: typeof body.contact === 'string' ? body.contact : '' };
    await AsyncStorage.setItem(KEY, JSON.stringify(data));
    // When the hub can push, it sends timed reminders itself (even with Beatrix closed);
    // otherwise the phone schedules them locally.
    await scheduleTimed(body.push === true ? [] : data.followups);
    return data;
  } catch {
    return null;
  }
}

/** One notification per timed request, at its due time; old ones are replaced. */
async function scheduleTimed(followups: Followup[]): Promise<void> {
  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    await Promise.all(
      scheduled.filter((n) => n.identifier.startsWith(PREFIX)).map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)),
    );
    const now = Date.now();
    for (const f of followups) {
      const due = followupRemindAt(f);
      if (!due || due.getTime() <= now) continue;
      await Notifications.scheduleNotificationAsync({
        identifier: PREFIX + f.id,
        content: { title: followupTitle(f), body: [f.text, f.where].filter(Boolean).join(' · '), data: { followup: f.id }, sound: true },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: due },
      });
    }
  } catch {
    // Notifications not allowed: the requests still show in the app and in Beatrix's answers.
  }
}

/** Requests tied to a place, as notifications on arrival. Each at most once every 3 hours. */
export async function notifyFollowupsAt(placeId: string): Promise<number> {
  const { followups } = await loadFollowups();
  const here = followups.filter((f) => f.placeId === placeId);
  if (!here.length) return 0;
  let notified: Record<string, number> = {};
  try {
    notified = JSON.parse((await AsyncStorage.getItem(NOTIFIED_KEY)) ?? '{}');
  } catch {}
  const now = Date.now();
  let count = 0;
  for (const f of here) {
    if (now - (notified[f.id] ?? 0) < 3 * 3600_000) continue;
    await Notifications.scheduleNotificationAsync({
      content: { title: followupTitle(f), body: f.text, data: { followup: f.id }, sound: true },
      trigger: null,
    });
    notified[f.id] = now;
    count++;
  }
  await AsyncStorage.setItem(NOTIFIED_KEY, JSON.stringify(notified));
  return count;
}

/** Tick a request off (from the home screen). */
export async function completeFollowup(settings: Settings, id: string): Promise<boolean> {
  const url = hubEndpoint(settings, '/followups/done');
  if (!url) return false;
  try {
    const res = await fetch(url, { method: 'POST', headers: authHeaders(settings), body: JSON.stringify({ id }) });
    if (!res.ok && res.status !== 404) return false;
    const data = await loadFollowups();
    data.followups = data.followups.filter((f) => f.id !== id);
    await AsyncStorage.setItem(KEY, JSON.stringify(data));
    await Notifications.cancelScheduledNotificationAsync(PREFIX + id).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

const CAL_KEY = 'lr.followupsInCalendar';

/** Ids of plans already added to the calendar from the "From …" card. */
export async function loadAddedToCalendar(): Promise<string[]> {
  try {
    return JSON.parse((await AsyncStorage.getItem(CAL_KEY)) ?? '[]');
  } catch {
    return [];
  }
}

export async function markAddedToCalendar(id: string): Promise<void> {
  const ids = await loadAddedToCalendar();
  if (!ids.includes(id)) await AsyncStorage.setItem(CAL_KEY, JSON.stringify([...ids, id].slice(-200)));
}
