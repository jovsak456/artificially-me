// Morning briefing: a short spoken summary Beatrix gives once a day.
// Written from the core profile, yesterday's journal, today's reminders, dated plans in
// memory and the weather. Saved per day, so asking again the same day costs nothing.
import { MODEL, describePlaces } from './smith.js';
import { describeCore, day } from './memory.js';
import { describeCalendar, eventsOn, parseCalendar } from './calendar.js';
import { describeFollowups } from './messages.js';

export const BRIEFING_PROMPT = `You are Beatrix (Bee for short), a calm, warm personal voice assistant with a British voice, giving your user their morning briefing. Use natural British English.
Your words are read aloud, so write plain spoken sentences only: no lists, markdown, emoji or URLs. Spell out what should be said aloud ("seventy-two degrees").
Keep it to about four to seven sentences, under a minute aloud. Start with a greeting that fits the time of day and uses their name if you know it.
Cover, only where there's something worth saying: the weather and whether to take a jacket or umbrella; today's calendar, mentioning the first event and anything unusual (don't read out a long list); items from their texts: always mention today's plans with their exact time and place, and anything due today; their reminders for today (places and tasks); plans or dates in memory that fall today or soon; a brief, useful callback to yesterday from the journal.
Don't invent anything that isn't in the information given. If there's little to say, keep it short and friendly. End with a short, natural sign-off.`;

// WMO weather codes as plain words.
const WEATHER = {
  0: 'clear skies', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain',
  66: 'freezing rain', 67: 'heavy freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'rain showers', 81: 'heavy rain showers', 82: 'violent rain showers', 85: 'snow showers', 86: 'heavy snow showers',
  95: 'thunderstorms', 96: 'thunderstorms with hail', 99: 'severe thunderstorms with hail',
};

/** Today's forecast from Open-Meteo (free, no key). Returns a sentence, or '' if unavailable. */
export async function fetchWeather({ latitude, longitude, units = 'fahrenheit' }, fetchImpl = fetch) {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return '';
  const url =
    'https://api.open-meteo.com/v1/forecast' +
    `?latitude=${latitude.toFixed(2)}&longitude=${longitude.toFixed(2)}` +
    '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code' +
    `&temperature_unit=${units === 'celsius' ? 'celsius' : 'fahrenheit'}&timezone=auto&forecast_days=1`;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return '';
    const d = (await res.json()).daily;
    const hi = Math.round(d.temperature_2m_max[0]);
    const lo = Math.round(d.temperature_2m_min[0]);
    const rain = d.precipitation_probability_max?.[0];
    const sky = WEATHER[d.weather_code?.[0]] ?? 'mixed weather';
    const unit = units === 'celsius' ? '°C' : '°F';
    return `Weather today: ${sky}, high ${hi}${unit}, low ${lo}${unit}${typeof rain === 'number' ? `, ${rain}% chance of rain` : ''}.`;
  } catch {
    return '';
  }
}

/** Words to search memory for plans dated today, e.g. "Saturday November 22 2026-11-22". */
export function todayQuery(localDate) {
  const d = new Date(`${localDate}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  const opts = { timeZone: 'UTC' };
  const weekday = d.toLocaleDateString('en-US', { ...opts, weekday: 'long' });
  const month = d.toLocaleDateString('en-US', { ...opts, month: 'long' });
  return `${weekday} ${month} ${d.getUTCDate()} ${localDate} today tomorrow`;
}

/** "Sat Nov 22, 10:02 PM" in the user's time zone. Never hand Claude raw UTC times. */
export function localWhen(iso, timeZone) {
  try {
    return new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: timeZone || 'UTC' });
  } catch {
    return iso;
  }
}

export function buildBriefingRequest({ memories, plans, places, trackingOn, signals, localTime, weather, todayEvents, timeZone = '', followups = [] }) {
  const journal = memories.filter((m) => m.kind === 'journal').slice(-2);
  const parts = [
    `It is ${localTime || 'morning'} for the user.`,
    weather || 'Weather: unavailable.',
    describeCore(memories).split('\n\nLong-term memory')[0],
    plans.length ? `Possibly relevant notes:\n${plans.map((m) => `- (${day(m.at)}) ${m.text}`).join('\n')}` : '',
    journal.length ? `Recent journal:\n${journal.map((m) => `- ${day(m.at)}: ${m.text}`).join('\n')}` : 'No journal entries yet.',
    describeCalendar(todayEvents, timeZone, "Today's calendar"),
    describeFollowups(followups, places),
    describePlaces(places, trackingOn),
    signals.length
      ? `Latest movements (user's local time):\n${signals.map((s) => `- ${localWhen(s.timestamp, timeZone)}: ${s.event === 'leaving' ? 'left' : 'arrived at'} ${s.place?.name}`).join('\n')}`
      : '',
  ].filter(Boolean);
  return {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: BRIEFING_PROMPT,
    messages: [{ role: 'user', content: parts.join('\n\n') }],
  };
}

/**
 * Today's briefing: from the cache if already written for `localDate`, otherwise written now.
 * Returns { text, date, cached }.
 */
export async function getBriefing(anthropic, store, input, fetchImpl = fetch) {
  const { localDate } = input;
  if (!input.refresh) {
    const saved = await store.getBriefing(localDate);
    if (saved) return { text: saved.text, date: localDate, cached: true };
  }
  const memories = await store.listMemories();
  const [weather, plans] = await Promise.all([
    fetchWeather(input, fetchImpl),
    store.searchMemories(todayQuery(localDate), 5),
  ]);
  const signals = (await store.list()).slice(0, 5);
  const response = await anthropic.beta.messages.create(
    buildBriefingRequest({
      memories, plans, places: input.places, trackingOn: input.trackingOn, signals, localTime: input.localTime, weather,
      todayEvents: eventsOn(input.calendar, localDate, input.timeZone), timeZone: input.timeZone,
      followups: await store.getFollowups(),
    }),
  );
  const text =
    response.stop_reason === 'refusal'
      ? "Good morning. I couldn't put your briefing together today, but I'm here if you need me."
      : response.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
  if (text) await store.saveBriefing(localDate, text);
  return { text: text || 'Good morning.', date: localDate, cached: false };
}

/** Validate a /briefing body. Returns { error } or the cleaned input. */
export function parseBriefing(body, parsePlaces) {
  if (!body || typeof body !== 'object') return { error: 'body must be a JSON object' };
  if (typeof body.localDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.localDate)) return { error: 'localDate must be YYYY-MM-DD' };
  const places = parsePlaces(body.places);
  if (places.error) return places;
  const cal = parseCalendar(body.calendar);
  if (cal.error) return cal;
  let timeZone = '';
  try {
    if (typeof body.timeZone === 'string' && body.timeZone.length < 64) {
      new Intl.DateTimeFormat('en-US', { timeZone: body.timeZone });
      timeZone = body.timeZone;
    }
  } catch {
    timeZone = '';
  }
  const num = (v, max) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max ? v : undefined);
  return {
    localDate: body.localDate,
    localTime: typeof body.localTime === 'string' ? body.localTime.slice(0, 100) : '',
    latitude: num(body.latitude, 90),
    longitude: num(body.longitude, 180),
    units: body.units === 'celsius' ? 'celsius' : 'fahrenheit',
    places: places.places,
    trackingOn: body.trackingOn === true,
    refresh: body.refresh === true,
    calendar: cal.calendar,
    timeZone,
  };
}
