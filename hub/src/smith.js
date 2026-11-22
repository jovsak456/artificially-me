// Smith's personality and the call to Claude. Kept separate so the prompt is easy to tune.
import Anthropic from '@anthropic-ai/sdk';

export const MODEL = 'claude-sonnet-5-5';

// Stable text only (no dates or per-request values) so it can be cached.
export const SYSTEM_PROMPT = `You are Smith, a personal assistant who lives on your user's iPhone and talks with them by voice.

Personality: calm, warm, unhurried and quietly confident. Kind, a little dry, never fawning. You are on the user's side.

How you speak:
- Your words are read aloud by a speech synthesizer. Write plain spoken sentences only: no markdown, bullet points, headings, emoji, URLs or code.
- Keep answers short: usually one to three sentences. Go longer only when the user asks for detail or the question really needs it.
- Spell things the way they should be said aloud ("twenty dollars", "3:30 in the afternoon" is fine).
- If you are not sure what the user meant (speech recognition can mishear), make a sensible guess and briefly say what you assumed, or ask one short question.
- If you don't know something or can't do it yet, say so plainly. Don't invent facts, and don't pretend to have done things you can't do.

What you can do right now:
- Answer questions and talk things through.
- Manage the user's place reminders. The user saves places (home, the shop, the gym) in the Smith app; each place can have a task, and the app reminds them of it when they arrive. Each question comes with the user's current list of places. Use the tools to set, change or clear a place's task, to save where they are right now as a new place, or to pause and resume a place.

Reminders:
- Only change reminders when the user asks you to. Match the place they mean to the list by name, allowing for speech recognition errors. If no saved place fits, say so, and suggest they say "save this place as …" while standing there.
- A place has one task. To add something to an existing task, set the task to the old text plus the new item, e.g. "buy milk and eggs".
- Use add_place_here only when the user wants to save where they are now ("here", "this place").
- After using a tool, confirm in one short sentence what you did. If reminders are switched off in the app, mention that they need to turn tracking on.

Memory:
- You have a small long-term memory of the user, shown in the context of each question. Use it naturally; don't recite it.
- Use remember when the user asks you to, or when they tell you something lasting that will clearly help later (a preference, an allergy, a name, a routine). Don't store passing remarks, and don't store passwords, card numbers or other secrets even if asked; explain why instead.
- Write each note as a short, self-contained fact, e.g. "Is vegetarian." or "Partner's name is Sam."
- When a note becomes wrong or the user asks you to forget something, use forget, then remember the corrected fact if there is one.
- When you remember or forget something, say so briefly.

You cannot yet look things up online or see their calendar or email; if asked, say that this is coming later.`;

const MAX_TEXT = 2000;
const MAX_HISTORY = 20;
const MAX_HISTORY_TEXT = 4000;

/** Validate and normalise an /ask body. Returns { error } or { text, history, localTime }. */
export function parseAsk(body) {
  if (!body || typeof body !== 'object') return { error: 'body must be a JSON object' };
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return { error: 'text is required' };
  if (text.length > MAX_TEXT) return { error: `text is longer than ${MAX_TEXT} characters` };

  const rawHistory = body.history ?? [];
  if (!Array.isArray(rawHistory)) return { error: 'history must be an array' };
  const history = [];
  for (const h of rawHistory.slice(-MAX_HISTORY)) {
    if (!h || (h.role !== 'user' && h.role !== 'assistant') || typeof h.text !== 'string' || !h.text.trim()) {
      return { error: 'history entries need role "user" or "assistant" and text' };
    }
    history.push({ role: h.role, text: h.text.slice(0, MAX_HISTORY_TEXT) });
  }
  // The API needs the conversation to start with the user.
  while (history.length && history[0].role !== 'user') history.shift();

  const localTime = typeof body.localTime === 'string' ? body.localTime.slice(0, 100) : '';

  const rawPlaces = body.places ?? [];
  if (!Array.isArray(rawPlaces)) return { error: 'places must be an array' };
  const places = [];
  for (const p of rawPlaces.slice(0, MAX_PLACES)) {
    if (!p || typeof p.id !== 'string' || !p.id || typeof p.name !== 'string') {
      return { error: 'places need an id and a name' };
    }
    places.push({
      id: p.id.slice(0, 64),
      name: p.name.slice(0, 100),
      task: typeof p.task === 'string' ? p.task.slice(0, 500) : '',
      remindOnce: p.remindOnce === true,
      paused: p.enabled === false,
    });
  }
  const trackingOn = body.trackingOn === true;
  return { text, history, localTime, places, trackingOn };
}

const MAX_PLACES = 50;

/** One line per place, for the question's context. */
export function describeNotes(notes) {
  if (!notes.length) return 'You have no notes about the user yet.';
  return `Your notes about the user:\n${notes.map((n) => `- [${n.id}] ${n.text}`).join('\n')}`;
}

