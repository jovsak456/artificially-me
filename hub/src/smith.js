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

What you can do right now: answer questions and talk things through. In the Smith app the user can also save places with tasks, and you remind them when they arrive. You cannot yet look things up online, see their calendar or email, or change their reminders yourself; if asked, say that this is coming later.`;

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
  return { text, history, localTime };
}

/** Build the Messages API request for one question. */
export function buildRequest({ text, history, localTime }) {
  const messages = history.map((h) => ({ role: h.role, content: h.text }));
  const prefix = localTime ? `(It is now ${localTime} for the user.)\n\n` : '';
  messages.push({ role: 'user', content: prefix + text });
  return {
    model: MODEL,
    max_tokens: 16000,
    // Chat answers don't need deep reasoning; low effort keeps replies quick and cheap.
    output_config: { effort: 'low' },
    // If a safety classifier declines, let the API retry on a suitable fallback model automatically.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM_PROMPT,
    messages,
  };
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
