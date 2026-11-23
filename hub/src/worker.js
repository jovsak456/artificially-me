// Cloudflare Workers entry point.
// Secrets (set in the Cloudflare dashboard, never in code): ANTHROPIC_API_KEY, SMITH_TOKEN.
// Binding (wrangler.toml): SMITH_KV.
import Anthropic from '@anthropic-ai/sdk';
import { createApp } from './app.js';
import { kvStore } from './stores.js';
import { runJournal } from './journal.js';
import { TTS_MODEL } from './voices.js';
import { pushDueFollowups } from './push.js';

const JOURNAL_CRON = '0 9 * * *';

// The names the user first gave the secrets in the dashboard are accepted too.
const secret = (env, ...names) => names.map((n) => env[n]).find((v) => typeof v === 'string' && v.trim()) ?? '';

export default {
  // Nightly (see [triggers] in wrangler.toml): write the journal from the day's conversations.
  async scheduled(event, env, ctx) {
    const store = kvStore(env.SMITH_KV);
    if (event.cron === JOURNAL_CRON) {
      const apiKey = secret(env, 'ANTHROPIC_API_KEY', 'Anthropic-API-Key');
      if (!apiKey) return;
      const anthropic = new Anthropic({ apiKey: apiKey.trim() });
      ctx.waitUntil(runJournal(anthropic, store).then((r) => console.log('journal', JSON.stringify(r))));
    } else {
      // Every few minutes: push requests from texts whose time has come.
      ctx.waitUntil(pushDueFollowups(store).then((n) => n && console.log('pushed', n)));
    }
  },

  async fetch(request, env) {
    const apiKey = secret(env, 'ANTHROPIC_API_KEY', 'Anthropic-API-Key');
    const app = createApp({
      store: kvStore(env.SMITH_KV),
      token: secret(env, 'SMITH_TOKEN', 'Pass-Phrase').trim(),
      // On the public internet, never run unlocked: someone else could spend your Claude credit.
      requireToken: true,
      anthropic: apiKey ? new Anthropic({ apiKey: apiKey.trim() }) : null,
      // Workers AI text-to-speech; on the free plan it stops (never bills) past the daily allowance.
      tts: env.AI ? (text, voice) => env.AI.run(TTS_MODEL, { text, speaker: voice }, { returnRawResponse: true }) : null,
    });
    return app.handle(request);
  },
};
