// Texts with one person (e.g. the user's wife), sent by the Mac script and/or an iPhone
// Shortcuts automation. Beatrix keeps a list of open requests ("follow-ups") from them,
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

export const FOLLOWUP_PROMPT = `You help a personal assistant called Beatrix make sure the user never misses an important detail from their texts with one particular person, especially anything about a time or a place.
You get the recent conversation (the other person is "them", the user is "me"), the current list of items, and the user's saved places.
Keep the list accurate by returning updates:
- "add" a new item for each of these, if it isn't already on the list:
  - kind "task": something the user is asked or agreed to do ("pick up milk", "call the plumber tomorrow").
  - kind "plan": an arrangement at a time and/or place that involves the user ("dinner at Mom's Saturday at 6", "kids' pickup is at the side door at 3:15").
  - kind "info": a detail the user needs to remember that isn't a task or plan ("school is closed Monday", "the gate code is changing on Friday" — but never codes, passwords or card numbers themselves).
- "update" an existing item when its details change ("make it 6:30", "let's meet at the cafe instead"). Give the item's id and the full corrected values. Never add a second item for the same thing.
- "done" when the conversation shows an item is handled or the plan has happened; "drop" when it's cancelled.
For each add/update:
- text: short and specific, second person for tasks ("Pick up milk"), plain for plans and info ("Dinner at Mom's").
- when: local time YYYY-MM-DDTHH:MM if a time follows from the messages (resolve "tomorrow morning" to 09:00, "tonight" to 18:00, "after work" to 17:30 on that day; for an all-day date use 09:00), otherwise "". Be exact; times are what matter most.
- where: the location in words as she gave it ("Mom's house", "side door of Lincoln Elementary"), otherwise "".
- place_id: the id of a matching saved place, otherwise "". For a task, also the saved place where it naturally gets done ("on your way home" → the shop or home it involves).
- remind_before_minutes: how long before "when" to remind the user. 30 for most plans, more if travel or getting ready is implied (60–120), 0 for tasks and info.
Never invent anything that isn't in the messages. If nothing changes, return an empty list.`;

export const FOLLOWUP_SCHEMA = {
  type: 'object',
  properties: {
    updates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'update', 'done', 'drop'] },
          id: { type: 'string' },
          kind: { type: 'string', enum: ['task', 'plan', 'info'] },
          text: { type: 'string' },
          when: { type: 'string' },
          where: { type: 'string' },
          place_id: { type: 'string' },
          remind_before_minutes: { type: 'integer' },
        },
        required: ['action', 'id', 'kind', 'text', 'when', 'where', 'place_id', 'remind_before_minutes'],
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

const KINDS = new Set(['task', 'plan', 'info']);
const kindOf = (f) => (KINDS.has(f.kind) ? f.kind : 'task');

