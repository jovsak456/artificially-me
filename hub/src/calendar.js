// The user's calendar, as sent by the phone (the iPhone's own calendars: iCloud, Google,
// Outlook… whatever is set up on it). The hub never stores it.

const MAX_EVENTS = 60;
const isoish = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));

/** Validate the phone's events. undefined = the phone didn't share a calendar. */
export function parseCalendar(raw) {
  if (raw === undefined || raw === null) return { calendar: undefined };
  if (!Array.isArray(raw)) return { error: 'calendar must be an array' };
  const calendar = [];
  for (const e of raw.slice(0, MAX_EVENTS)) {
    if (!e || typeof e.title !== 'string' || !isoish(e.start) || !isoish(e.end)) {
      return { error: 'calendar events need a title, start and end' };
    }
    calendar.push({
      title: e.title.slice(0, 200),
      start: e.start,
      end: e.end,
      allDay: e.allDay === true,
      location: typeof e.location === 'string' ? e.location.slice(0, 200) : '',
    });
  }
  return { calendar };
}

function fmt(iso, timeZone, opts) {
  try {
    return new Date(iso).toLocaleString('en-US', { ...opts, timeZone: timeZone || 'UTC' });
  } catch {
    return new Date(iso).toLocaleString('en-US', { ...opts, timeZone: 'UTC' });
  }
}

/** One line per event in the user's local time, e.g. "- Sat Nov 22, 3:00 PM–4:00 PM: Dentist (Main St)". */
export function describeCalendar(calendar, timeZone, heading = 'Calendar, next 7 days') {
  if (calendar === undefined) return 'Calendar: not shared (the user can allow calendar access in the Beatrix app).';
  if (!calendar.length) return `${heading}: nothing scheduled.`;
  const lines = calendar.map((e) => {
    // A bare date ("2026-11-26", how the phone sends all-day events) is a calendar day, not a UTC instant.
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(e.start);
    const dayText = fmt(dateOnly ? `${e.start}T12:00:00Z` : e.start, dateOnly ? 'UTC' : timeZone, { weekday: 'short', month: 'short', day: 'numeric' });
    const time = e.allDay
      ? 'all day'
      : `${fmt(e.start, timeZone, { hour: 'numeric', minute: '2-digit' })}–${fmt(e.end, timeZone, { hour: 'numeric', minute: '2-digit' })}`;
    return `- ${dayText}, ${time}: ${e.title}${e.location ? ` (${e.location})` : ''}`;
  });
  return `${heading}:\n${lines.join('\n')}`;
}

/** Events on the user's local date (YYYY-MM-DD). */
export function eventsOn(calendar, localDate, timeZone) {
  if (!calendar) return calendar;
  const dayOf = (iso) => {
    try {
      return new Date(iso).toLocaleDateString('en-CA', { timeZone: timeZone || 'UTC' }); // YYYY-MM-DD
    } catch {
      return iso.slice(0, 10);
    }
  };
  return calendar.filter((e) => (/^\d{4}-\d{2}-\d{2}$/.test(e.start) ? e.start === localDate : dayOf(e.start) === localDate));
}

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** Check an add_calendar_event tool call. Returns { action, result } or { error }. */
export function calendarToolToAction(input) {
  const title = typeof input?.title === 'string' ? input.title.trim().slice(0, 200) : '';
  if (!title) return { error: 'The event needs a title.' };
  const allDay = input.all_day === true;
  const start = typeof input.start === 'string' ? input.start.trim() : '';
  if (allDay ? !LOCAL_DATE.test(start.slice(0, 10)) : !LOCAL_DATE_TIME.test(start)) {
    return { error: allDay ? 'For an all-day event, start must be YYYY-MM-DD.' : 'start must be local time as YYYY-MM-DDTHH:MM.' };
  }
  const minutes = Number.isInteger(input.duration_minutes) ? input.duration_minutes : 60;
  if (!allDay && (minutes < 5 || minutes > 24 * 60)) return { error: 'duration_minutes must be between 5 and 1440.' };
  const location = typeof input.location === 'string' ? input.location.trim().slice(0, 200) : '';
  const action = { type: 'add_event', title, start: allDay ? start.slice(0, 10) : start, durationMinutes: allDay ? 0 : minutes, allDay, location };
  return { action, result: `"${title}" will be added to the user's calendar for ${action.start}${allDay ? ' (all day)' : `, ${minutes} minutes`}.` };
}
