import { upcomingEvents } from './calendar';
import { activeHistory, hubEndpoint, parseActions, placesForSmith, type ChatTurn, type Place, type Settings, type SmithAction } from './core';

const TIMEOUT_MS = 45_000;

/** "Saturday, November 21, 7:42 PM" so Smith knows the user's day and time. */
function localTime(d: Date): string {
  try {
    return d.toLocaleString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return d.toString();
  }
}

/**
 * Ask Smith something via the hub. Always resolves with something Smith can
 * say, so the caller never has to handle errors separately.
 */
export interface AskContext {
  places: Place[];
  trackingOn: boolean;
  /** Answer, but keep this exchange out of Smith's journal. */
  private?: boolean;
}

function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    return '';
  }
}

export async function askSmith(
  text: string,
  turns: ChatTurn[],
  settings: Settings,
  context: AskContext,
): Promise<{ reply: string; ok: boolean; actions: SmithAction[] }> {
  const url = hubEndpoint(settings, '/ask');
  if (!url) return { ok: false, actions: [], reply: "I'm not connected to my hub yet. Add the hub address in Settings." };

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
        text,
        history: activeHistory(turns, Date.now()).map(({ role, text }) => ({ role, text })),
        localTime: localTime(new Date()),
        places: placesForSmith(context.places),
        trackingOn: context.trackingOn,
        private: context.private === true,
        calendar: await upcomingEvents(settings),
        timeZone: timeZone(),
      }),
    });
    if (res.status === 401) return { ok: false, actions: [], reply: "My hub didn't accept the access token. Check it in Settings." };
    const body = (await res.json().catch(() => null)) as { reply?: string; actions?: unknown } | null;
    if (body?.reply) return { ok: res.ok, reply: body.reply, actions: res.ok ? parseActions(body.actions) : [] };
    return { ok: false, actions: [], reply: `My hub answered with an error, code ${res.status}.` };
  } catch {
    return { ok: false, actions: [], reply: "I couldn't reach my hub. Check your connection and try again." };
  } finally {
    clearTimeout(timer);
  }
}
