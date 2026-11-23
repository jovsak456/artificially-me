// Small web page served at "/": Beatrix's memory (browse, search, delete, export) and location
// signals. Everything here is private, so it asks for the hub token once and keeps it in this
// browser only.
export const DASHBOARD = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Beatrix Hub</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --text:#101828; --muted:#667085; --line:#e4e7ec; --leave:#b54708; --arrive:#067647; --accent:#1570ef; --danger:#d92d20; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0c111d; --card:#161b26; --text:#f5f5f6; --muted:#94969c; --line:#333741; --leave:#fdb022; --arrive:#47cd89; --accent:#53b1fd; --danger:#f97066; } }
  [hidden] { display:none !important; }
  body { margin:0; font:15px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--text); }
  main { max-width:720px; margin:0 auto; padding:24px 16px 48px; }
  h1 { font-size:22px; margin:0 0 4px; } h2 { font-size:17px; margin:24px 0 8px; }
  .muted { color:var(--muted); font-size:13px; }
  button, input { font:inherit; padding:6px 12px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--text); }
  button { cursor:pointer; }
  ul { list-style:none; padding:0; margin:8px 0; }
  li { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:12px 14px; margin-bottom:8px; display:flex; gap:12px; align-items:flex-start; }
  li > div { flex:1; min-width:0; overflow-wrap:anywhere; }
  .del { color:var(--danger); border:none; background:none; padding:2px 4px; font-size:13px; }
  .ev { font-weight:600; } .leaving { color:var(--leave); } .arrived { color:var(--arrive); }
  .row { display:flex; gap:8px; margin:8px 0; flex-wrap:wrap; } .row input { flex:1; min-width:0; }
  .tabs button[aria-pressed="true"] { border-color:var(--accent); color:var(--accent); font-weight:600; }
</style></head>
<body><main>
  <h1>Beatrix hub</h1>
  <p class="muted"><span id="status">…</span> <button id="notify" hidden>Enable notifications</button> <button id="forget" hidden>Forget token</button></p>
  <form id="login" class="row" hidden><input id="token" type="password" placeholder="Hub token (your passphrase)" autocomplete="current-password"><button>Unlock</button></form>

  <section id="app" hidden>
    <h2>What Beatrix remembers</h2>
    <div class="row tabs">
      <button data-kind="core" aria-pressed="true">Profile</button>
      <button data-kind="note" aria-pressed="false">Notes</button>
      <button data-kind="journal" aria-pressed="false">Journal</button>
    </div>
    <form id="searchForm" class="row"><input id="q" type="search" placeholder="Search notes and journal"><button>Search</button></form>
    <ul id="memories"></ul>
    <p id="noMemories" class="muted" hidden></p>
    <div class="row">
      <button id="export">Export everything</button>
      <button id="journal">Write today's journal now</button>
    </div>
    <p id="journalStatus" class="muted"></p>

    <h2>Location signals</h2>
    <ul id="list"></ul>
    <p id="empty" class="muted" hidden>No signals yet. Use “Test hub connection” in Beatrix’s settings.</p>
  </section>
