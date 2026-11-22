// Where the hub keeps recent signals. In memory for local runs, Cloudflare KV in the cloud.
const KEEP = 200;

export function memoryStore() {
  const signals = [];
  return {
    async add(signal) {
      if (signal.id && signals.some((s) => s.id === signal.id)) return false;
      signals.unshift(signal);
      signals.length = Math.min(signals.length, KEEP);
      return true;
    },
    async list() {
      return [...signals];
    },
  };
}

/** Cloudflare KV: one JSON list under one key. Signals are rare, so read-modify-write is fine. */
export function kvStore(kv) {
  const KEY = 'signals';
  return {
    async add(signal) {
      const signals = (await kv.get(KEY, 'json')) ?? [];
      if (signal.id && signals.some((s) => s.id === signal.id)) return false;
      signals.unshift(signal);
      await kv.put(KEY, JSON.stringify(signals.slice(0, KEEP)));
      return true;
    },
    async list() {
      return (await kv.get(KEY, 'json')) ?? [];
    },
  };
}
