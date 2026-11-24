// Email from the user's Mac (Apple Mail), read by the Mac script. Beatrix pulls out what
// matters (deadlines, meetings, times, places) into the same "don't miss" items as texts.
import { MODEL } from './smith.js';
import { FOLLOWUP_SCHEMA } from './messages.js';

const MAX_STORED = 500;

/** Validate a batch from the Mac. Returns { error } or { emails }. */
export function parseEmailIngest(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.emails)) return { error: 'emails must be an array' };
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const emails = [];
  for (const e of body.emails.slice(0, 100)) {
    const id = str(e?.id, 200);
    if (!id) continue;
    const at = typeof e.at === 'string' && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : new Date().toISOString();
    emails.push({ id, from: str(e.from, 120), fromAddress: str(e.fromAddress, 200), subject: str(e.subject, 300), snippet: str(e.snippet, 2000), at });
  }
  return { emails };
}

/** Add new emails, skipping ones already seen. Returns { emails, added }. */
export function mergeEmails(stored, incoming) {
  const seen = new Set(stored.map((e) => e.id));
  const added = incoming.filter((e) => !seen.has(e.id) && seen.add(e.id));
  const emails = [...stored, ...added].sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_STORED);
  return { emails, added };
}

export const EMAIL_PROMPT = `You help a personal assistant called Beatrix make sure the user never misses an important detail from their email (their university account), especially deadlines, times and places.
You get the new emails (sender, subject, date and the start of the text), the user's current list of items, and their saved places.
Return updates to the item list, exactly as for texts:
- "add" kind "task" for something the user must do, with its deadline ("Submit the essay by Friday 5 PM").
- "add" kind "plan" for meetings, classes moved, events and appointments involving the user, with time and place ("Seminar moved to Room 204", "Advisor meeting Tue 2 PM, Zoom").
- "add" kind "info" for a detail worth remembering (a closure, a changed policy that affects them).
- "update" an existing item when an email changes its details; "done"/"drop" when an email shows it's handled or cancelled.
Ignore newsletters, marketing, mass announcements and automated notifications unless they contain a deadline or event that clearly applies to the user. Most emails need nothing: an empty list is normal.
For each add/update: text short and specific; when = local time YYYY-MM-DDTHH:MM (deadlines: the due time; an all-day date: 09:00) or ""; where in words or ""; place_id only for a matching saved place; remind_before_minutes 30–60 for plans, 0 otherwise (for a task with a deadline, use a sensible lead such as 1440 for "tomorrow" or more for a big piece of work); from = the sender's name as the user would say it ("Professor Lee").
Never invent anything that isn't in the emails.`;

export const EMAIL_SCHEMA = {
  ...FOLLOWUP_SCHEMA,
  properties: {
    updates: {
      ...FOLLOWUP_SCHEMA.properties.updates,
      items: {
        ...FOLLOWUP_SCHEMA.properties.updates.items,
        properties: { ...FOLLOWUP_SCHEMA.properties.updates.items.properties, from: { type: 'string' } },
        required: [...FOLLOWUP_SCHEMA.properties.updates.items.required, 'from'],
      },
    },
  },
};

function when(iso, timeZone) {
  try {
    return new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: timeZone || 'UTC' });
  } catch {
    return iso;
  }
}

export function buildEmailRequest({ emails, followups, places, timeZone, now, describeItems }) {
  const parts = [
    `It is now ${when(now.toISOString(), timeZone)} for the user.`,
    describeItems(followups.filter((f) => f.status === 'open'), places) || 'Current items: none.',
    places.length ? `Saved places:\n${places.map((p) => `- id ${p.id}: ${p.name}`).join('\n')}` : 'Saved places: none.',
    `New emails:\n${emails
      .map((e) => `--- [${when(e.at, timeZone)}] From: ${e.from || e.fromAddress}${e.from && e.fromAddress ? ` <${e.fromAddress}>` : ''}\nSubject: ${e.subject}\n${e.snippet}`)
      .join('\n')}`,
  ];
  return {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: EMAIL_SCHEMA } },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: EMAIL_PROMPT,
    messages: [{ role: 'user', content: parts.join('\n\n') }],
  };
}
