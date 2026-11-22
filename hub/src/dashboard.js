// Small dashboard served at "/". Signals are private, so it asks for the hub token once
// and keeps it in this browser only.
export const DASHBOARD = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Smith Hub</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --text:#101828; --muted:#667085; --line:#e4e7ec; --leave:#b54708; --arrive:#067647; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0c111d; --card:#161b26; --text:#f5f5f6; --muted:#94969c; --line:#333741; --leave:#fdb022; --arrive:#47cd89; } }
  body { margin:0; font:15px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--text); }
  main { max-width:720px; margin:0 auto; padding:24px 16px; }
  h1 { font-size:22px; margin:0 0 4px; } h2 { font-size:17px; margin:24px 0 0; }
  .muted { color:var(--muted); font-size:13px; }
  button, input { font:inherit; padding:6px 12px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--text); }
  button { cursor:pointer; }
  ul { list-style:none; padding:0; margin:16px 0; }
  li { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:12px 14px; margin-bottom:8px; }
  .ev { font-weight:600; } .leaving { color:var(--leave); } .arrived { color:var(--arrive); }
  [hidden] { display:none !important; }
  form { display:flex; gap:8px; margin:16px 0; } input { flex:1; min-width:0; }
</style></head>
<body><main>
  <h1>Smith hub</h1>
  <p class="muted"><span id="status">…</span> <button id="notify" hidden>Enable notifications</button> <button id="forget" hidden>Forget token</button></p>
  <form id="login" hidden><input id="token" type="password" placeholder="Hub token" autocomplete="current-password"><button>Unlock</button></form>
  <h2>What Smith remembers</h2>
  <ul id="notes"></ul>
  <p id="noNotes" class="muted" hidden>Nothing yet. Tell Smith something like “remember that I’m vegetarian”. To remove a note, ask Smith to forget it.</p>
  <h2>Location signals</h2>
  <ul id="list"></ul>
  <p id="empty" class="muted" hidden>No signals yet. Use “Test hub connection” in Smith’s settings.</p>
</main>
<script>
  const $ = (id) => document.getElementById(id);
  const label = { leaving: 'is leaving', arrived: 'arrived at' };
  let token = ''; try { token = localStorage.getItem('smithToken') || ''; } catch {}
  let seen = new Set(), first = true;
  function render(s) {
    const li = document.createElement('li');
    const ev = document.createElement('div'); ev.className = 'ev ' + s.event;
    ev.textContent = (s.device || 'Phone') + ' ' + (label[s.event] || s.event) + ' ' + s.place.name;
    const meta = document.createElement('div'); meta.className = 'muted'; meta.textContent = new Date(s.timestamp).toLocaleString();
    li.append(ev, meta);
    if (s.task) { const t = document.createElement('div'); t.textContent = 'Task: ' + s.task; li.append(t); }
    return li;
  }
  async function poll() {
    const headers = token ? { Authorization: 'Bearer ' + token } : {};
    let r;
    try { r = await fetch('signals', { headers }); } catch { $('status').textContent = 'Offline, retrying…'; return; }
    if (r.status === 401) { $('status').textContent = 'Locked'; $('login').hidden = false; $('forget').hidden = true; return; }
    $('login').hidden = true; $('forget').hidden = !token; $('status').textContent = 'Live';
    const list = await r.json();
    $('empty').hidden = list.length > 0;
    try {
      const notes = await (await fetch('notes', { headers })).json();
      $('noNotes').hidden = notes.length > 0;
      $('notes').replaceChildren(...notes.map((n) => {
        const li = document.createElement('li');
        const t = document.createElement('div'); t.textContent = n.text;
        const m = document.createElement('div'); m.className = 'muted'; m.textContent = 'Since ' + new Date(n.at).toLocaleDateString();
        li.append(t, m); return li;
      }));
    } catch {}
    for (const s of [...list].reverse()) {
      const key = s.id || s.timestamp + s.event;
      if (seen.has(key)) continue;
      seen.add(key);
      $('list').prepend(render(s));
      if (!first && window.Notification && Notification.permission === 'granted')
        new Notification((s.device || 'Phone') + ' ' + (label[s.event] || s.event) + ' ' + s.place.name, { body: s.task || '' });
    }
    first = false;
  }
  $('login').onsubmit = (e) => { e.preventDefault(); token = $('token').value.trim(); try { localStorage.setItem('smithToken', token); } catch {} poll(); };
  $('forget').onclick = () => { token = ''; try { localStorage.removeItem('smithToken'); } catch {} location.reload(); };
  if (window.Notification && Notification.permission !== 'granted') $('notify').hidden = false;
  $('notify').onclick = () => Notification.requestPermission().then((p) => { if (p === 'granted') $('notify').hidden = true; });
  poll(); setInterval(poll, 5000);
</script></body></html>`;
