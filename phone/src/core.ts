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
  /** Offer to text someone when arriving or leaving ('' = off). */
  textWhen: TextWhen;
  /** Phone number to text. */
  textTo: string;
  /** Who that is, for display ("Sam"). */
  textToName: string;
  /** The message to send. */
  textMessage: string;
}

export type TextWhen = '' | 'arrive' | 'leave';

/** A text to offer the user (they tap the notification, then Send in Messages). */
export interface TextPrompt {
  to: string;
  name: string;
  message: string;
}

export interface Settings {
  /** Beatrix hub address, e.g. https://smith-hub.example.workers.dev. Empty = no hub. */
  hubUrl: string;
  /** Sent as `Authorization: Bearer <token>` so the hub can reject strangers. */
  authToken: string;
  /** Free-form name so the hub knows who the signal is from. */
  deviceName: string;
  /** Beatrix reads arrival reminders aloud. */
  speakReminders: boolean;
  /** Cloud voice played via the hub (see CLOUD_VOICES); '' = the iPhone's own voice. */
  cloudVoice: string;
  /** iOS voice identifier; empty = the system's default English voice. */
  voiceId: string;
  /** 1.0 = normal. */
  voicePitch: number;
  /** 1.0 = normal speed. */
  voiceRate: number;
  /** Morning briefing: a daily notification and a spoken summary. */
  briefingEnabled: boolean;
  /** "HH:MM", 24-hour, local time. */
  briefingTime: string;
  /** Read the briefing aloud the first time the app is opened after briefingTime. */
  briefingAutoPlay: boolean;
  /** Share the iPhone calendar (next 7 days) with Beatrix, and let it add events. */
  calendarEnabled: boolean;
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
  /** What Beatrix says out loud. */
  spoken: string;
}

export interface Plan {
  reminder: Reminder | null;
  signal: SignalPayload | null;
  /** Offer to send a text (shown as a notification). */
  text: TextPrompt | null;
  /** Patch to apply to the place (e.g. clearing a one-time task). */
  placePatch: Partial<Place> | null;
  /** New tracker state to persist. Always returned. */
  state: TrackerState;
  /** What happened, for the Activity list ('' = nothing worth showing). */
  log: string;
}

/** GPS geofences jitter at the boundary; don't repeat the same action within this window. */
export const COOLDOWN_MS = 3 * 60 * 1000;
/** iOS can monitor at most 20 regions per app. */
export const MAX_REGIONS = 20;
export const MIN_RADIUS = 100;
export const MAX_RADIUS = 5000;

export const DEFAULT_SETTINGS: Settings = {
  hubUrl: '',
  authToken: '',
  deviceName: 'My phone',
  speakReminders: true,
  cloudVoice: '',
  voiceId: '',
  // Slightly lower and slower than default: calm and unhurried.
  voicePitch: 1.0,
  voiceRate: 0.95,
  briefingEnabled: true,
  briefingTime: '07:30',
  briefingAutoPlay: true,
  calendarEnabled: true,
};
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
    textWhen: partial.textWhen ?? '',
    textTo: partial.textTo ?? '',
    textToName: partial.textToName ?? '',
    textMessage: partial.textMessage ?? '',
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
  return p.enabled && (remind || p.signalOnLeave || p.signalOnArrive || hasText(p));
}

/** Is a text set up for this place (and complete)? */
export function hasText(p: Pick<Place, 'textWhen' | 'textTo' | 'textMessage'>): boolean {
  return Boolean(p.textWhen && p.textTo?.trim() && p.textMessage?.trim());
}

/**
 * Geofence regions to register with the OS, capped at the platform limit.
 * `alsoArrive`: places to watch for arrival anyway (they have requests from texts).
 */
