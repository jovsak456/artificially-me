# Beatrix — notes for Claude sessions

Beatrix is the user's personal assistant project. The user develops it **from an iPhone** in short sessions, so:
keep replies short and plain, do the work end to end (tests, commit, push), and say clearly what they need to do on the phone.

## Name
The assistant is **Beatrix** ("Bee"), a British woman's voice; she was called Smith until 2026-11-23. User-visible text says Beatrix. Internal identifiers keep "smith" on purpose (bundle id `com.artificiallyme.smith`, hub URL `smith-hub…`, `hub/src/smith.js`, `mac/smith-messages.js`, `~/.smith`, KV keys): changing them would break the installed app, the Mac sync or stored data.

## Layout
- `phone/` — Beatrix for iPhone. Expo SDK 58 / React Native, TypeScript. Logic that can be pure lives in `phone/src/core.ts` and is unit-tested.
- `hub/` — Beatrix hub. Web-standard handler (`hub/src/app.js`) run by Cloudflare Workers (`src/worker.js`, the real deployment) and Node (`server.js`, local). Beatrix's prompt and Claude call: `hub/src/smith.js` (model `claude-sonnet-5-5`, chosen by the user for cost; don't change without asking).
- `mac/` — Mac script (JXA, run by launchd) that sends texts with one contact (Messages) and school email (Mail) to the hub; `node --test mac/test.js`. The repo is private, so the hub serves the installer: after changing anything in `mac/`, run `node hub/scripts/embed-mac.mjs` and redeploy the hub. Install command: `bash <(curl -fsSL https://smith-hub.smith-hub.workers.dev/mac/install.sh)`.
- `docs/ROADMAP.md` — milestones; tick items off when done.
- `docs/ARCHITECTURE.md` — the project map (parts, connectors, a flow chart per feature, endpoints, data, costs). **Update it in the same change whenever you add or change a part, endpoint, flow, store or service**, bump its "Last updated" line, then run `python3 docs/make-architecture-page.py` and republish `docs/architecture.html` to the user's artifact https://claude.ai/artifact/Xa46JqQDdwPxnS94bPFWKB (pass it as `url` from a new session; read it first). Check new diagrams render (Mermaid 11).

## Commands
```bash
cd phone && npm test && npm run typecheck      # run both before committing phone changes
cd hub && npm test
```
Expo's API is blocked for `npx expo install` version lookups in this environment; use `EXPO_OFFLINE=1 npx expo install <pkg>`.
Expo SDK 58 is newer than your training data: check installed type definitions in `node_modules` or https://docs.expo.dev/<page>.md (fetch with curl; the WebFetch tool can't reach it) before using an Expo API.

## Expo / EAS
- Project `@joshovsaks-team/location-reminders` (slug must stay `location-reminders`; the display name is Beatrix). Bundle id `com.artificiallyme.smith`.
- Auth: the Expo token is injected by the network proxy for `api.expo.dev`. Run eas with a placeholder: `EXPO_TOKEN=proxy-injected npx eas-cli@latest <command>`. The token is a robot user with the Developer role.
- `eas.json` profiles: `preview` (internal iPhone build, channel `preview`), `production`.
- JS-only changes → `EXPO_TOKEN=proxy-injected npx eas-cli@latest update --channel preview --environment preview --platform ios --message "..." --non-interactive`. The user gets it by closing and reopening Beatrix (sometimes twice). New native modules or app.json plugin changes → new build, and bump `expo.version` in app.json first (runtimeVersion follows the app version, which keeps updates from reaching builds that lack the native code).
- Push: APNs key F2W97WNVCR is stored on Expo and linked to the app's iOS credentials (done through Expo's GraphQL API, because `eas credentials` insists on an Apple ID login). Push tokens are registered via `getExpoPushTokenAsync`.
- iOS signing credentials (distribution cert + ad hoc profile for the user's iPhone) are stored on Expo; plain `eas build --platform ios --profile preview --non-interactive` works. The ASC API key file was deleted after setup; adding a new device needs a fresh key from the user (`EXPO_ASC_*` env vars) and `--refresh-ad-hoc-provisioning-profile`.

## Cloudflare (hub deployment)
- Live at https://smith-hub.smith-hub.workers.dev (allowed in this environment's network). `GET /health` shows `{ok, brain, voice, locked}`.
- Deploy: `cd hub && CLOUDFLARE_API_TOKEN=proxy-injected WRANGLER_SEND_METRICS=false npx wrangler@4.166.0 deploy` (token injected by the proxy for api.cloudflare.com; account and KV ids are in `wrangler.toml`).
- Workers AI is used through the `AI` binding (no token permission needed): Beatrix's voice is `@cf/deepgram/aura-2-en` (`src/voices.js`). The account can't use `@cf/deepgram/aura-2`.
- Crons: 09:00 UTC runs the journal (`src/journal.js`); every 5 minutes pushes due follow-ups (`src/push.js`, Expo push service, token stored by `POST /sync`). The Cloudflare token has Workers + KV permissions only (no D1).
- Secrets `ANTHROPIC_API_KEY` and `SMITH_TOKEN` are set by the user in the Cloudflare dashboard; never ask for them in chat. `keep_vars = true` keeps them across deploys.

## Cost
The user wants Beatrix cheap: hosting on free tiers, on-device speech. Ask before adding anything with a running cost.

## Git and pull requests
- Work on the session's `claude/...` branch. Open a pull request only when a feature is finished, and tell the user to merge it.
- The user merges quickly, sometimes before later commits land. Before saying "merge PR #N", check it's still open and contains everything (`git fetch origin master && git log origin/master..HEAD`). If it's already merged and the branch has more commits, open a new PR. Never force-push or reset the branch.

## Security and privacy: warn first
The user asked for this explicitly. **Before** asking them to grant a permission (Full Disk Access, contacts, location…), connect an account, share or upload a key, store data somewhere new, send data to a new service, or make something public, say in plain words: what it allows, who could misuse it, where the data goes and who sees it (including Anthropic/Cloudflare/Expo), and a narrower alternative if there is one. Don't wait to be asked. Prefer the narrowest option (e.g. a dedicated app instead of granting `osascript`).

## Rules
- Beatrix's voice must be original: never clone or imitate a real person's or actor's voice.
- Never ask the user to paste tokens or passwords into chat; use the secure credential form.