</main>
<script>
  const $ = (id) => document.getElementById(id);
  const label = { leaving: 'is leaving', arrived: 'arrived at' };
  const emptyText = {
    core: 'Nothing yet. Tell Beatrix something like “remember that I’m vegetarian”.',
    note: 'No long-term notes yet.',
    journal: 'No journal entries yet. Beatrix writes one each night from the day’s conversations.',
  };
  let token = ''; try { token = localStorage.getItem('smithToken') || ''; } catch {}
  let kind = 'core', query = '', memories = [];
  const seen = new Set(); let first = true;
  const headers = () => (token ? { Authorization: 'Bearer ' + token } : {});

  function item(main, meta, onDelete) {
    const li = document.createElement('li');
    const d = document.createElement('div');
    d.append(main);
    if (meta) { const m = document.createElement('div'); m.className = 'muted'; m.textContent = meta; d.append(m); }
    li.append(d);
    if (onDelete) { const b = document.createElement('button'); b.className = 'del'; b.textContent = 'Delete'; b.onclick = onDelete; li.append(b); }
    return li;
  }

  function renderMemories() {
    const shown = query ? memories : memories.filter((m) => m.kind === kind).reverse();
    $('memories').replaceChildren(...shown.map((m) => {
      const t = document.createElement('div'); t.textContent = m.text;
      const meta = (query ? m.kind + ' · ' : '') + new Date(m.at).toLocaleDateString();
      return item(t, meta, async () => {
        if (!confirm('Delete this memory?\\n\\n' + m.text)) return;
        await fetch('memories/delete', { method: 'POST', headers: headers(), body: JSON.stringify({ id: m.id }) });
        loadMemories();
      });
    }));
    $('noMemories').hidden = shown.length > 0;
    $('noMemories').textContent = query ? 'Nothing matches “' + query + '”.' : emptyText[kind];
  }

  async function loadMemories() {
    const r = await fetch('memories' + (query ? '?q=' + encodeURIComponent(query) : ''), { headers: headers() });
    if (r.ok) { memories = await r.json(); renderMemories(); }
  }

  function renderSignal(s) {
    const ev = document.createElement('div'); ev.className = 'ev ' + s.event;
    ev.textContent = (s.device || 'Phone') + ' ' + (label[s.event] || s.event) + ' ' + s.place.name;
    const li = item(ev, new Date(s.timestamp).toLocaleString() + (s.task ? ' · Task: ' + s.task : ''));
    return li;
  }

  async function poll() {
    let r;
    try { r = await fetch('signals', { headers: headers() }); } catch { $('status').textContent = 'Offline, retrying…'; return; }
    if (r.status === 401) { $('status').textContent = 'Locked'; $('login').hidden = false; $('app').hidden = true; $('forget').hidden = true; return; }
    const wasLocked = $('app').hidden;
    $('login').hidden = true; $('app').hidden = false; $('forget').hidden = !token; $('status').textContent = 'Live';
    if (wasLocked) loadMemories();
    const list = await r.json();
    $('empty').hidden = list.length > 0;
    for (const s of [...list].reverse()) {
      const key = s.id || s.timestamp + s.event;
      if (seen.has(key)) continue;
      seen.add(key);
      $('list').prepend(renderSignal(s));
      if (!first && window.Notification && Notification.permission === 'granted')
        new Notification((s.device || 'Phone') + ' ' + (label[s.event] || s.event) + ' ' + s.place.name, { body: s.task || '' });
    }
    first = false;
  }

  document.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => {
    kind = b.dataset.kind; query = ''; $('q').value = '';
    document.querySelectorAll('.tabs button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    loadMemories();
  });
  $('searchForm').onsubmit = (e) => { e.preventDefault(); query = $('q').value.trim(); loadMemories(); };
  $('export').onclick = async () => {
    const r = await fetch('memories', { headers: headers() });
    const blob = new Blob([JSON.stringify(await r.json(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'smith-memories.json'; a.click();
  };
  $('journal').onclick = async () => {
    $('journalStatus').textContent = 'Writing…';
    const r = await fetch('journal/run', { method: 'POST', headers: headers() });
    const out = await r.json().catch(() => ({}));
    $('journalStatus').textContent = out.skipped ? 'Nothing new to write about since the last entry.'
      : r.ok ? 'Done. ' + (out.added ? out.added + ' new memor' + (out.added === 1 ? 'y' : 'ies') + ' saved.' : '') : 'Something went wrong (' + (out.error || r.status) + ').';
    loadMemories();
  };
  $('login').onsubmit = (e) => { e.preventDefault(); token = $('token').value.trim(); try { localStorage.setItem('smithToken', token); } catch {} poll(); };
  $('forget').onclick = () => { token = ''; try { localStorage.removeItem('smithToken'); } catch {} location.reload(); };
  if (window.Notification && Notification.permission !== 'granted') $('notify').hidden = false;
  $('notify').onclick = () => Notification.requestPermission().then((p) => { if (p === 'granted') $('notify').hidden = true; });
  poll(); setInterval(poll, 5000);
</script></body></html>`;
