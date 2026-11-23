// Texts with one person (e.g. the user's wife), sent by the Mac script and/or an iPhone
// Shortcuts automation. Smith keeps a list of open requests ("follow-ups") from them,
// each with an optional time or place, and closes them when the user's replies show
// they're handled.
import { MODEL } from './smith.js';

export const MAX_MESSAGES = 1000;
const CONTEXT_MESSAGES = 40;
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

/** Validate an incoming batch. Returns { error } or { contact, messages }. */
export function parseIngest(body) {
  if (!body || typeof body !== 'object') return { error: 'body must be a JSON object' };
  // The iPhone shortcut sends one message as { contact, text } (it's always from them).
  if (body.messages === undefined && typeof body.text === 'string') {
    body = { ...body, messages: [{ from: body.from === 'me' ? 'me' : 'them', text: body.text, at: body.at }] };
  }
  if (!Array.isArray(body.messages)) return { error: 'messages must be an array' };
  const messages = [];
  for (const m of body.messages.slice(0, 500)) {
    if (!m || (m.from !== 'them' && m.from !== 'me') || typeof m.text !== 'string' || !m.text.trim()) continue;
    const at = typeof m.at === 'string' && !Number.isNaN(Date.parse(m.at)) ? new Date(m.at).toISOString() : new Date().toISOString();
    messages.push({ id: typeof m.id === 'string' ? m.id.slice(0, 100) : '', from: m.from, text: m.text.trim().slice(0, 2000), at });
  }
  const contact = typeof body.contact === 'string' ? body.contact.trim().slice(0, 60) : '';
  return { contact, messages };
}

const norm = (t) => t.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Merge new messages into the stored conversation. The Mac sends message ids; the iPhone
 * shortcut doesn't, so a message is also a duplicate if the same person sent the same
 * text within ten minutes. Returns { conversation, added }.
 */
export function mergeMessages(conversation, incoming) {
  const out = [...conversation];
  const added = [];
  for (const m of incoming) {
    const dup = out.some(
      (c) =>
        (m.id && c.id === m.id) ||
        (c.from === m.from && norm(c.text) === norm(m.text) && Math.abs(Date.parse(c.at) - Date.parse(m.at)) < DUPLICATE_WINDOW_MS),
    );
    if (dup) {
      // Prefer the Mac's id and exact time when it confirms a shortcut message.
      const c = out.find((x) => !x.id && m.id && x.from === m.from && norm(x.text) === norm(m.text));
      if (c) Object.assign(c, { id: m.id, at: m.at });
      continue;
    }
    out.push(m);
    added.push(m);
  }
  out.sort((a, b) => a.at.localeCompare(b.at));
  return { conversation: out.slice(-MAX_MESSAGES), added };
}

export const FOLLOWUP_PROMPT = `You help a personal assistant called Smith keep track of what one particular person has asked the user to do in their text messages.
You get the recent conversation (the other person is "them", the user is "me"), the list of open follow-ups, and the user's saved places.
Return updates to the follow-up list:
- "add" for each new, concrete request or commitment the user should act on ("can you pick up milk", "call the plumber tomorrow", "don't forget mum's birthday on Friday"). Not for questions already answered in the chat, small talk, or things she'll do herself.
- "done" when the conversation shows an open follow-up is handled (the user said they did it, or she says it's sorted).
- "drop" when it's clearly cancelled or no longer relevant.
For each "add":
- text: a short reminder in the second person, e.g. "Pick up milk".
- due: local time YYYY-MM-DDTHH:MM if a time follows from the messages (resolve "tomorrow morning" to 09:00, "tonight" to 18:00, "after work" to 17:30 on that day), otherwise an empty string.
- place_id: the id of a saved place where it naturally gets done ("on your way home" → home or the shop it involves), otherwise an empty string.
Never invent requests. If nothing changes, return an empty list.`;

export const FOLLOWUP_SCHEMA = {
  type: 'object',
  properties: {
    updates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'done', 'drop'] },
          id: { type: 'string' },
          text: { type: 'string' },
          due: { type: 'string' },
          place_id: { type: 'string' },
        },
        required: ['action', 'id', 'text', 'due', 'place_id'],
        additionalProperties: false,
      },
    },
  },
  required: ['updates'],
  additionalProperties: false,
};

function when(iso, timeZone) {
  try {
    return new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: timeZone || 'UTC' });
  } catch {
    return iso;
  }
}

