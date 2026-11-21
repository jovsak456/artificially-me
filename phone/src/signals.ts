import { hubEndpoint, pruneOutbox, type Settings, type SignalPayload } from './core';
import { appendLog, loadOutbox, saveOutbox } from './storage';

const TIMEOUT_MS = 10_000;

/** POST one signal to the configured webhook. Resolves true on any 2xx. */
export async function postSignal(signal: SignalPayload, settings: Settings): Promise<boolean> {
  const url = hubEndpoint(settings, '/signal');
  if (!url) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.authToken.trim()) headers.Authorization = `Bearer ${settings.authToken.trim()}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(signal),
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send a signal; if delivery fails (no signal in a tunnel, server down) keep it
 * in the outbox so the next geofence event or app launch retries it.
 */
export async function sendOrQueue(signal: SignalPayload, settings: Settings): Promise<boolean> {
  const ok = await postSignal(signal, settings);
  if (ok) {
    await appendLog(`Sent "${signal.event}" signal for ${signal.place.name}`);
  } else {
    const outbox = await loadOutbox();
    outbox.push(signal);
    await saveOutbox(pruneOutbox(outbox, Date.now()));
    await appendLog(`Could not send "${signal.event}" signal for ${signal.place.name}; will retry`);
  }
  return ok;
}

/** Retry everything in the outbox, oldest first. Returns how many were delivered. */
export async function flushOutbox(settings: Settings): Promise<number> {
  const outbox = pruneOutbox(await loadOutbox(), Date.now());
  if (outbox.length === 0 || !hubEndpoint(settings, '/signal')) {
    await saveOutbox(outbox);
    return 0;
  }
  const remaining: SignalPayload[] = [];
  let sent = 0;
  for (const s of outbox) {
    if (await postSignal(s, settings)) sent++;
    else remaining.push(s);
  }
  await saveOutbox(remaining);
  if (sent) await appendLog(`Delivered ${sent} queued signal(s)`);
  return sent;
}