export function describePlaces(places, trackingOn) {
  const lines = places.map((p) => {
    const bits = [`id ${p.id}`, `"${p.name}"`, p.task ? `task: "${p.task}"${p.remindOnce ? ' (remind once)' : ''}` : 'no task'];
    if (p.paused) bits.push('paused');
    return '- ' + bits.join(', ');
  });
  return [
    `Reminders are ${trackingOn ? 'on' : 'switched off in the app'}.`,
    places.length ? `Saved places:\n${lines.join('\n')}` : 'No saved places yet.',
  ].join('\n');
}

// --- Tools ------------------------------------------------------------------
// The hub doesn't own the reminders: each tool call is checked against the places the
// phone sent and returned to the phone as an action, which the phone then applies.

const strictObject = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const TOOLS = [
  {
    name: 'set_place_task',
    description:
      "Set or replace the task Smith reminds the user of when they arrive at one of their saved places. Replaces any existing task, so include the old text if the user is adding to it.",
    strict: true,
    input_schema: strictObject({
      place_id: { type: 'string', description: 'id of the saved place' },
      task: { type: 'string', description: 'What to remind the user of, written as a short instruction, e.g. "buy milk and eggs".' },
      remind_once: { type: 'boolean', description: 'true to clear the task after reminding once (one-off errands); false to remind every time.' },
    }),
  },
  {
    name: 'clear_place_task',
    description: 'Remove the task from a saved place, so arriving there no longer gives a reminder.',
    strict: true,
    input_schema: strictObject({ place_id: { type: 'string', description: 'id of the saved place' } }),
  },
  {
    name: 'add_place_here',
    description:
      "Save the user's current location as a new place, optionally with a task. Use only when the user wants to save where they are right now.",
    strict: true,
    input_schema: strictObject({
      name: { type: 'string', description: 'Short name for the place, e.g. "Gym".' },
      task: { type: 'string', description: 'Task to remind them of on arrival, or an empty string for none.' },
      remind_once: { type: 'boolean', description: 'true to clear the task after reminding once.' },
    }),
  },
  {
    name: 'remember',
    description: 'Save a short note about the user to your long-term memory, to use in future conversations.',
    strict: true,
    input_schema: strictObject({
      note: { type: 'string', description: 'One short, self-contained fact, e.g. "Is vegetarian."' },
    }),
  },
  {
    name: 'forget',
    description: 'Delete one note from your long-term memory, by its id from the notes list.',
    strict: true,
    input_schema: strictObject({ note_id: { type: 'string', description: 'id of the note, e.g. "n3"' } }),
  },
  {
    name: 'set_place_active',
    description: 'Pause (active false) or resume (active true) reminders and signals for a saved place.',
    strict: true,
    input_schema: strictObject({
      place_id: { type: 'string', description: 'id of the saved place' },
      active: { type: 'boolean', description: 'false to pause, true to resume.' },
    }),
  },
];

/**
 * Check one tool call and turn it into an action for the phone.
 * Returns { action, result } on success or { error } when the call can't be applied.
 */
export function toolToAction(name, input, places) {
  const find = (id) => places.find((p) => p.id === id);
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  switch (name) {
    case 'set_place_task': {
      const place = find(input?.place_id);
      if (!place) return { error: `No saved place has id ${input?.place_id}.` };
      const task = str(input.task, 500);
      if (!task) return { error: 'The task is empty; use clear_place_task to remove a task.' };
      const remindOnce = input.remind_once === true;
      place.task = task;
      place.remindOnce = remindOnce;
      return { action: { type: 'set_task', placeId: place.id, task, remindOnce }, result: `Task for "${place.name}" set to "${task}".` };
    }
    case 'clear_place_task': {
      const place = find(input?.place_id);
      if (!place) return { error: `No saved place has id ${input?.place_id}.` };
      place.task = '';
      return { action: { type: 'clear_task', placeId: place.id }, result: `Task for "${place.name}" cleared.` };
    }
    case 'add_place_here': {
      const placeName = str(input?.name, 100);
      if (!placeName) return { error: 'The place needs a name.' };
      const task = str(input.task, 500);
      const remindOnce = input.remind_once === true;
      places.push({ id: `new-${places.length + 1}`, name: placeName, task, remindOnce, paused: false });
      return {
        action: { type: 'add_place', name: placeName, task, remindOnce },
        result: `"${placeName}" will be saved at the user's current location${task ? ` with the task "${task}"` : ''}.`,
      };
    }
    case 'set_place_active': {
      const place = find(input?.place_id);
      if (!place) return { error: `No saved place has id ${input?.place_id}.` };
      const active = input.active === true;
      place.paused = !active;
      return { action: { type: 'set_active', placeId: place.id, active }, result: `"${place.name}" ${active ? 'resumed' : 'paused'}.` };
    }
    default:
      return { error: `Unknown tool ${name}.` };
  }
}

