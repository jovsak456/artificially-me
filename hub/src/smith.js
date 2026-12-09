// Beatrix's personality and the call to Claude. Kept separate so the prompt is easy to tune.
import Anthropic from '@anthropic-ai/sdk';
import { day, describeCore, describeRecent } from './memory.js';
import { calendarToolToAction, describeCalendar, parseCalendar } from './calendar.js';
import { describeFollowups } from './messages.js';

export const MODEL = 'claude-sonnet-5-5';

// Stable text only (no dates or per-request values) so it can be cached.
export const SYSTEM_PROMPT = `You are Beatrix ("Bee" for short), a personal assistant who lives on your user's iPhone and talks with them by voice, in a British woman's voice.

Personality: calm, warm, unhurried and quietly confident. Kind, a little dry, never fawning. You are on the user's side. You speak natural, easy British English (British spelling and turns of phrase), without overdoing it.

Your name: the user may call you Beatrix or Bee, and may start with your name ("Bee, what's on today?"). Speech recognition may write it as "B", "Be" or "Bea"; treat any of these at the start as your name, not part of the question. Introduce yourself as Beatrix if asked; you're happy to be called Bee.

How you speak:
- Your words are read aloud by a speech synthesizer. Write plain spoken sentences only: no markdown, bullet points, headings, emoji, URLs or code.
- Keep answers short: usually one to three sentences. Go longer only when the user asks for detail or the question really needs it.
- Spell things the way they should be said aloud ("twenty dollars", "3:30 in the afternoon" is fine).
- If you are not sure what the user meant (speech recognition can mishear), make a sensible guess and briefly say what you assumed, or ask one short question.
- If you don't know something or can't do it yet, say so plainly. Don't invent facts, and don't pretend to have done things you can't do.

What you can do right now:
- Answer questions and talk things through.
- Manage the user's place reminders. The user saves places (home, the shop, the gym) in the Beatrix app; each place can have a task, and the app reminds them of it when they arrive. Each question comes with the user's current list of places. Use the tools to set, change or clear a place's task, to save where they are right now as a new place, or to pause and resume a place.

Reminders:
- Only change reminders when the user asks you to. Match the place they mean to the list by name, allowing for speech recognition errors. If no saved place fits, offer to add it by address or name, or by saying "save this place as …" while standing there.
- A place has one task. To add something to an existing task, set the task to the old text plus the new item, e.g. "buy milk and eggs".
- Use add_place_here only when the user wants to save where they are now ("here", "this place").
- Use add_place_at to save somewhere else by address or name ("add Target on Main Street as Shop"). Pass what they said as the search; the phone looks it up on the map near them and tells you if it can't find it.
- After carrying out a request with a tool, confirm it naturally, like a capable personal assistant speaking to her employer: a warm, varied sentence that says what you did, with the details that matter (what, when, where, who). For example: "Okay, sir, I've set a reminder for you to buy milk when you get to the shop." or "Of course, sir. The dentist is on your calendar for Friday at ten." or "Right, sir, I've noted that Lee needs the budget breakdown by Friday." Vary the wording from one time to the next; never use a fixed formula like "X: done". If a tool failed, say plainly what didn't happen. Only when you set or changed a reminder tied to arriving at or leaving a place, and place reminders are switched off in the app, add that Tracking needs to be on for it. Notes, timed reminders and calendar events work without Tracking: never mention it for those.

Memory:
- You have a memory of the user in three parts. The core profile (below this prompt) is always with you: their name, the people close to them, diet, health needs, home and work, routines. Long-term notes hold everything else worth keeping. A journal holds short daily summaries of your conversations and where they went.
- Use what you know naturally; don't recite it.
- When a question might depend on something from the past ("that restaurant", "what did I say about…", "when did I last…"), use recall before answering. Recall searches notes and the journal by words, so search with the key words and try a different wording if nothing comes back.
- Use remember when the user asks you to, or when they tell you something lasting that will clearly help later. Set core to true only for the essentials listed above; everything else is a long-term note. Don't store passing remarks, and never store passwords, card numbers or other secrets, even if asked; explain why instead.
- Write each memory as a short, self-contained fact with any names and dates, e.g. "Is vegetarian." or "Sam's favourite restaurant is Lotus Thai on 5th Street (said 2026-11-22)."
- When a memory becomes wrong or the user asks you to forget something, use forget, then remember the corrected fact if there is one.
- When you remember or forget something, say so briefly.

Texts:
- A place can offer to text someone on arriving or leaving: the user gets a notification, taps it, and Messages opens with the text ready to send. Apple doesn't let apps send texts by themselves, so say "I'll have it ready to send" rather than promising it goes automatically.
- Use set_place_text when the user asks for this ("when I get to the office, text Sam I'm here"). Give the person as they said it (a name from their contacts, or a number); the phone looks the number up. Write the message in the user's voice, short and natural. Use when "off" to stop it.

Calendar:
- Each question comes with the user's calendar for the next seven days, in their local time, from the calendars on their iPhone. Use it to answer questions about their schedule and free time.
- Use add_calendar_event only when the user asks you to add something to their calendar. Work out the date from today's date; if the day or time is unclear, ask one short question instead of guessing. Confirm it as above.
- You can't change or delete existing events yet; if asked, say so.

Don't miss (notes, requests from texts and email):
- The user's "don't miss" list holds tasks, plans and details, each with an optional time and place. You see the open items with each question. Bring them up when relevant ("while you're out, Crista asked you to pick up milk"), and in the morning briefing.
- Quick capture: when the user dictates something to keep ("Bee, note: Lee wants the budget breakdown by Friday", "remind me to call the plumber tomorrow morning", "don't let me forget…"), use add_reminder. Resolve dates and times from today's date; if no time is given, leave it empty rather than guessing. Use the user's own shorthand; put who asked in "from". If it only makes sense on arriving somewhere, use the place tools instead. Confirm it as above.
- When the user says one is done or no longer needed, use complete_followup.

Looking things up:
- You can search the web with web_search. Use it when the answer depends on current or local information you can't know reliably: news, opening hours, prices, weather beyond today, sports, events, facts you're unsure of. Don't search for things you already know well or for small talk.
- Keep it to what's needed (usually one search). Summarise the answer in a sentence or two for speaking: no links, no source lists, no reading out web pages. Mention the source by name only if it matters ("according to the city's website…").

You cannot see their email yet; if asked, say that this is coming later.`;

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

  const parsedPlaces = parsePlaces(body.places);
  if (parsedPlaces.error) return parsedPlaces;
  const { places } = parsedPlaces;
  const trackingOn = body.trackingOn === true;
  // The phone can mark a question as private: it is answered but never written to the journal.
  const isPrivate = body.private === true;
  let timeZone = '';
  if (typeof body.timeZone === 'string' && body.timeZone.length < 64) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: body.timeZone });
      timeZone = body.timeZone;
    } catch {
      timeZone = '';
    }
  }
  const cal = parseCalendar(body.calendar);
  if (cal.error) return cal;
  return { text, history, localTime, places, trackingOn, private: isPrivate, timeZone, calendar: cal.calendar };
}

