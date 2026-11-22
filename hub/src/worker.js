// Cloudflare Workers entry point.
// Secrets (set in the Cloudflare dashboard, never in code): ANTHROPIC_API_KEY, SMITH_TOKEN.
// Binding (wrangler.toml): SMITH_KV.
import Anthropic from '@anthropic-ai/sdk';
import { createApp } from './app.js';
import { kvStore } from './stores.js';
import { runJournal } from './journal.js';

// The names the user first gave the secrets in the dashboard are accepted too.
const secret = (env, ...names) => names.map((n) => env[n]).find((v) => typeof v === 'string' && v.trim()) ?? '';

export default {
  // Nightly (see [triggers] in wrangler.toml): write the journal from the day's conversations.
  async scheduled(event, env, ctx) {
    const apiKey = secret(env, 'ANTHROPIC_API_KEY', 'Anthropic-API-Key');
    if (!apiKey) return;
    const anthropic = new Anthropic({ apiKey: apiKey.trim() });
    ctx.waitUntil(runJournal(anthropic, kvStore(env.SMITH_KV)).then((r) => console.log('journal', JSON.stringify(r))));
  },

  async fetch(request, env) {
    // TEMPORARY: explore text-to-speech models with a fixed sentence. Removed after choosing a voice.
    const u = new URL(request.url);
    if (u.pathname === '/voice-test') {
      const model = u.searchParams.get('model') ?? '';
      if (!/^@cf\/deepgram\/aura[\w-]*$|^@cf\/myshell-ai\/melotts$/.test(model)) return new Response('bad model', { status: 400 });
      const input = { text: "Good evening. I'm Smith. You've arrived at home. A reminder: the package is by the front door." };
      const speaker = u.searchParams.get('speaker');
      if (speaker) input.speaker = speaker.slice(0, 40);
      try {
        const out = await env.AI.run(model, input, { returnRawResponse: true });
        return new Response(out.body, { headers: { 'Content-Type': out.headers.get('content-type') ?? 'application/octet-stream' } });
      } catch (e) {
        return new Response(JSON.stringify({ error: String(e?.message ?? e) }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      }
    }
    const apiKey = secret(env, 'ANTHROPIC_API_KEY', 'Anthropic-API-Key');
    const app = createApp({
      store: kvStore(env.SMITH_KV),
      token: secret(env, 'SMITH_TOKEN', 'Pass-Phrase').trim(),
      // On the public internet, never run unlocked: someone else could spend your Claude credit.
      requireToken: true,
      anthropic: apiKey ? new Anthropic({ apiKey: apiKey.trim() }) : null,
    });
    return app.handle(request);
  },
};
