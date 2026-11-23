// Beatrix's memory: what it knows about the user, in three kinds.
//   core    – a short profile Beatrix always has in mind (name, people, diet, routines)
//   note    – long-term facts Beatrix looks up with the recall tool when a question needs them
//   journal – short daily summaries of what you talked about and where you went
// Pure helpers only; storage lives in stores.js.

export const KINDS = ['core', 'note', 'journal'];
export const MAX_CORE = 50;
export const MAX_MEMORIES = 5000;
export const MAX_TEXT = { core: 300, note: 300, journal: 1200 };

const STOP = new Set(
  'a an and are as at be but by did do does for from had has have he her his i if in is it its me my of on or our she so that the their them they this to was we were what when where which who why will with you your about'.split(' '),
);

/** Lower-case word stems: "Restaurants" → "restaurant", "liked" → "lik". Good enough for recall. */
export function terms(text) {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => w.replace(/(ies|es|s|ed|ing)$/, (m) => (w.length - m.length >= 3 ? '' : m)));
}

/**
 * Rank memories against a query: words matched, weighted by how rare they are,
 * with a small boost for newer memories. Returns the best `limit` matches.
 */
export function search(memories, query, limit = 8) {
  const q = [...new Set(terms(query))];
  if (!q.length) return [];
  const docs = memories.map((m) => ({ m, t: new Set(terms(m.text)) }));
  const df = Object.fromEntries(q.map((w) => [w, docs.filter((d) => d.t.has(w)).length]));
  const n = docs.length;
  const newest = Math.max(...memories.map((m) => Date.parse(m.at) || 0), 1);
  return docs
    .map(({ m, t }) => {
      let score = 0;
      for (const w of q) if (t.has(w)) score += Math.log(1 + n / df[w]);
      if (score === 0) return null;
      const ageDays = (newest - (Date.parse(m.at) || 0)) / 86_400_000;
      return { m, score: score * (1 + 0.2 / (1 + ageDays / 30)) };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ m }) => m);
}

export const day = (iso) => (iso ? iso.slice(0, 10) : '');

/** The core profile as Beatrix sees it with every question. */
export function describeCore(memories) {
  const core = memories.filter((m) => m.kind === 'core');
  const notes = memories.filter((m) => m.kind === 'note').length;
  const journal = memories.filter((m) => m.kind === 'journal').length;
  const lines = core.length ? core.map((m) => `- [${m.id}] ${m.text}`).join('\n') : '- (empty)';
  return `Core profile (always true unless the user says otherwise):\n${lines}\n\nLong-term memory holds ${notes} note${notes === 1 ? '' : 's'} and ${journal} journal entr${journal === 1 ? 'y' : 'ies'}; use recall to look things up.`;
}

/** The latest journal entries, so Beatrix has a sense of recent days. */
export function describeRecent(memories, count = 2) {
  const recent = memories.filter((m) => m.kind === 'journal').slice(-count);
  if (!recent.length) return '';
  return `Recent journal:\n${recent.map((m) => `- ${day(m.at)}: ${m.text}`).join('\n')}`;
}
