import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DEFAULT_SETTINGS,
  EMPTY_STATE,
  normalizeHubUrl,
  type ChatTurn,
  type Place,
  type Settings,
  type SignalPayload,
  type TrackerState,
} from './core';

const KEYS = {
  places: 'lr.places',
  settings: 'lr.settings',
  state: 'lr.state',
  outbox: 'lr.outbox',
  log: 'lr.log',
  monitoring: 'lr.monitoring',
  chat: 'lr.chat',
  briefingPlayed: 'lr.briefingPlayed',
} as const;

export interface LogEntry {
  at: string;
  text: string;
}

async function read<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

async function write(key: string, value: unknown): Promise<void> {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

export const loadPlaces = () => read<Place[]>(KEYS.places, []);
export const savePlaces = (p: Place[]) => write(KEYS.places, p);

export async function loadSettings(): Promise<Settings> {
  const stored = await read<Partial<Settings> & { webhookUrl?: string }>(KEYS.settings, {});
  const { webhookUrl, ...rest } = stored;
  const settings: Settings = { ...DEFAULT_SETTINGS, ...rest };
  // Before the hub existed, signals went to a "webhook URL"; carry it over.
  if (!settings.hubUrl && webhookUrl) settings.hubUrl = normalizeHubUrl(webhookUrl);
  return settings;
}
export const saveSettings = (s: Settings) => write(KEYS.settings, s);

export async function loadState(): Promise<TrackerState> {
  const s = await read<Partial<TrackerState>>(KEYS.state, {});
  return { presence: s.presence ?? EMPTY_STATE.presence, lastFired: s.lastFired ?? EMPTY_STATE.lastFired };
}
export const saveState = (s: TrackerState) => write(KEYS.state, s);

export const loadOutbox = () => read<SignalPayload[]>(KEYS.outbox, []);
export const saveOutbox = (o: SignalPayload[]) => write(KEYS.outbox, o);

export const loadMonitoring = () => read<boolean>(KEYS.monitoring, false);
export const saveMonitoring = (on: boolean) => write(KEYS.monitoring, on);

const LOG_MAX = 100;
export const loadLog = () => read<LogEntry[]>(KEYS.log, []);
export async function appendLog(text: string): Promise<void> {
  const log = await loadLog();
  log.unshift({ at: new Date().toISOString(), text });
  await write(KEYS.log, log.slice(0, LOG_MAX));
}
export const clearLog = () => write(KEYS.log, []);

const CHAT_KEEP = 40;
export const loadChat = () => read<ChatTurn[]>(KEYS.chat, []);
export const saveChat = (turns: ChatTurn[]) => write(KEYS.chat, turns.slice(-CHAT_KEEP));

/** Local date (YYYY-MM-DD) the briefing was last played. */
export const loadBriefingPlayed = () => read<string>(KEYS.briefingPlayed, '');
export const saveBriefingPlayed = (date: string) => write(KEYS.briefingPlayed, date);