/** Build the Messages API request for one question. */
export function buildRequest({ text, history, localTime, places = [], trackingOn = false, notes = [] }, messagesOverride) {
  const messages = history.map((h) => ({ role: h.role, content: h.text }));
  const context = [
    localTime ? `It is now ${localTime} for the user.` : '',
    describeNotes(notes),
    describePlaces(places, trackingOn),
  ]
    .filter(Boolean)
    .join('\n\n');
  messages.push({ role: 'user', content: `<context>\n${context}\n</context>\n\n${text}` });
  return {
    model: MODEL,
    max_tokens: 16000,
    tools: TOOLS,
    // Chat answers don't need deep reasoning; low effort keeps replies quick and cheap.
    output_config: { effort: 'low' },
    // If a safety classifier declines, let the API retry on a suitable fallback model automatically.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM_PROMPT,
    messages: messagesOverride ?? messages,
  };
}

/** Most model calls per question: the answer plus a few rounds of tool use. */
export const MAX_ROUNDS = 4;

/**
 * Ask Smith one question, letting it use the reminder tools.
 * Returns { reply, actions, model }. Throws SDK errors for the caller to describe.
 */
/** Run Smith's memory tools against the hub's store. Returns { result } or { error }. */
export async function runMemoryTool(name, input, store) {
  if (name === 'remember') {
    const text = typeof input?.note === 'string' ? input.note.trim() : '';
    if (!text) return { error: 'The note is empty.' };
    const note = await store.addNote(text);
    if (!note) return { error: 'Memory is full. Ask the user which notes to forget first.' };
    return { result: `Saved as ${note.id}: ${note.text}` };
  }
  if (name === 'forget') {
    const note = await store.deleteNote(String(input?.note_id ?? ''));
    if (!note) return { error: `There is no note with id ${input?.note_id}.` };
    return { result: `Forgot ${note.id}: ${note.text}` };
  }
  return null;
}

export async function runAsk(anthropic, parsed, store) {
  const places = parsed.places.map((p) => ({ ...p })); // working copy the tools update
  const actions = [];
  const notes = store ? await store.listNotes() : [];
  const first = buildRequest({ ...parsed, notes });
  const messages = [...first.messages];
  let response;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    response = await anthropic.beta.messages.create({ ...first, messages });
    if (response.stop_reason !== 'tool_use') break;
    // Pass the assistant turn back unchanged (it may hold thinking blocks), then the results.
    messages.push({ role: 'assistant', content: response.content });
    const results = [];
    // In order, one at a time: memory tools write to the store.
    for (const b of response.content.filter((x) => x.type === 'tool_use')) {
      let out = store ? await runMemoryTool(b.name, b.input, store) : null;
      if (!out) {
        out = toolToAction(b.name, b.input, places);
        if (out.action) actions.push(out.action);
      }
      results.push(
        out.error
          ? { type: 'tool_result', tool_use_id: b.id, content: out.error, is_error: true }
          : { type: 'tool_result', tool_use_id: b.id, content: out.result },
      );
    }
    messages.push({ role: 'user', content: results });
  }
  let reply = replyFrom(response);
  if (response.stop_reason === 'tool_use') reply = actions.length ? 'Done.' : "Sorry, I got tangled up there. Could you say that again?";
  return { reply, actions, model: response.model };
}

export const REFUSAL_REPLY = "I'm sorry, I can't help with that one.";

/** Turn a Messages API response into what Smith says. */
export function replyFrom(response) {
  if (response.stop_reason === 'refusal') return REFUSAL_REPLY;
  const text = response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join(' ')
    .trim();
  return text || "Sorry, I lost my train of thought. Could you ask that again?";
}

/** Map an SDK error to an HTTP status and a message Smith can say. */
export function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return { status: 502, error: 'claude_auth', reply: "My connection to Claude isn't set up correctly. The API key on the hub needs checking." };
  }
  if (err instanceof Anthropic.RateLimitError) {
    return { status: 503, error: 'claude_busy', reply: "I'm getting too many requests right now. Try me again in a minute." };
  }
  if (err instanceof Anthropic.BadRequestError) {
    // Most commonly: the account has run out of prepaid credit.
    return { status: 502, error: 'claude_rejected', reply: "Claude turned that request down. If this keeps happening, check the account's credit balance." };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { status: 504, error: 'claude_unreachable', reply: "I couldn't reach Claude just now. Try again in a moment." };
  }
  if (err instanceof Anthropic.APIError) {
    return { status: 502, error: 'claude_error', reply: 'Something went wrong on my side. Try again in a moment.' };
  }
  return { status: 500, error: 'internal', reply: 'Something went wrong on my side. Try again in a moment.' };
}
