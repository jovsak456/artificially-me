// Beatrix's cloud voices: Deepgram Aura 2 on Cloudflare Workers AI.
export const TTS_MODEL = '@cf/deepgram/aura-2-en';
export const DEFAULT_VOICE = 'neptune';
// Every speaker the model accepts (from the model's own validation).
export const VOICES = [
  'amalthea', 'andromeda', 'apollo', 'arcas', 'aries', 'asteria', 'athena', 'atlas', 'aurora', 'callista',
  'cora', 'cordelia', 'delia', 'draco', 'electra', 'harmonia', 'helena', 'hera', 'hermes', 'hyperion',
  'iris', 'janus', 'juno', 'jupiter', 'luna', 'mars', 'minerva', 'neptune', 'odysseus', 'ophelia',
  'orion', 'orpheus', 'pandora', 'phoebe', 'pluto', 'saturn', 'thalia', 'theia', 'vesta', 'zeus',
];
export const MAX_SPEAK_TEXT = 2000;
