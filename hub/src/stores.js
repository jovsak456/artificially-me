// Where the hub keeps its data. In memory for local runs, Cloudflare KV in the cloud.
// - signals:   recent location signals from the phone
// - memories:  Beatrix's memory of the user (see memory.js)
// - exchanges: recent questions and answers, waiting to be summarised into the journal
import { MAX_CORE, MAX_MEMORIES, MAX_TEXT, search } from './memory.js';

const KEEP_SIGNALS = 200;
const KEEP_EXCHANGES = 300;

/** Shared logic over a simple get/put of JSON lists. */
function listStore(getList, putList) {
  async function migrateOldNotes() {
    // Before long-term memory, notes lived under "notes"; they become the core profile.
    const old = await getList('notes');
    if (!old.length) return null;
    const memories = old.map((n, i) => ({ id: `m${i + 1}`, kind: 'core', text: n.text, at: n.at }));
    await putList('memories', memories);
    await putList('memories-seq', [memories.length]);
    await putList('notes', []);
    return memories;
  }

  async function memories() {
    const list = await getList('memories');
    if (list.length) return list;
    return (await migrateOldNotes()) ?? [];
  }

  return {
    // --- signals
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

    // --- memories
    listMemories: memories,
    async searchMemories(query, limit) {
      return search((await memories()).filter((m) => m.kind !== 'core'), query, limit);
    },
    /** Returns the new memory, or { error } when there's no room. */
    async addMemory(kind, text, at = new Date().toISOString()) {
      const list = await memories();
      if (kind === 'core' && list.filter((m) => m.kind === 'core').length >= MAX_CORE) {
        return { error: `The core profile is full (${MAX_CORE}). Save this as a long-term note instead, or forget a core item first.` };
      }
      if (list.length >= MAX_MEMORIES) {
        // Oldest journal entries make room first; notes and the profile are never dropped silently.
        const oldestJournal = list.findIndex((m) => m.kind === 'journal');
        if (oldestJournal === -1) return { error: 'Memory is full.' };
        list.splice(oldestJournal, 1);
      }
      // Ids only ever count up, so a forgotten memory's id is never reused.
      const [seq = 0] = await getList('memories-seq');
      const highest = list.reduce((m, x) => Math.max(m, Number(x.id.slice(1)) || 0), seq);
      const memory = { id: `m${highest + 1}`, kind, text: text.slice(0, MAX_TEXT[kind]), at };
      list.push(memory);
      await putList('memories', list);
      await putList('memories-seq', [highest + 1]);
      return memory;
    },
    /** Returns the removed memory, or null. */
    async deleteMemory(id) {
      const list = await memories();
      const memory = list.find((m) => m.id === id);
      if (!memory) return null;
      await putList('memories', list.filter((m) => m.id !== id));
      return memory;
    },

    // --- the user's time zone (sent by the phone), so the journal uses local times
    async getTimeZone() {
      const [tz = ''] = await getList('timezone');
      return tz;
    },
    async setTimeZone(tz) {
      const [current = ''] = await getList('timezone');
      if (tz && tz !== current) await putList('timezone', [tz]);
    },

    // --- texts with one contact, and the follow-ups Beatrix keeps from them
    async getConversation() {
      return getList('conversation');
    },
    async saveConversation(list) {
      await putList('conversation', list);
    },
    async getFollowups() {
      return getList('followups');
    },
    async saveFollowups(list) {
      await putList('followups', list);
    },
    async getEmails() {
      return getList('emails');
    },
    async saveEmails(list) {
      await putList('emails', list);
    },
    async getContact() {
      const [name = ''] = await getList('contact');
      return name;
    },
    async setContact(name) {
      const [current = ''] = await getList('contact');
      if (name && name !== current) await putList('contact', [name]);
    },
    // The phone's Expo push token ('' = none).
    async getPushToken() {
      const [t = ''] = await getList('push-token');
      return t;
    },
    async setPushToken(token) {
      const [current = ''] = await getList('push-token');
      if (token !== current) await putList('push-token', token ? [token] : []);
    },
    // Latest places from the phone, so follow-ups can be tied to them.
    async getPlacesSnapshot() {
      return getList('places');
    },
    async savePlacesSnapshot(places) {
      await putList('places', places.map((p) => ({ id: p.id, name: p.name })));
    },

    // --- voice: paused after the free daily allowance runs out
    async getVoicePausedUntil() {
      const [t = ''] = await getList('voice-paused');
      return t;
    },
    async setVoicePausedUntil(iso) {
      await putList('voice-paused', iso ? [iso] : []);
    },

    // --- diagnostics: outcome of recent requests (no content), newest last
    async addDiag(entry) {
      const list = await getList('diag');
      list.push(entry);
      await putList('diag', list.slice(-40));
    },
    async listDiag() {
      return getList('diag');
    },

    // --- morning briefing, one per local day
    async getBriefing(date) {
      return (await getList('briefing')).find((b) => b.date === date) ?? null;
    },
    async saveBriefing(date, text) {
      const keep = (await getList('briefing')).filter((b) => b.date !== date).slice(-6);
      await putList('briefing', [...keep, { date, text }]);
    },

    // --- conversation log for the journal
    async logExchange(question, reply, at = new Date().toISOString()) {
      const list = await getList('exchanges');
      list.push({ at, q: question.slice(0, 1000), a: reply.slice(0, 1000) });
      await putList('exchanges', list.slice(-KEEP_EXCHANGES));
    },
    async listExchanges() {
      return getList('exchanges');
    },
    /** Drop exchanges up to and including `until` (ISO time) once they're in the journal. */
    async clearExchanges(until) {
      const list = await getList('exchanges');
      await putList('exchanges', list.filter((e) => e.at > until));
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
