/**
 * Pure decision logic for the location reminder app.
 *
 * Nothing in here touches React Native, Expo or the network, so it can be
 * unit-tested with plain Node (`npm test`). The geofence task and the UI call
 * into these functions and then carry out the actions they return.
 */

export type GeofenceKind = 'enter' | 'exit';

export interface Place {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  /** Geofence radius in metres. */
  radius: number;
  /** What to remember to do at this place (shown in the arrival reminder). */
  task: string;
  /** Show a local notification with `task` when you arrive. */
  remindOnArrive: boolean;
  /** Clear the task after the arrival reminder has fired once. */
  remindOnce: boolean;
  /** Send a "leaving" signal to the other application when you leave. */
  signalOnLeave: boolean;
  /** Send an "arrived" signal to the other application when you arrive. */
  signalOnArrive: boolean;
  /** Paused places are not monitored. */
  enabled: boolean;
}

export interface Settings {
  /** Where signals are POSTed. Empty = signals disabled. */
  webhookUrl: string;
  /** Sent as `Authorization: Bearer <token>` so the receiver can reject strangers. */
  authToken: string;
  /** Free-form name so the receiver knows who the signal is from. */
  deviceName: string;
}

export type Presence = 'inside' | 'outside';

export interface TrackerState {
  /** Last known presence per place id. Missing = unknown. */
  presence: Record<string, Presence>;
  /** Epoch ms of the last action fired per `${placeId}:${action}` key. */
  lastFired: Record<string, number>;
}

export type SignalEvent = 'leaving' | 'arrived';

export interface SignalPayload {
  id: string;
  event: SignalEvent;
  place: { id: string; name: string; latitude: number; longitude: number };
  task: string | null;
  device: string;
  timestamp: string;
}

export interface Reminder {
  title: string;
  body: string;
}

export interface Plan {
  reminder: Reminder | null;
  signal: SignalPayload | null;
  /** Patch to apply to the place (e.g. clearing a one-time task). */
  placePatch: Partial<Place> | null;
  /** New tracker state to persist. Always returned. */
  state: TrackerState;
  /** Human readable explanation for the event log. */
  log: string;
}

/** GPS geofences jitter at the boundary; don't repeat the same action within this window. */
export const COOLDOWN_MS = 3 * 60 * 1000;
/** iOS can monitor at most 20 regions per app. */
export const MAX_REGIONS = 20;
export const MIN_RADIUS = 100;
export const MAX_RADIUS = 5000;

export const DEFAULT_SETTINGS: Settings = { webhookUrl: '', authToken: '', deviceName: 'My phone' };
export const EMPTY_STATE: TrackerState = { presence: {}, lastFired: {} };

export function newPlace(partial: Partial<Place> & Pick<Place, 'latitude' | 'longitude'>): Place {
  return {
    id: partial.id ?? makeId(),
    name: partial.name ?? 'New place',
    radius: clampRadius(partial.radius ?? 150),
    task: partial.task ?? '',
    remindOnArrive: partial.remindOnArrive ?? true,
    remindOnce: partial.remindOnce ?? false,
    signalOnLeave: partial.signalOnLeave ?? false,
    signalOnArrive: partial.signalOnArrive ?? false,
    enabled: partial.enabled ?? true,
    latitude: partial.latitude,
    longitude: partial.longitude,
  };
}

export function makeId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function clampRadius(r: number): number {
  if (!Number.isFinite(r)) return MIN_RADIUS;
  return Math.round(Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, r)));
}

/** Does this place need the OS to watch it at all? */
export function isMonitored(p: Place): boolean {
  const remind = p.remindOnArrive && p.task.trim().length > 0;
  return p.enabled && (remind || p.signalOnLeave || p.signalOnArrive);
}

/** Geofence regions to register with the OS, capped at the platform limit. */
export function regionsFor(places: Place[]) {
  return places
    .filter(isMonitored)
    .slice(0, MAX_REGIONS)
    .map((p) => ({
      identifier: p.id,
      latitude: p.latitude,
      longitude: p.longitude,
      radius: p.radius,
      notifyOnEnter: (p.remindOnArrive && p.task.trim().length > 0) || p.signalOnArrive,
      notifyOnExit: p.signalOnLeave,
    }));
}