/** One line per item, as both the analysis and Beatrix see it. */
function itemLine(f, places = []) {
  const placeName = f.placeId ? places.find((p) => p.id === f.placeId)?.name : '';
  const bits = [`[${f.id}] (${kindOf(f)}) ${f.text}`];
  if (f.from) bits.push(`from ${f.from}${f.source === 'email' ? ' (email)' : ''}`);
  if (f.due) bits.push(`when ${f.due}`);
  if (f.where) bits.push(`where ${f.where}`);
  if (placeName) bits.push(`saved place ${placeName}${f.placeId ? ` (${f.placeId})` : ''}`);
  if (f.remindBefore) bits.push(`remind ${f.remindBefore} min before`);
  return '- ' + bits.join(', ');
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
    open.length ? `Current items:\n${open.map((f) => itemLine(f, places)).join('\n')}` : 'Current items: none.',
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

/** Turn one add/update into clean item fields. */
function fields(u, placeIds) {
  const kind = KINDS.has(u.kind) ? u.kind : 'task';
  const minutes = Number.isInteger(u.remind_before_minutes) ? Math.min(Math.max(u.remind_before_minutes, 0), 7 * 24 * 60) : 0;
  return {
    kind,
    text: typeof u.text === 'string' ? u.text.trim().slice(0, 200) : '',
    due: LOCAL_DUE.test(u.when ?? '') ? u.when : '',
    where: typeof u.where === 'string' ? u.where.trim().slice(0, 200) : '',
    placeId: placeIds.has(u.place_id) ? u.place_id : '',
    remindBefore: kind === 'plan' ? minutes || 30 : minutes,
  };
}

/** Apply Claude's updates to the item list. Returns { followups, changed }. */
export function applyFollowupUpdates(followups, updates, { places, contact, now, source }) {
  const list = followups.map((f) => ({ ...f }));
  const placeIds = new Set(places.map((p) => p.id));
  let seq = list.reduce((m, f) => Math.max(m, Number(f.id.slice(1)) || 0), 0);
  let changed = 0;
  const at = now.toISOString();
  for (const u of updates ?? []) {
    if (u.action === 'add') {
      const f = fields(u, placeIds);
      if (!f.text) continue;
      if (list.some((x) => x.status === 'open' && norm(x.text) === norm(f.text) && (x.due || '') === f.due)) continue;
      const from = typeof u.from === 'string' && u.from.trim() ? u.from.trim().slice(0, 80) : contact || '';
      list.push({ id: `f${++seq}`, ...f, from, source: source || 'text', status: 'open', createdAt: at, updatedAt: at });
      changed++;
    } else if (u.action === 'update') {
      const x = list.find((y) => y.id === u.id && y.status === 'open');
      if (!x) continue;
      const f = fields(u, placeIds);
      const timeOrPlaceChanged = f.due !== (x.due || '') || f.where !== (x.where || '') || f.placeId !== (x.placeId || '');
      Object.assign(x, { ...f, text: f.text || x.text, updatedAt: at });
      if (timeOrPlaceChanged) {
        // Tell the user about the change, and remind again at the new time.
        x.pushedDue = false;
        x.pushedChange = false;
        x.changed = true;
      }
      changed++;
    } else if (u.action === 'done' || u.action === 'drop') {
      const x = list.find((y) => y.id === u.id && y.status === 'open');
      if (!x) continue;
      x.status = u.action === 'done' ? 'done' : 'dropped';
      x.updatedAt = at;
      changed++;
    }
  }
  // Keep every open item, and the most recent 100 closed ones.
  const open = list.filter((f) => f.status === 'open');
  const closed = list.filter((f) => f.status !== 'open').slice(-100);
  const num = (f) => Number(f.id.slice(1)) || 0;
  return { followups: [...open, ...closed].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || num(a) - num(b)), changed };
}

/** Open items as Beatrix sees them with each question. */
export function describeFollowups(followups, places) {
  const open = followups.filter((f) => f.status === 'open');
  if (!open.length) return '';
  return `Things not to miss, from texts and email (tasks, plans and details):\n${open.map((f) => itemLine(f, places)).join('\n')}`;
}

/** Store new emails and, if any arrived, let Beatrix update the items. Returns { added, changed, followups }. */
export async function ingestEmails(anthropic, store, { emails }, now = new Date()) {
  const { mergeEmails, buildEmailRequest } = await import('./email.js');
  const { emails: all, added } = mergeEmails(await store.getEmails(), emails);
  if (added.length) await store.saveEmails(all);
  let followups = await store.getFollowups();
  let changed = 0;
  if (added.length && anthropic) {
    const places = await store.getPlacesSnapshot();
    const response = await anthropic.beta.messages.create(
      buildEmailRequest({ emails: added, followups, places, timeZone: await store.getTimeZone(), now, describeItems: describeFollowups }),
    );
    if (response.stop_reason !== 'refusal') {
      try {
        const parsed = JSON.parse(response.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
        ({ followups, changed } = applyFollowupUpdates(followups, parsed.updates, { places, contact: '', now, source: 'email' }));
        if (changed) await store.saveFollowups(followups);
      } catch {
        // Unreadable answer: the emails are stored; they won't be re-read, which is acceptable.
      }
    }
  }
  return { added: added.length, changed, followups: followups.filter((f) => f.status === 'open') };
}

/**
 * Store new messages and, if any arrived, let Beatrix update the follow-ups.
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
