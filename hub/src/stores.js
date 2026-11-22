// Where the hub keeps its data. In memory for local runs, Cloudflare KV in the cloud.
// - signals: recent location signals from the phone
// - notes:   Smith's memory of the user (preferences, facts, things to keep in mind)
const KEEP_SIGNALS = 200;
export const MAX_NOTES = 100;
export const MAX_NOTE_LENGTH = 300;


/** Shared logic over a simple get/put of JSON lists. */
function listStore(getList, putList) {
  return {
    async add(signal) {
      const signals = await getList('signals');
      if (signal.id && signals.some((s) => s.id === signal.id)) return false;
      signals.unshift(signal);
      await putList('signals', signals.slice(0, KEEP_SIGNALS));
      return true;
    },
    async list() {
      return getList('signals');
    },
    async listNotes() {
      return getList('notes');
    },
    /** Returns the new note, or null when memory is full. */
    async addNote(text, at = new Date().toISOString()) {
      const notes = await getList('notes');
      if (notes.length >= MAX_NOTES) return null;
      // Ids only ever count up, so a forgotten note's id is never reused.
      const [seq = 0] = await getList('notes-seq');
      const highest = notes.reduce((m, n) => Math.max(m, Number(n.id.slice(1)) || 0), seq);
      const note = { id: `n${highest + 1}`, text: text.slice(0, MAX_NOTE_LENGTH), at };
      notes.push(note);
      await putList('notes', notes);
      await putList('notes-seq', [highest + 1]);
      return note;
    },
    /** Returns the removed note, or null if there was none with that id. */
    async deleteNote(id) {
      const notes = await getList('notes');
      const note = notes.find((n) => n.id === id);
      if (!note) return null;
      await putList('notes', notes.filter((n) => n.id !== id));
      return note;
    },
  };
}

export function memoryStore() {
  const data = new Map();
  return listStore(
    async (key) => structuredClone(data.get(key) ?? []),
    async (key, list) => void data.set(key, structuredClone(list)),
  );
}

/** Cloudflare KV: one JSON list per key. Writes are rare, so read-modify-write is fine. */
export function kvStore(kv) {
  return listStore(
    async (key) => (await kv.get(key, 'json')) ?? [],
    async (key, list) => kv.put(key, JSON.stringify(list)),
  );
}
