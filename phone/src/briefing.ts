import * as Location from 'expo-location';
import { upcomingEvents } from './calendar';
import { hubEndpoint, localDate, placesForBeatrix, type Place, type Settings } from './core';

const TIMEOUT_MS = 45_000;

/** Fahrenheit for US locales, Celsius elsewhere. */
function units(): 'fahrenheit' | 'celsius' {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale ?? '';
    return /-(US|LR|MM)\b/i.test(locale) ? 'fahrenheit' : 'celsius';
  } catch {
    return 'fahrenheit';
  }
}

/** Last known position, rounded to about a kilometre: enough for the weather, no more. */
async function roughLocation(): Promise<{ latitude?: number; longitude?: number }> {
  try {
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) return {};
    const pos = await Location.getLastKnownPositionAsync();
    if (!pos) return {};
    return {
      latitude: Math.round(pos.coords.latitude * 100) / 100,
      longitude: Math.round(pos.coords.longitude * 100) / 100,
    };
  } catch {
    return {};
  }
}

/** Get today's briefing from the hub. Always resolves with something Beatrix can say. */
export async function fetchBriefing(
  settings: Settings,
  places: Place[],
  trackingOn: boolean,
  refresh = false,
): Promise<{ ok: boolean; text: string }> {
  const url = hubEndpoint(settings, '/briefing');
  if (!url) return { ok: false, text: 'Connect me to my hub in Settings, and I can brief you each morning.' };
  const now = new Date();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.authToken.trim()) headers.Authorization = `Bearer ${settings.authToken.trim()}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        localDate: localDate(now),
        localTime: now.toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
        ...(await roughLocation()),
        units: units(),
        places: placesForBeatrix(places),
        trackingOn,
        refresh,
        calendar: await upcomingEvents(settings),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    });
    const body = (await res.json().catch(() => null)) as { text?: string; reply?: string } | null;
    if (res.ok && body?.text) return { ok: true, text: body.text };
    if (res.status === 401) return { ok: false, text: "My hub didn't accept the access token. Check it in Settings." };
    return { ok: false, text: body?.reply ?? `I couldn't get your briefing (code ${res.status}).` };
  } catch {
    return { ok: false, text: "I couldn't reach my hub for your briefing. Try again in a moment." };
  } finally {
    clearTimeout(timer);
  }
}