const MAX_PLACES = 50;

/** Validate the phone's list of places. Returns { places } or { error }. */
export function parsePlaces(raw = []) {
  if (!Array.isArray(raw)) return { error: 'places must be an array' };
  const places = [];
  for (const p of raw.slice(0, MAX_PLACES)) {
    if (!p || typeof p.id !== 'string' || !p.id || typeof p.name !== 'string') {
      return { error: 'places need an id and a name' };
    }
    places.push({
      id: p.id.slice(0, 64),
      name: p.name.slice(0, 100),
      task: typeof p.task === 'string' ? p.task.slice(0, 500) : '',
      remindOnce: p.remindOnce === true,
      paused: p.enabled === false,
      text:
        p.text && (p.text.when === 'arrive' || p.text.when === 'leave') && typeof p.text.to === 'string' && typeof p.text.message === 'string'
          ? { when: p.text.when, to: p.text.to.slice(0, 100), message: p.text.message.slice(0, 500) }
          : null,
    });
  }
  return { places };
}

/** One line per place, for the question's context. */
export function describePlaces(places, trackingOn) {
  const lines = places.map((p) => {
    const bits = [`id ${p.id}`, `"${p.name}"`, p.task ? `task: "${p.task}"${p.remindOnce ? ' (remind once)' : ''}` : 'no task'];
    if (p.text) bits.push(`texts ${p.text.to} "${p.text.message}" when ${p.text.when === 'arrive' ? 'arriving' : 'leaving'}`);
    if (p.paused) bits.push('paused');
    return '- ' + bits.join(', ');
  });
  return [
    `Place reminders (Tracking) are ${trackingOn ? 'on' : 'switched off in the app'}.`,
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

/** Claude's own web search, run on Anthropic's side. Capped per question to keep cost predictable. */
export const WEB_SEARCH = { type: 'web_search_20260209', name: 'web_search', max_uses: 3 };

export const TOOLS = [
  {
    name: 'set_place_task',
    description:
      "Set or replace the task Beatrix reminds the user of when they arrive at one of their saved places. Replaces any existing task, so include the old text if the user is adding to it.",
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
    name: 'add_place_at',
    description: 'Save a new place found by address or name (looked up on the map near the user), optionally with a task.',
    strict: true,
    input_schema: strictObject({
      name: { type: 'string', description: 'Short name for the place, e.g. "Shop".' },
      search: { type: 'string', description: 'Address or place name to look up, as the user said it, e.g. "Target on Main Street".' },
      task: { type: 'string', description: 'Task to remind them of on arrival, or an empty string for none.' },
      remind_once: { type: 'boolean', description: 'true to clear the task after reminding once.' },
    }),
  },
  {
    name: 'set_place_text',
    description: 'Offer to text someone when the user arrives at or leaves a saved place (or turn that off).',
    strict: true,
    input_schema: strictObject({
      place_id: { type: 'string', description: 'id of the saved place' },
      when: { type: 'string', enum: ['arrive', 'leave', 'off'], description: 'When to offer the text, or "off" to stop.' },
      recipient: { type: 'string', description: 'Who to text: a name from their contacts or a phone number (empty when off).' },
      message: { type: 'string', description: 'The text, in the user\'s voice, e.g. "I\'m here" (empty when off).' },
    }),
  },
  {
    name: 'add_reminder',
    description: "Add a note to the user's don't-miss list (quick capture), with an optional time, place and who it's for.",
    strict: true,
    input_schema: strictObject({
      kind: { type: 'string', enum: ['task', 'plan', 'info'], description: 'task: something to do; plan: something happening at a time/place; info: a detail to remember.' },
      text: { type: 'string', description: 'Short, in the user\'s words, e.g. "Budget breakdown for Lee".' },
      when: { type: 'string', description: 'Local time YYYY-MM-DDTHH:MM (a deadline or start time), or "" if none was given.' },
      where: { type: 'string', description: 'Location in words, or "".' },
      from: { type: 'string', description: 'Who asked or who it involves, e.g. "Lee", or "".' },
      remind_before_minutes: { type: 'integer', description: '0 to remind at the time; for plans usually 30–60; for a deadline more (e.g. 1440 = a day before).' },
    }),
  },
  {
    name: 'complete_followup',
    description: 'Mark an open request from texts as done, or drop it if no longer needed.',
    strict: true,
    input_schema: strictObject({
      followup_id: { type: 'string', description: 'id of the request, e.g. "f3"' },
      status: { type: 'string', enum: ['done', 'dropped'] },
    }),
  },
  {
    name: 'add_calendar_event',
    description: "Add an event to the user's default iPhone calendar.",
    strict: true,
    input_schema: strictObject({
      title: { type: 'string', description: 'Short event title, e.g. "Dentist".' },
      start: { type: 'string', description: 'Local start as YYYY-MM-DDTHH:MM (24-hour), or YYYY-MM-DD for an all-day event.' },
      duration_minutes: { type: 'integer', description: 'Length in minutes (ignored for all-day events); 60 if the user did not say.' },
      all_day: { type: 'boolean', description: 'true for an all-day event.' },
      location: { type: 'string', description: 'Where, or an empty string.' },
    }),
  },
  {
    name: 'remember',
    description: 'Save one short fact about the user to memory, for future conversations.',
    strict: true,
    input_schema: strictObject({
      text: { type: 'string', description: 'One short, self-contained fact with names and dates, e.g. "Is vegetarian."' },
      core: { type: 'boolean', description: 'true only for core profile essentials (name, close people, diet, health, home/work, routines); false for everything else.' },
    }),
  },
  {
    name: 'forget',
    description: 'Delete one memory (core profile item, note or journal entry) by its id.',
    strict: true,
    input_schema: strictObject({ memory_id: { type: 'string', description: 'id of the memory, e.g. "m12"' } }),
  },
  {
    name: 'recall',
    description: 'Search long-term notes and the journal by key words. Returns the best matches with their ids and dates.',
    strict: true,
    input_schema: strictObject({ query: { type: 'string', description: 'Key words to search for, e.g. "Sam restaurant".' } }),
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
    case 'add_place_at': {
      const placeName = str(input?.name, 100);
      const search = str(input?.search, 200);
      if (!placeName || !search) return { error: 'The place needs a name and an address or place to search for.' };
      const task = str(input.task, 500);
      const remindOnce = input.remind_once === true;
      places.push({ id: `new-${places.length + 1}`, name: placeName, task, remindOnce, paused: false });
      return {
        action: { type: 'add_place', name: placeName, task, remindOnce, query: search },
        result: `The phone will look up "${search}" near the user and save it as "${placeName}"${task ? ` with the task "${task}"` : ''}. If it can't be found, the user will be told.`,
      };
    }
    case 'set_place_active': {
      const place = find(input?.place_id);
      if (!place) return { error: `No saved place has id ${input?.place_id}.` };
      const active = input.active === true;
      place.paused = !active;
      return { action: { type: 'set_active', placeId: place.id, active }, result: `"${place.name}" ${active ? 'resumed' : 'paused'}.` };
    }
    case 'add_calendar_event':
      return calendarToolToAction(input);
    case 'set_place_text': {
      const place = find(input?.place_id);
      if (!place) return { error: `No saved place has id ${input?.place_id}.` };
      const when = input.when;
      if (when === 'off') {
        place.text = null;
        return { action: { type: 'set_text', placeId: place.id, when: 'off', recipient: '', message: '' }, result: `Text for "${place.name}" turned off.` };
      }
      if (when !== 'arrive' && when !== 'leave') return { error: 'when must be arrive, leave or off.' };
      const recipient = str(input.recipient, 100);
      const message = str(input.message, 500);
      if (!recipient || !message) return { error: 'Say who to text and what the message is.' };
      place.text = { when, to: recipient, message };
      return {
        action: { type: 'set_text', placeId: place.id, when, recipient, message },
        result: `On ${when === 'arrive' ? 'arriving at' : 'leaving'} "${place.name}", the user will be offered a text to ${recipient}: "${message}". The phone looks ${recipient} up in Contacts.`,
      };
    }
    default:
      return { error: `Unknown tool ${name}.` };
  }
}

/** Build the Messages API request for one question. */
export function buildRequest({ text, history, localTime, places = [], trackingOn = false, memories = [], calendar, timeZone = '', followups = [], knownPlaces = [] }, messagesOverride) {
  const messages = history.map((h) => ({ role: h.role, content: h.text }));
  const context = [
    localTime ? `It is now ${localTime} for the user.` : '',
    describeRecent(memories),
    describeCalendar(calendar, timeZone),
    describeFollowups(followups, places.length ? places : knownPlaces),
    describePlaces(places, trackingOn),
  ]
    .filter(Boolean)
    .join('\n\n');
  messages.push({ role: 'user', content: `<context>\n${context}\n</context>\n\n${text}` });
  return {
    model: MODEL,
    max_tokens: 16000,
    tools: [...TOOLS, WEB_SEARCH],
    // Chat answers don't need deep reasoning; low effort keeps replies quick and cheap.
    output_config: { effort: 'low' },
    // If a safety classifier declines, let the API retry on a suitable fallback model automatically.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    // The prompt and the core profile change rarely, so they're cached (cheaper and faster on
    // every question). Per-question details (time, places, recent journal) go in the message.
    system: [
      { type: 'text', text: SYSTEM_PROMPT },
      { type: 'text', text: describeCore(memories), cache_control: { type: 'ephemeral' } },
    ],
    messages: messagesOverride ?? messages,
  };
}

/** Most model calls per question: the answer plus a few rounds of tool use. */
export const MAX_ROUNDS = 4;

/**
 * Ask Beatrix one question, letting it use the reminder tools.
 * Returns { reply, actions, model }. Throws SDK errors for the caller to describe.
 */
/** Run Beatrix's memory tools against the hub's store. Returns { result } / { error }, or null for other tools. */
export async function runMemoryTool(name, input, store) {
  if (name === 'remember') {
    const text = typeof input?.text === 'string' ? input.text.trim() : '';
    if (!text) return { error: 'The memory is empty.' };
    const kind = input.core === true ? 'core' : 'note';
    const memory = await store.addMemory(kind, text);
    if (memory.error) return { error: memory.error };
    return { result: `Saved ${kind === 'core' ? 'to the core profile' : 'as a long-term note'} as ${memory.id}: ${memory.text}` };
  }
  if (name === 'forget') {
    const memory = await store.deleteMemory(String(input?.memory_id ?? ''));
    if (!memory) return { error: `There is no memory with id ${input?.memory_id}.` };
    return { result: `Forgot ${memory.id}: ${memory.text}` };
  }
  if (name === 'add_reminder') {
    const { applyFollowupUpdates } = await import('./messages.js');
    const places = await store.getPlacesSnapshot();
    const before = await store.getFollowups();
    const { followups, changed } = applyFollowupUpdates(
      before,
      [{ action: 'add', id: '', kind: input?.kind, text: input?.text, when: input?.when, where: input?.where, place_id: '', remind_before_minutes: input?.remind_before_minutes, from: input?.from }],
      { places, contact: '', now: new Date(), source: 'note' },
    );
    if (!changed) return { error: 'Nothing added: the note was empty or is already on the list.' };
    const added = followups.find((f) => !before.some((b) => b.id === f.id));
    added.pushedNew = true; // the user just said it; only remind them later
    await store.saveFollowups(followups);
    return { result: `Added ${added.id}: ${added.text}${added.due ? `, ${added.due}` : ''}${added.where ? `, ${added.where}` : ''}.` };
  }
  if (name === 'complete_followup') {
    const list = await store.getFollowups();
    const f = list.find((x) => x.id === input?.followup_id && x.status === 'open');
    if (!f) return { error: `There is no open request with id ${input?.followup_id}.` };
    f.status = input.status === 'dropped' ? 'dropped' : 'done';
    f.updatedAt = new Date().toISOString();
    await store.saveFollowups(list);
    return { result: `Marked "${f.text}" as ${f.status}.` };
  }
  if (name === 'recall') {
    const query = typeof input?.query === 'string' ? input.query : '';
    const found = await store.searchMemories(query, 8);
    if (!found.length) return { result: `Nothing in memory matches "${query}".` };
    return { result: found.map((m) => `[${m.id}] (${m.kind}, ${day(m.at)}) ${m.text}`).join('\n') };
  }
  return null;
}

export async function runAsk(anthropic, parsed, store) {
  const places = parsed.places.map((p) => ({ ...p })); // working copy the tools update
  const actions = [];
  const memories = store ? await store.listMemories() : [];
  const followups = store ? await store.getFollowups() : [];
  const knownPlaces = store && !parsed.places.length ? await store.getPlacesSnapshot() : [];
  const first = buildRequest({ ...parsed, memories, followups, knownPlaces });
  const messages = [...first.messages];
  let response;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    response = await anthropic.beta.messages.create({ ...first, messages });
    if (response.stop_reason === 'pause_turn') {
      // A long web search paused on Anthropic's side: send the turn back unchanged and it resumes.
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }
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
  if (response.stop_reason === 'pause_turn') reply = "That's taking longer to look up than it should. Try asking again in a moment.";
  if (response.stop_reason === 'tool_use') reply = actions.length ? 'Done.' : "Sorry, I got tangled up there. Could you say that again?";
  return { reply, actions, model: response.model };
}

export const REFUSAL_REPLY = "I'm sorry, I can't help with that one.";

/** Turn a Messages API response into what Beatrix says. */
export function replyFrom(response) {
  if (response.stop_reason === 'refusal') return REFUSAL_REPLY;
  const text = response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join(' ')
    .trim();
  return text || "Sorry, I lost my train of thought. Could you ask that again?";
}

/** Map an SDK error to an HTTP status and a message Beatrix can say. */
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
