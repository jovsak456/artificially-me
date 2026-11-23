/**
 * Background geofencing.
 *
 * `defineTask` must run when the JS bundle loads (also when the OS wakes the
 * app in the background), so this file is imported from index.ts before the
 * React tree is registered.
 */
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { followupPlaceIds, planEvent, presenceAt, regionsFor, type GeofenceKind, type Place } from './core';
import { loadFollowups, notifyFollowupsAt } from './followups';
import { showReminder, showTextPrompt } from './notify';
import { flushOutbox, sendOrQueue } from './signals';
import { say } from './speech';
import {
  appendLog,
  loadPlaces,
  loadSettings,
  loadState,
  savePlaces,
  saveMonitoring,
  saveState,
} from './storage';

export const GEOFENCE_TASK = 'location-reminder-geofence';

type GeofenceData = {
  eventType: Location.LocationGeofencingEventType;
  region: Location.LocationRegion;
};

/** Listeners (the UI) that want to know when background work changed stored data. */
const listeners = new Set<() => void>();
export function onDataChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = () => listeners.forEach((fn) => fn());

// Events can arrive in bursts; handle them one at a time so storage writes don't race.
let queue: Promise<void> = Promise.resolve();

export async function handleGeofenceEvent(kind: GeofenceKind, placeId: string): Promise<void> {
  const [places, settings, state] = await Promise.all([loadPlaces(), loadSettings(), loadState()]);
  const plan = planEvent(kind, placeId, places, settings, state, Date.now());
  await saveState(plan.state);
  if (plan.log) await appendLog(plan.log);

  if (plan.placePatch) {
    await savePlaces(places.map((p) => (p.id === placeId ? { ...p, ...plan.placePatch } : p)));
  }
  if (plan.reminder) {
    await showReminder(plan.reminder);
    if (settings.speakReminders) {
      try {
        await say(plan.reminder.spoken, settings);
      } catch {
        // The notification already went out; speech is a bonus.
      }
    }
  }
  // Requests from texts tied to this place ("pick up milk at the shop").
  if (kind === 'enter' && places.some((p) => p.id === placeId && p.enabled)) {
    const n = await notifyFollowupsAt(placeId).catch(() => 0);
    if (n) await appendLog(`Reminded you of ${n} request${n === 1 ? '' : 's'} from texts`);
  }
  if (plan.text) {
    const placeName = places.find((p) => p.id === placeId)?.name ?? 'a place';
    await showTextPrompt(plan.text, placeName, kind === 'enter');
  }
  await flushOutbox(settings);
  if (plan.signal) await sendOrQueue(plan.signal, settings);
  emit();
}

TaskManager.defineTask<GeofenceData>(GEOFENCE_TASK, async ({ data, error }) => {
  if (error) {
    await appendLog(`Geofence error: ${error.message}`);
    return;
  }
  const id = data?.region?.identifier;
  if (!id) return;
  const kind: GeofenceKind | null =
    data.eventType === Location.LocationGeofencingEventType.Enter
      ? 'enter'
      : data.eventType === Location.LocationGeofencingEventType.Exit
        ? 'exit'
        : null;
  if (!kind) return;
  queue = queue.then(() => handleGeofenceEvent(kind, id)).catch(async (e) => {
    await appendLog(`Failed to handle event: ${String(e)}`);
  });
  await queue;
});

export type PermissionResult = { ok: true } | { ok: false; reason: string };

export async function ensureLocationPermission(): Promise<PermissionResult> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (!fg.granted) return { ok: false, reason: 'Location permission was denied.' };
  const bg = await Location.requestBackgroundPermissionsAsync();
  if (!bg.granted) {
    return {
      ok: false,
      reason:
        'Background location ("Allow all the time" / "Always") is needed so reminders work while the app is closed. Enable it in system settings.',
    };
  }
  return { ok: true };
}

/**
 * (Re)register the OS geofences for the current places. Calling it again
 * replaces the previous set of regions.
 */
export async function startMonitoring(places: Place[]): Promise<number> {
  const { followups } = await loadFollowups();
  const regions = regionsFor(places, followupPlaceIds(followups));
  if (regions.length === 0) {
    await stopMonitoring(true);
    return 0;
  }

  // Seed presence from the current position so places you're already at
  // don't fire an "arrived" reminder the moment monitoring starts.
  try {
    const here = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    const state = await loadState();
    await saveState({ ...state, presence: { ...state.presence, ...presenceAt(places, here.coords) } });
  } catch {
    // No fix available; the tracker will learn presence from the first events.
  }

  await Location.startGeofencingAsync(GEOFENCE_TASK, regions);
  await saveMonitoring(true);
  return regions.length;
}

export async function stopMonitoring(keepPreference = false): Promise<void> {
  if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK)) {
    await Location.stopGeofencingAsync(GEOFENCE_TASK);
  }
  if (!keepPreference) await saveMonitoring(false);
}

export const isMonitoringActive = () => Location.hasStartedGeofencingAsync(GEOFENCE_TASK);
