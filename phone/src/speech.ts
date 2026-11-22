import * as Speech from 'expo-speech';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { PITCH_RANGE, RATE_RANGE, clampVoice, rankVoices, speakUrl, type Settings, type VoiceOption } from './core';

/** Longest we keep a background task alive waiting for Smith to finish talking. */
const MAX_SPEAK_MS = 20_000;

function options(settings: Settings, withVoice: boolean): Speech.SpeechOptions {
  return {
    language: 'en-US',
    pitch: clampVoice(settings.voicePitch, PITCH_RANGE),
    rate: clampVoice(settings.voiceRate, RATE_RANGE),
    // Let iOS manage its own audio session: it ducks music and works when the app is in the background.
    useApplicationAudioSession: false,
    ...(withVoice && settings.voiceId ? { voice: settings.voiceId } : {}),
  };
}

/**
 * Say `text` and resolve when Smith has finished (or after a timeout), so a
 * background task isn't suspended mid-sentence. If the chosen voice is no
 * longer on the phone, fall back to the default voice.
 */
export async function say(text: string, settings: Settings): Promise<void> {
  if (await playCloudVoice(text, settings)) return;
  return sayOnDevice(text, settings);
}

/** How long to wait for the hub's audio to start before using the iPhone voice instead. */
const CLOUD_START_MS = 10_000;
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
      if (status.playing) started = true;
      if (status.didJustFinish) finish(true);
    });
    const startTimer = setTimeout(() => {
      if (!started) finish(false);
    }, CLOUD_START_MS);
    const maxTimer = setTimeout(() => finish(true), CLOUD_MAX_MS);
    player.play();
  });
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