export function regionsFor(places: Place[], alsoArrive: Set<string> = new Set()) {
  return places
    .filter((p) => isMonitored(p) || (p.enabled && alsoArrive.has(p.id)))
    .slice(0, MAX_REGIONS)
    .map((p) => ({
      identifier: p.id,
      latitude: p.latitude,
      longitude: p.longitude,
      radius: p.radius,
      notifyOnEnter:
        (p.remindOnArrive && p.task.trim().length > 0) || p.signalOnArrive || (hasText(p) && p.textWhen === 'arrive') || alsoArrive.has(p.id),
      notifyOnExit: p.signalOnLeave || (hasText(p) && p.textWhen === 'leave'),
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

export function validateHubUrl(url: string): string | null {
  const u = url.trim();
  if (u === '') return null;
  if (!/^https?:\/\/[^\s/]+/i.test(u)) return 'The hub address must start with https:// (or http:// on your home network)';
  return null;
}

/** Normalise what the user typed: trim, drop trailing slashes and an old "/signal" suffix. */
export function normalizeHubUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/signal$/, '');
}

/** Full URL of a hub endpoint, or '' when no hub is set. */
export function hubEndpoint(settings: Pick<Settings, 'hubUrl'>, path: '/signal' | '/ask' | '/briefing' | '/speak' | '/sync' | '/followups/done'): string {
  const base = normalizeHubUrl(settings.hubUrl);
  return base ? base + path : '';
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
  const none = (_why: string, s: TrackerState = state): Plan => ({
    reminder: null,
    signal: null,
    text: null,
    placePatch: null,
    state: s,
    log: '',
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
  const signalsOn = settings.hubUrl.trim() !== '';

  if (kind === 'enter') {
    if (place.remindOnArrive && task) {
      if (coolingDown('remind')) {
        // Reminded a moment ago (GPS wobble at the edge): stay quiet.
      }
      else {
        reminder = { title: `You're at ${place.name}`, body: task, spoken: spokenReminder(place.name, task, new Date(now)) };
        mark('remind');
        notes.push(`reminded you: ${task}`);
        if (place.remindOnce) placePatch = { task: '' };
      }
    }
    if (place.signalOnArrive && signalsOn) {
      if (coolingDown('arrived')) {
        // Already told the hub a moment ago.
      }
      else {
        signal = buildSignal('arrived', place, settings, now);
        mark('arrived');
        notes.push('told your hub');
      }
    }
  } else {
    if (place.signalOnLeave && signalsOn) {
      if (coolingDown('leaving')) {
        // Already told the hub a moment ago.
      }
      else {
        signal = buildSignal('leaving', place, settings, now);
        mark('leaving');
        notes.push('told your hub');
      }
    }
  }

  let text: TextPrompt | null = null;
  if (hasText(place) && place.textWhen === (kind === 'enter' ? 'arrive' : 'leave')) {
    if (coolingDown('text')) {
      // Offered a moment ago.
    }
    else {
      text = { to: place.textTo.trim(), name: place.textToName.trim() || place.textTo.trim(), message: place.textMessage.trim() };
      mark('text');
      notes.push(`offered to text ${text.name}`);
    }
  }

  const verb = kind === 'enter' ? 'Arrived at' : 'Left';
  return {
    reminder,
    signal,
    text,
    placePatch,
    state: next,
    // Activity only shows what Beatrix actually did for you; quiet arrivals and repeats aren't logged.
    log: notes.length ? `${verb} ${place.name}: ${notes.join(', ')}` : '',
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

// ---------------------------------------------------------------------------
// Beatrix's voice

export function greeting(d: Date): string {
  const h = d.getHours();
  if (h >= 5 && h < 12) return 'Good morning.';
  if (h >= 12 && h < 17) return 'Good afternoon.';
  if (h >= 17 && h < 23) return 'Good evening.';
  return 'Hello.';
}

function sentence(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t) return '';
  const capped = t[0].toUpperCase() + t.slice(1);
  return /[.!?]$/.test(capped) ? capped : capped + '.';
}

/** e.g. "Good evening. You've arrived at Home. A reminder: take out the bins." */
export function spokenReminder(placeName: string, task: string, when: Date): string {
  const t = sentence(task);
  const lower = t ? t[0].toLowerCase() + t.slice(1) : '';
  return `${greeting(when)} You've arrived at ${placeName.trim()}. ${lower ? `A reminder: ${lower}` : ''}`.trim();
}

export const PITCH_RANGE = { min: 0.5, max: 2.0 } as const;
export const RATE_RANGE = { min: 0.5, max: 1.5 } as const;

export function clampVoice(value: number, range: { min: number; max: number }): number {
  if (!Number.isFinite(value)) return 1;
  return Math.round(Math.min(range.max, Math.max(range.min, value)) * 100) / 100;
}

/** Beatrix speaks British English: British voices first, then American. */
const langScore = (lang: string) => (lang === 'en-GB' ? 2 : lang === 'en-US' ? 1 : 0);

/** Apple's British female voices, smoothest first. */
const BRITISH_FEMALE = ['Serena', 'Kate', 'Stephanie', 'Martha'];

/**
 * Beatrix's iPhone voice: Serena (Premium) if downloaded, else the best British female voice,
 * else the best British voice. Returns '' to use the phone's default.
 */
export function pickBeatrixVoice(voices: VoiceOption[]): string {
  const gb = voices.filter((v) => v.language === 'en-GB');
  const tierScore: Record<VoiceTier, number> = { Premium: 0, Enhanced: 1, Standard: 2 };
  const female = gb
    .filter((v) => BRITISH_FEMALE.includes(v.name.replace(/\s*\(.*\)$/, '')))
    .sort((a, b) => tierScore[a.tier] - tierScore[b.tier] || BRITISH_FEMALE.indexOf(a.name) - BRITISH_FEMALE.indexOf(b.name));
  return female[0]?.identifier ?? gb[0]?.identifier ?? '';
}

export type VoiceTier = 'Premium' | 'Enhanced' | 'Standard';

export interface VoiceOption {
  identifier: string;
  name: string;
  language: string;
  tier: VoiceTier;
}

/** iOS reports Premium voices as "Default" quality, so read the tier from the identifier too. */
export function voiceTier(v: { identifier: string; quality?: string }): VoiceTier {
  const id = v.identifier.toLowerCase();
  if (id.includes('.premium.')) return 'Premium';
  if (id.includes('.enhanced.') || v.quality === 'Enhanced') return 'Enhanced';
  return 'Standard';
}

/** Novelty and legacy voices (Bells, Zarvox, Eloquence…) are not fit for Beatrix. */
function isNovelty(identifier: string): boolean {
  const id = identifier.toLowerCase();
  return id.includes('speech.synthesis.voice') || id.includes('eloquence');
}

/**
 * English voices worth offering, best first: US English, then higher quality, then name.
 */
export function rankVoices(
  voices: { identifier: string; name: string; language: string; quality?: string }[],
): VoiceOption[] {
  const tierScore: Record<VoiceTier, number> = { Premium: 0, Enhanced: 1, Standard: 2 };
  return voices
    .filter((v) => v.language.toLowerCase().startsWith('en') && !isNovelty(v.identifier))
    .map((v) => ({ identifier: v.identifier, name: v.name, language: v.language, tier: voiceTier(v) }))
    .sort((a, b) => {
      const us = langScore(b.language) - langScore(a.language);
      if (us) return us;
      const t = tierScore[a.tier] - tierScore[b.tier];
      if (t) return t;
      return a.name.localeCompare(b.name) || a.identifier.localeCompare(b.identifier);
    });
}

export const VOICE_PREVIEW =
  "Good evening. I'm Beatrix. You've arrived at Home. A reminder: the package is by the front door.";

// ---------------------------------------------------------------------------
// Talking with Beatrix

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  /** Epoch ms. */
  at: number;
}

/** After this long without talking, Beatrix starts a fresh conversation. */
export const CONVERSATION_IDLE_MS = 10 * 60 * 1000;
export const CONVERSATION_MAX_TURNS = 20;

/** The part of the conversation to send with the next question. */
export function activeHistory(turns: ChatTurn[], now: number): ChatTurn[] {
  if (turns.length === 0) return [];
  if (now - turns[turns.length - 1].at > CONVERSATION_IDLE_MS) return [];
  return turns.slice(-CONVERSATION_MAX_TURNS);
}

// ---------------------------------------------------------------------------
// Reminder changes Beatrix asks for (applied on the phone, which owns the places)

export type BeatrixAction =
  | { type: 'set_task'; placeId: string; task: string; remindOnce: boolean }
  | { type: 'clear_task'; placeId: string }
  /** `query` (an address or place name) is looked up on the phone; without it the place is saved where the user is. */
  | { type: 'add_place'; name: string; task: string; remindOnce: boolean; query?: string; latitude?: number; longitude?: number }
  | { type: 'set_active'; placeId: string; active: boolean }
  | { type: 'add_event'; title: string; start: string; durationMinutes: number; allDay: boolean; location: string }
  /** `recipient` is what Beatrix heard (a name or number); the phone resolves it to `number`/`name` from Contacts. */
  | { type: 'set_text'; placeId: string; when: 'arrive' | 'leave' | 'off'; recipient: string; message: string; number?: string; name?: string };

/** Keep only well-formed actions from the hub's reply. */
export function parseActions(raw: unknown): BeatrixAction[] {
  if (!Array.isArray(raw)) return [];
  const out: BeatrixAction[] = [];
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  for (const a of raw.slice(0, 10)) {
    if (!a || typeof a !== 'object') continue;
    const x = a as Record<string, unknown>;
    if (x.type === 'set_task' && str(x.placeId) && str(x.task)) {
      out.push({ type: 'set_task', placeId: str(x.placeId), task: str(x.task).slice(0, 500), remindOnce: x.remindOnce === true });
    } else if (x.type === 'clear_task' && str(x.placeId)) {
      out.push({ type: 'clear_task', placeId: str(x.placeId) });
    } else if (x.type === 'add_place' && str(x.name)) {
      out.push({
        type: 'add_place',
        name: str(x.name).slice(0, 100),
        task: str(x.task).slice(0, 500),
        remindOnce: x.remindOnce === true,
        ...(str(x.query) ? { query: str(x.query).slice(0, 200) } : {}),
      });
    } else if (x.type === 'set_active' && str(x.placeId) && typeof x.active === 'boolean') {
      out.push({ type: 'set_active', placeId: str(x.placeId), active: x.active });
    } else if (x.type === 'set_text' && str(x.placeId) && (x.when === 'arrive' || x.when === 'leave' || x.when === 'off')) {
      if (x.when !== 'off' && (!str(x.recipient) || !str(x.message))) continue;
      out.push({ type: 'set_text', placeId: str(x.placeId), when: x.when, recipient: str(x.recipient).slice(0, 100), message: str(x.message).slice(0, 500) });
    } else if (x.type === 'add_event' && str(x.title) && eventTimes({ start: str(x.start), durationMinutes: Number(x.durationMinutes), allDay: x.allDay === true })) {
      out.push({
        type: 'add_event',
        title: str(x.title).slice(0, 200),
        start: str(x.start),
        durationMinutes: Number(x.durationMinutes) || 0,
        allDay: x.allDay === true,
        location: str(x.location).slice(0, 200),
      });
    }
  }
  return out;
}

/**
 * Apply Beatrix's actions to the places. `here` is the current position, needed
 * only for add_place. Returns the new list and notes about anything skipped.
 */
export function applyActions(
  places: Place[],
  actions: BeatrixAction[],
  here: { latitude: number; longitude: number } | null,
): { places: Place[]; notes: string[] } {
  let next = places.map((p) => ({ ...p }));
  const notes: string[] = [];
  const update = (id: string, patch: Partial<Place>) => {
    if (!next.some((p) => p.id === id)) {
      notes.push("One of the places I tried to change isn't saved any more.");
      return;
    }
    next = next.map((p) => (p.id === id ? { ...p, ...patch } : p));
  };
  for (const a of actions) {
    switch (a.type) {
      case 'set_task':
        update(a.placeId, { task: a.task, remindOnce: a.remindOnce, remindOnArrive: true });
        break;
      case 'clear_task':
        update(a.placeId, { task: '' });
        break;
      case 'set_active':
        update(a.placeId, { enabled: a.active });
        break;
      case 'add_event':
        // Calendar changes are applied by the calendar module, not to places.
        break;
      case 'set_text':
        if (a.when === 'off') {
          update(a.placeId, { textWhen: '' });
        } else if (!a.number) {
          notes.push(`I couldn't find a phone number for ${a.recipient} in your contacts, so the text wasn't set up.`);
        } else {
          update(a.placeId, { textWhen: a.when, textTo: a.number, textToName: a.name || a.recipient, textMessage: a.message });
        }
        break;
      case 'add_place': {
        const at =
          typeof a.latitude === 'number' && typeof a.longitude === 'number'
            ? { latitude: a.latitude, longitude: a.longitude }
            : a.query
              ? null
              : here;
        if (!at) {
          notes.push(a.query ? `I couldn't find "${a.query}" on the map, so ${a.name} wasn't saved.` : `I couldn't get your location, so ${a.name} wasn't saved.`);
          break;
        }
        next.push(
          newPlace({
            name: a.name,
            latitude: at.latitude,
            longitude: at.longitude,
            task: a.task,
            remindOnArrive: true,
            remindOnce: a.remindOnce,
          }),
        );
        break;
      }
    }
  }
  return { places: next, notes };
}

/** What the hub needs to know about the places to talk about them. */
export function placesForBeatrix(places: Place[]) {
  return places.map((p) => ({
    id: p.id,
    name: p.name,
    task: p.task,
    remindOnce: p.remindOnce,
    enabled: p.enabled,
    ...(hasText(p) ? { text: { when: p.textWhen, to: p.textToName || p.textTo, message: p.textMessage } } : {}),
  }));
}

/** Messages link with the text filled in: the user just taps Send. */
export function smsUrl(to: string, message: string): string {
  const number = to.replace(/[^\d+]/g, '');
  return `sms:${number}&body=${encodeURIComponent(message)}`;
}

/** Does this look like a phone number rather than a name? */
export function looksLikeNumber(s: string): boolean {
  return /^\+?[\d\s().-]{7,}$/.test(s.trim());
}

// ---------------------------------------------------------------------------
// Morning briefing

/** "7:30", "07:30" or "19:05" → { hour, minute }; null if not a valid time. */
export function parseClock(text: string): { hour: number; minute: number } | null {
  const m = text.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

export function formatClock(c: { hour: number; minute: number }): string {
  return `${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`;
}

/** Local calendar date as YYYY-MM-DD. */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Should Beatrix read the briefing aloud now? Once per day, from the briefing time until noon.
 */
export function shouldAutoPlayBriefing(now: Date, settings: Settings, lastPlayed: string): boolean {
  if (!settings.briefingEnabled || !settings.briefingAutoPlay) return false;
  if (lastPlayed === localDate(now)) return false;
  const t = parseClock(settings.briefingTime);
  if (!t) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  return minutes >= t.hour * 60 + t.minute && now.getHours() < 12;
}

// ---------------------------------------------------------------------------
// Cloud voices (Deepgram Aura 2 via the hub). Any Aura 2 speaker works on the hub;
// these are the calm, warm, American-sounding ones offered in Settings.
export const CLOUD_VOICES: { id: string; label: string }[] = [
  { id: 'neptune', label: 'Neptune: professional, patient' },
  { id: 'odysseus', label: 'Odysseus: calm, smooth' },
  { id: 'mars', label: 'Mars: smooth, deeper' },
  { id: 'pluto', label: 'Pluto: calm, empathetic' },
  { id: 'orion', label: 'Orion: approachable, polite' },
  { id: 'arcas', label: 'Arcas: natural, clear' },
  { id: 'zeus', label: 'Zeus: deep, trustworthy' },
  { id: 'orpheus', label: 'Orpheus: clear, confident' },
];

/** URL that streams `text` in the chosen cloud voice, or '' when cloud voice is off. */
export function speakUrl(settings: Pick<Settings, 'hubUrl' | 'cloudVoice'>, text: string): string {
  const base = hubEndpoint(settings, '/speak');
  if (!base || !settings.cloudVoice || !text.trim()) return '';
  return `${base}?voice=${encodeURIComponent(settings.cloudVoice)}&text=${encodeURIComponent(text.trim().slice(0, 2000))}`;
}

// ---------------------------------------------------------------------------
// Calendar

/**
 * Start and end of an event Beatrix wants to add. `start` is local time: "YYYY-MM-DDTHH:MM",
 * or "YYYY-MM-DD" for all-day events. Returns null if it doesn't parse.
 */
export function eventTimes(a: { start: string; durationMinutes: number; allDay: boolean }): { startDate: Date; endDate: Date } | null {
  const m = a.start.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  if (a.allDay) {
    const startDate = new Date(y, mo, d);
    return { startDate, endDate: new Date(y, mo, d + 1) };
  }
  if (m[4] === undefined) return null;
  const startDate = new Date(y, mo, d, Number(m[4]), Number(m[5]));
  const minutes = Number.isFinite(a.durationMinutes) && a.durationMinutes > 0 ? a.durationMinutes : 60;
  if (Number.isNaN(startDate.getTime())) return null;
  return { startDate, endDate: new Date(startDate.getTime() + minutes * 60_000) };
}

export interface CalendarEventForBeatrix {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
}

/** Shape an iPhone event for the hub. All-day events use bare local dates, so time zones can't shift them. */
export function eventForBeatrix(e: { title?: string; startDate: string | Date; endDate: string | Date; allDay?: boolean; location?: string | null }): CalendarEventForBeatrix {
  const start = new Date(e.startDate);
  const end = new Date(e.endDate);
  return {
    title: (e.title || 'Untitled event').slice(0, 200),
    start: e.allDay ? localDate(start) : start.toISOString(),
    end: e.allDay ? localDate(end) : end.toISOString(),
    allDay: e.allDay === true,
    location: (e.location ?? '').slice(0, 200),
  };
}

// ---------------------------------------------------------------------------
// Finding places by address or name

/**
 * Queries to try, most specific first. Place names like "Target on Main Street" are
 * ambiguous worldwide, so first try them in the user's own city.
 */
export function searchQueries(query: string, city: string | null, region: string | null): string[] {
  const q = query.trim();
  if (!q) return [];
  const out: string[] = [];
  const local = [city, region].filter((x): x is string => Boolean(x && x.trim()));
  if (local.length && !local.some((l) => q.toLowerCase().includes(l.toLowerCase()))) out.push(`${q}, ${local.join(', ')}`);
  out.push(q);
  return out;
}

/** The candidate closest to `here` (or the first one if we don't know where the user is). */
export function pickNearest<T extends { latitude: number; longitude: number }>(
  candidates: T[],
  here: { latitude: number; longitude: number } | null,
): T | null {
  if (!candidates.length) return null;
  if (!here) return candidates[0];
  return candidates.reduce((best, c) => (distanceMeters(c, here) < distanceMeters(best, here) ? c : best));
}

// ---------------------------------------------------------------------------
// Requests from texts ("follow-ups"), kept by the hub

export interface Followup {
  id: string;
  /** task (something to do), plan (an arrangement at a time/place) or info (a detail to remember). */
  kind: 'task' | 'plan' | 'info';
  text: string;
  /** Who asked, e.g. "Sam". */
  from: string;
  /** Local "YYYY-MM-DDTHH:MM", or ''. */
  due: string;
  /** Place where it gets done, or ''. */
  placeId: string;
  /** Location in words, e.g. "Mom's house", or ''. */
  where: string;
  /** Minutes before `due` to remind (plans). */
  remindBefore: number;
  /** Where it came from: texts or email. */
  source: 'text' | 'email' | 'note';
}

/** Keep only well-formed follow-ups from the hub. */
export function parseFollowups(raw: unknown): Followup[] {
  if (!Array.isArray(raw)) return [];
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return raw
    .filter((f) => f && typeof f === 'object' && str((f as Followup).id) && str((f as Followup).text))
    .slice(0, 100)
    .map((f: Followup) => ({
      id: f.id,
      kind: f.kind === 'plan' || f.kind === 'info' ? f.kind : 'task',
      text: f.text.slice(0, 200),
      from: str(f.from).slice(0, 60),
      due: str(f.due),
      placeId: str(f.placeId),
      where: str(f.where).slice(0, 200),
      remindBefore: Number.isFinite(f.remindBefore) && f.remindBefore > 0 ? Math.min(f.remindBefore, 10080) : 0,
      source: f.source === 'email' || f.source === 'note' ? f.source : 'text',
    }));
}

/** When a follow-up is due, as a local Date; null if it has no time. */
export function followupDue(f: Pick<Followup, 'due'>): Date | null {
  return f.due ? eventTimes({ start: f.due, durationMinutes: 0, allDay: false })?.startDate ?? null : null;
}

/** When to remind about it: its time, minus the lead time for plans. */
export function followupRemindAt(f: Pick<Followup, 'due' | 'remindBefore'>): Date | null {
  const due = followupDue(f);
  return due ? new Date(due.getTime() - (f.remindBefore || 0) * 60_000) : null;
}

/** A calendar event for a plan, so it sits with everything else. */
export function followupEvent(f: Followup): Extract<BeatrixAction, { type: 'add_event' }> | null {
  if (!f.due) return null;
  return { type: 'add_event', title: f.text, start: f.due, durationMinutes: 60, allDay: false, location: f.where };
}

/** Places that should be watched for arrival because a request is tied to them. */
export function followupPlaceIds(followups: Followup[]): Set<string> {
  return new Set(followups.map((f) => f.placeId).filter(Boolean));
}

/** Notification text for a request, e.g. "Sam asked: Pick up milk". */
export function followupTitle(f: Pick<Followup, 'from'> & Partial<Pick<Followup, 'kind' | 'source'>>): string {
  if (f.source === 'note' && !f.from) return 'Your note';
  if (f.kind === 'plan') return f.from ? `Plan with ${f.from}` : 'Plan';
  if (f.kind === 'info') return f.from ? `From ${f.from}` : 'Worth knowing';
  return f.from ? `${f.from} asked` : 'From your texts';
}