export function buildFollowupRequest({ conversation, followups, places, contact, timeZone, now }) {
  const name = contact || 'them';
  const talk = conversation
    .slice(-CONTEXT_MESSAGES)
    .map((m) => `[${when(m.at, timeZone)}] ${m.from === 'me' ? 'me' : name}: ${m.text}`)
    .join('\n');
  const open = followups.filter((f) => f.status === 'open');
  const parts = [
    `It is now ${when(now.toISOString(), timeZone)} for the user.`,
    open.length
      ? `Open follow-ups:\n${open.map((f) => `- [${f.id}] ${f.text}${f.due ? ` (due ${f.due})` : ''}${f.placeId ? ` (at place ${f.placeId})` : ''}`).join('\n')}`
      : 'Open follow-ups: none.',
    places.length ? `Saved places:\n${places.map((p) => `- id ${p.id}: ${p.name}`).join('\n')}` : 'Saved places: none.',
    `Conversation with ${name}:\n${talk || '(empty)'}`,
  ];
  return {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: FOLLOWUP_SCHEMA } },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: FOLLOWUP_PROMPT,
    messages: [{ role: 'user', content: parts.join('\n\n') }],
  };
}

const LOCAL_DUE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** Apply Claude's updates to the follow-up list. Returns { followups, changed }. */
export function applyFollowupUpdates(followups, updates, { places, contact, now }) {
  const list = followups.map((f) => ({ ...f }));
  const placeIds = new Set(places.map((p) => p.id));
  let seq = list.reduce((m, f) => Math.max(m, Number(f.id.slice(1)) || 0), 0);
  let changed = 0;
  const at = now.toISOString();
  for (const u of updates ?? []) {
    if (u.action === 'add') {
      const text = typeof u.text === 'string' ? u.text.trim().slice(0, 200) : '';
      if (!text) continue;
      if (list.some((f) => f.status === 'open' && norm(f.text) === norm(text))) continue;
      list.push({
        id: `f${++seq}`,
        text,
        from: contact || '',
        due: LOCAL_DUE.test(u.due ?? '') ? u.due : '',
        placeId: placeIds.has(u.place_id) ? u.place_id : '',
        status: 'open',
        createdAt: at,
        updatedAt: at,
      });
      changed++;
    } else if (u.action === 'done' || u.action === 'drop') {
      const f = list.find((x) => x.id === u.id && x.status === 'open');
      if (!f) continue;
      f.status = u.action === 'done' ? 'done' : 'dropped';
      f.updatedAt = at;
      changed++;
    }
  }
  // Keep every open item, and the most recent 100 closed ones.
  const open = list.filter((f) => f.status === 'open');
  const closed = list.filter((f) => f.status !== 'open').slice(-100);
  const num = (f) => Number(f.id.slice(1)) || 0;
  return { followups: [...open, ...closed].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || num(a) - num(b)), changed };
}

/** Open follow-ups as Smith sees them with each question. */
export function describeFollowups(followups, places) {
  const open = followups.filter((f) => f.status === 'open');
  if (!open.length) return '';
  const placeName = (id) => places.find((p) => p.id === id)?.name;
  return `Open requests from texts:\n${open
    .map((f) => `- [${f.id}] ${f.text}${f.from ? ` (from ${f.from})` : ''}${f.due ? `, due ${f.due}` : ''}${f.placeId && placeName(f.placeId) ? `, at ${placeName(f.placeId)}` : ''}`)
    .join('\n')}`;
}

/**
 * Store new messages and, if any arrived, let Smith update the follow-ups.
 * Returns { added, changed, followups }.
 */
export async function ingestMessages(anthropic, store, { contact, messages }, now = new Date()) {
  if (contact) await store.setContact(contact);
  const { conversation, added } = mergeMessages(await store.getConversation(), messages);
  if (added.length) await store.saveConversation(conversation);
  let followups = await store.getFollowups();
  let changed = 0;
  if (added.length && anthropic) {
    const places = await store.getPlacesSnapshot();
    const name = contact || (await store.getContact());
    const response = await anthropic.beta.messages.create(
      buildFollowupRequest({ conversation, followups, places, contact: name, timeZone: await store.getTimeZone(), now }),
    );
    if (response.stop_reason !== 'refusal') {
      try {
        const parsed = JSON.parse(response.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
        ({ followups, changed } = applyFollowupUpdates(followups, parsed.updates, { places, contact: name, now }));
        if (changed) await store.saveFollowups(followups);
      } catch {
        // Unreadable answer: keep the messages, try again with the next batch.
      }
    }
  }
  return { added: added.length, changed, followups: followups.filter((f) => f.status === 'open') };
}
