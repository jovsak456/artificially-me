import { EntityTypes, getCalendarPermissions, getCalendars, getDefaultCalendarSync, listEvents, requestCalendarPermissions } from 'expo-calendar';
import { eventForBeatrix, eventTimes, type CalendarEventForBeatrix, type Settings, type BeatrixAction } from './core';

const DAYS_AHEAD = 7;
const MAX_EVENTS = 60;

/** Ask for full calendar access if we haven't yet. Resolves true when granted. */
export async function ensureCalendarAccess(): Promise<boolean> {
  try {
    const current = await getCalendarPermissions();
    if (current.granted) return true;
    if (!current.canAskAgain) return false;
    return (await requestCalendarPermissions()).granted;
  } catch {
    return false;
  }
}

/**
 * Events from all the iPhone's calendars, from the start of today for a week.
 * undefined when calendar sharing is off or access wasn't granted.
 */
export async function upcomingEvents(settings: Settings): Promise<CalendarEventForBeatrix[] | undefined> {
  if (!settings.calendarEnabled) return undefined;
  if (!(await ensureCalendarAccess())) return undefined;
  try {
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + DAYS_AHEAD);
    const calendars = await getCalendars(EntityTypes.EVENT);
    if (!calendars.length) return [];
    const events = await listEvents(calendars, from, to);
    return events
      .map((e) => eventForBeatrix(e))
      .sort((a, b) => a.start.localeCompare(b.start))
      .slice(0, MAX_EVENTS);
  } catch {
    return undefined;
  }
}

/** Add Beatrix's calendar events. Returns notes about anything that couldn't be added. */
export async function applyCalendarActions(settings: Settings, actions: BeatrixAction[]): Promise<string[]> {
  const adds = actions.filter((a): a is Extract<BeatrixAction, { type: 'add_event' }> => a.type === 'add_event');
  if (!adds.length) return [];
  if (!settings.calendarEnabled || !(await ensureCalendarAccess())) {
    return ["I couldn't add that to your calendar, because Beatrix doesn't have calendar access. You can allow it in Settings."];
  }
  const notes: string[] = [];
  let calendar;
  try {
    calendar = getDefaultCalendarSync();
  } catch {
    return ["I couldn't find your default calendar, so nothing was added."];
  }
  for (const a of adds) {
    const times = eventTimes(a);
    if (!times) {
      notes.push(`I couldn't work out the time for ${a.title}, so it wasn't added.`);
      continue;
    }
    try {
      await calendar.createEvent({
        title: a.title,
        startDate: times.startDate,
        endDate: times.endDate,
        allDay: a.allDay,
        location: a.location || null,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
    } catch {
      notes.push(`Something went wrong adding ${a.title} to your calendar.`);
    }
  }
  return notes;
}
