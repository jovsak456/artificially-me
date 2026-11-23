import * as Speech from 'expo-speech';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PITCH_RANGE, RATE_RANGE, clampVoice, hubEndpoint, pickBeatrixVoice, rankVoices, speakUrl, type Settings, type VoiceOption } from './core';

/** Longest we keep a background task alive waiting for Beatrix to finish talking. */
const MAX_SPEAK_MS = 20_000;

function options(settings: Settings, withVoice: boolean): Speech.SpeechOptions {
  return {
    language: 'en-GB',
    pitch: clampVoice(settings.voicePitch, PITCH_RANGE),
    rate: clampVoice(settings.voiceRate, RATE_RANGE),
    // Let iOS manage its own audio session: it ducks music and works when the app is in the background.
    useApplicationAudioSession: false,
    ...(withVoice && settings.voiceId ? { voice: settings.voiceId } : {}),
  };
}

/**
 * Say `text` and resolve when Beatrix has finished (or after a timeout), so a
 * background task isn't suspended mid-sentence. If the chosen voice is no
 * longer on the phone, fall back to the default voice.
 */
export async function say(text: string, settings: Settings): Promise<void> {
  if (await playCloudVoice(text, settings)) return;
  return sayOnDevice(text, settings);
}

/** How long to wait for the hub's audio to start before using the iPhone voice instead:
 *  longer text (a briefing) takes the voice service longer to produce. */
const cloudStartMs = (text: string) => Math.min(20_000, 8_000 + Math.ceil(text.length / 200) * 1_000);
/** Longest a single cloud utterance may play (a briefing is under a minute). */
const CLOUD_MAX_MS = 150_000;

let current: AudioPlayer | null = null;
let stopCurrent: (() => void) | null = null;

/**
 * Play `text` in the chosen cloud voice via the hub. Resolves true once it has played
 * (or was stopped), false if it couldn't start, so the caller can fall back.
 */
async function playCloudVoice(text: string, settings: Settings): Promise<boolean> {
  const uri = speakUrl(settings, text);
  if (!uri) return false;
  try {
    // Play through the silent switch and in the background (arrival reminders), ducking music.
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'duckOthers',
      allowsRecording: false,
    });
  } catch {
    // Keep going with whatever audio mode is active.
  }
  const headers: Record<string, string> = {};
  if (settings.authToken.trim()) headers.Authorization = `Bearer ${settings.authToken.trim()}`;
  // Ask the hub first (cheap): when the free daily voice allowance is used up, go straight
  // to the iPhone voice instead of waiting on audio that will never come.
  if (!(await cloudVoiceAvailable(settings, headers))) return false;

  return new Promise((resolve) => {
    let player: AudioPlayer;
    try {
      player = createAudioPlayer({ uri, headers });
    } catch {
      resolve(false);
      return;
    }
    current = player;
    let started = false;
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(startTimer);
      clearTimeout(maxTimer);
      sub.remove();
      try {
        player.remove();
      } catch {}
      if (current === player) {
        current = null;
        stopCurrent = null;
      }
      resolve(ok);
    };
    stopCurrent = () => finish(true);
    const sub = player.addListener('playbackStatusUpdate', (status) => {
      // Only count it as started once sound is actually coming out ("playing" can be true
      // while the audio is still loading, or never arrives).
      if (status.isLoaded && status.currentTime > 0) started = true;
      if (status.didJustFinish) finish(true);
    });
    const startTimer = setTimeout(() => {
      if (!started) finish(false);
    }, cloudStartMs(text));
    const maxTimer = setTimeout(() => finish(true), CLOUD_MAX_MS);
    player.play();
  });
}

const CHECK_TIMEOUT_MS = 3000;

async function cloudVoiceAvailable(settings: Settings, headers: Record<string, string>): Promise<boolean> {
  const base = hubEndpoint(settings, '/speak');
  if (!base) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}?check=1`, { headers, signal: controller.signal });
    return res.status === 204;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The iPhone's own voice (offline fallback, and when no cloud voice is chosen). */
export function sayOnDevice(text: string, settings: Settings): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    };
    const timer = setTimeout(finish, MAX_SPEAK_MS);
    const callbacks = { onDone: finish, onStopped: finish };
    try {
      Speech.speak(text, {
        ...options(settings, true),
        ...callbacks,
        onError: () => {
          // Most likely the saved voice was deleted; try once more with the default voice.
          try {
            Speech.speak(text, { ...options(settings, false), ...callbacks, onError: finish });
          } catch {
            finish();
          }
        },
      });
    } catch {
      try {
        Speech.speak(text, { ...options(settings, false), ...callbacks, onError: finish });
      } catch {
        finish();
      }
    }
  });
}

export async function stopSpeaking(): Promise<void> {
  try {
    current?.pause();
  } catch {}
  stopCurrent?.();
  await Speech.stop();
}

export async function listVoices(): Promise<VoiceOption[]> {
  try {
    return rankVoices(await Speech.getAvailableVoicesAsync());
  } catch {
    return [];
  }
}

const BEATRIX_VOICE_KEY = 'lr.beatrixVoice';

/**
 * Once: move to Beatrix's iPhone voice (Serena Premium, or the best British female voice
 * downloaded). Until a British voice is downloaded it keeps checking on each start.
 * Returns the new settings, or null when nothing changed.
 */
export async function ensureBeatrixVoice(settings: Settings): Promise<Settings | null> {
  try {
    const done = await AsyncStorage.getItem(BEATRIX_VOICE_KEY);
    if (done === 'serena') return null;
    const voiceId = pickBeatrixVoice(await listVoices());
    const isSerena = /Serena/.test(voiceId) && /premium/i.test(voiceId);
    if (done === 'set' && !isSerena) return null; // already moved; nothing better yet
    if (!voiceId && done === 'set') return null;
    await AsyncStorage.setItem(BEATRIX_VOICE_KEY, isSerena ? 'serena' : 'set');
    return { ...settings, cloudVoice: '', voiceId, voicePitch: 1.0, voiceRate: 0.95 };
  } catch {
    return null;
  }
}