/** Great-circle distance in metres. */
export function distanceMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Presence for every place given where the phone is right now. Used when
 * monitoring starts so the OS's initial "you are inside" event isn't treated
 * as a fresh arrival.
 */
export function presenceAt(
  places: Place[],
  here: { latitude: number; longitude: number },
): Record<string, Presence> {
  const out: Record<string, Presence> = {};
  for (const p of places) out[p.id] = distanceMeters(p, here) <= p.radius ? 'inside' : 'outside';
  return out;
}

export function validateWebhookUrl(url: string): string | null {
  const u = url.trim();
  if (u === '') return null;
  if (!/^https?:\/\/[^\s/]+/i.test(u)) return 'Webhook URL must start with http:// or https://';
  return null;
}

/**
 * Decide what to do for one geofence event. Returns the actions to carry out
 * and the new tracker state; performs no side effects itself.
 */
export function planEvent(
  kind: GeofenceKind,
  placeId: string,
  places: Place[],
  settings: Settings,
  state: TrackerState,
  now: number,
): Plan {
  const place = places.find((p) => p.id === placeId);
  const none = (log: string, s: TrackerState = state): Plan => ({
    reminder: null,
    signal: null,
    placePatch: null,
    state: s,
    log,
  });

  if (!place) return none(`Ignored ${kind} for unknown place ${placeId}`);
  if (!place.enabled) return none(`Ignored ${kind} at ${place.name} (paused)`);

  const newPresence: Presence = kind === 'enter' ? 'inside' : 'outside';
  if (state.presence[placeId] === newPresence) {
    return none(`Ignored duplicate ${kind} at ${place.name}`);
  }

  const next: TrackerState = {
    presence: { ...state.presence, [placeId]: newPresence },
    lastFired: { ...state.lastFired },
  };

  const coolingDown = (action: string) => {
    const last = next.lastFired[`${placeId}:${action}`];
    return last !== undefined && now - last < COOLDOWN_MS;
  };
  const mark = (action: string) => {
    next.lastFired[`${placeId}:${action}`] = now;
  };

  let reminder: Reminder | null = null;
  let signal: SignalPayload | null = null;
  let placePatch: Partial<Place> | null = null;
  const notes: string[] = [];
  const task = place.task.trim();
  const signalsOn = settings.webhookUrl.trim() !== '';

  if (kind === 'enter') {
    if (place.remindOnArrive && task) {
      if (coolingDown('remind')) notes.push('reminder suppressed (cooldown)');
      else {
        reminder = { title: `You're at ${place.name}`, body: task };
        mark('remind');
        notes.push('reminder shown');
        if (place.remindOnce) placePatch = { task: '' };
      }
    }
    if (place.signalOnArrive && signalsOn) {
      if (coolingDown('arrived')) notes.push('arrived signal suppressed (cooldown)');
      else {
        signal = buildSignal('arrived', place, settings, now);
        mark('arrived');
        notes.push('arrived signal queued');
      }
    }
  } else {
    if (place.signalOnLeave && signalsOn) {
      if (coolingDown('leaving')) notes.push('leaving signal suppressed (cooldown)');
      else {
        signal = buildSignal('leaving', place, settings, now);
        mark('leaving');
        notes.push('leaving signal queued');
      }
    }
  }

  const verb = kind === 'enter' ? 'Arrived at' : 'Left';
  return {
    reminder,
    signal,
    placePatch,
    state: next,
    log: `${verb} ${place.name}${notes.length ? ': ' + notes.join(', ') : ''}`,
  };
}

export function buildSignal(
  event: SignalEvent,
  place: Place,
  settings: Settings,
  now: number,
): SignalPayload {
  return {
    id: makeId(),
    event,
    place: { id: place.id, name: place.name, latitude: place.latitude, longitude: place.longitude },
    task: place.task.trim() || null,
    device: settings.deviceName.trim() || DEFAULT_SETTINGS.deviceName,
    timestamp: new Date(now).toISOString(),
  };
}

/** Undelivered signals are kept for retry, but not forever. */
export const OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const OUTBOX_MAX = 50;

export function pruneOutbox(outbox: SignalPayload[], now: number): SignalPayload[] {
  return outbox
    .filter((s) => now - Date.parse(s.timestamp) < OUTBOX_MAX_AGE_MS)
    .slice(-OUTBOX_MAX);
}
