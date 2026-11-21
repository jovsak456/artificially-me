// Cloudflare Workers entry point.
// Secrets (set in the Cloudflare dashboard, never in code): ANTHROPIC_API_KEY, SMITH_TOKEN.
// Binding (wrangler.toml): SMITH_KV.
import Anthropic from '@anthropic-ai/sdk';
import { createApp } from './app.js';
import { kvStore } from './stores.js';

export default {
  async fetch(request, env) {
    const app = createApp({
      store: kvStore(env.SMITH_KV),
      token: env.SMITH_TOKEN ?? '',
      // On the public internet, never run unlocked: someone else could spend your Claude credit.
      requireToken: true,
      anthropic: env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }) : null,
    });
    return app.handle(request);
  },
};
