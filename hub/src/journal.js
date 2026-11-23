// Nightly journal: once a day Beatrix looks back at what you talked about and where you went,
// writes a short journal entry, and saves any lasting facts it noticed.
import { MODEL } from './smith.js';
import { describeCore } from './memory.js';

const MAX_NEW_MEMORIES = 5;

export const JOURNAL_PROMPT = `You keep a private journal for Beatrix, a personal voice assistant, about its user.
From the day's conversations and location events, write:
1. entry: a short journal entry (two to five plain sentences) about what the user did, asked, planned or cared about today. Write in the third person ("Asked about…", "Went to the gym in the morning"). Include names, places and times that might be useful to remember later. No speculation, no judgments.
2. new_memories: up to five lasting facts worth remembering beyond today that are not already in the core profile, e.g. preferences, people, plans with dates. Set core true only for essentials (name, close people, diet, health, home/work, routines). Leave the list empty if nothing new and lasting came up.
Never include passwords, card numbers or other secrets.`;

export const JOURNAL_SCHEMA = {
  type: 'object',
  properties: {
    entry: { type: 'string' },
    new_memories: {
      type: 'array',
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, core: { type: 'boolean' } },
        required: ['text', 'core'],
        additionalProperties: false,
      },
    },
  },
  required: ['entry', 'new_memories'],
  additionalProperties: false,
};

/** "Sat 7:42 PM" in the user's time zone when we know it. */
function when(iso, timeZone) {
  try {
    return new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: timeZone || 'UTC' });
  } catch {
    return iso;
  }
}

export function buildJournalRequest({ exchanges, signals, memories, timeZone }) {
  const talk = exchanges.map((e) => `[${when(e.at, timeZone)}] User: ${e.q}\nBeatrix: ${e.a}`).join('\n\n') || '(no conversations)';
  const moves = signals
    .map((s) => `[${when(s.timestamp, timeZone)}] ${s.event === 'leaving' ? 'Left' : 'Arrived at'} ${s.place?.name ?? 'a place'}`)
    .join('\n') || '(no location events)';
  return {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: JOURNAL_SCHEMA } },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: JOURNAL_PROMPT,
    messages: [
      {
        role: 'user',
        content: `${describeCore(memories)}\n\nToday's conversations:\n${talk}\n\nToday's location events:\n${moves}`,
      },
    ],
  };
}

/**
 * Write the journal for everything since the last entry. Safe to run more than once:
 * with nothing new it does nothing. Returns a short summary of what happened.
 */
export async function runJournal(anthropic, store, now = new Date()) {
  const memories = await store.listMemories();
  const lastEntry = memories.filter((m) => m.kind === 'journal').at(-1);
  const since = lastEntry?.at ?? new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const exchanges = (await store.listExchanges()).filter((e) => e.at > since);
  const signals = (await store.list()).filter((s) => s.timestamp > since).reverse();
  if (!exchanges.length && !signals.length) return { skipped: true };

  const response = await anthropic.beta.messages.create(
    buildJournalRequest({ exchanges, signals, memories, timeZone: await store.getTimeZone() }),
  );
  if (response.stop_reason === 'refusal') return { skipped: true, reason: 'refusal' };
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { skipped: true, reason: 'unreadable' };
  }

  const at = now.toISOString();
  const entry = typeof parsed.entry === 'string' ? parsed.entry.trim() : '';
  if (entry) await store.addMemory('journal', entry, at);
  const known = new Set(memories.map((m) => m.text.trim().toLowerCase()));
  let added = 0;
  for (const m of (parsed.new_memories ?? []).slice(0, MAX_NEW_MEMORIES)) {
    const t = typeof m?.text === 'string' ? m.text.trim() : '';
    if (!t || known.has(t.toLowerCase())) continue;
    const saved = await store.addMemory(m.core === true ? 'core' : 'note', t, at);
    if (!saved.error) added++;
  }
  if (exchanges.length) await store.clearExchanges(exchanges.at(-1).at);
  return { entry, added };
}
