import * as Speech from 'expo-speech';
import { PITCH_RANGE, RATE_RANGE, clampVoice, rankVoices, type Settings, type VoiceOption } from './core';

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
export function say(text: string, settings: Settings): Promise<void> {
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

export const stopSpeaking = () => Speech.stop();

export async function listVoices(): Promise<VoiceOption[]> {
  try {
    return rankVoices(await Speech.getAvailableVoicesAsync());
  } catch {
    return [];
  }
}
