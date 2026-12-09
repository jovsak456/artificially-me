// Beatrix: send your texts with one person to your Beatrix hub.
//
// Runs on your Mac with tools macOS already has (osascript, sqlite3, curl). It reads the
// Messages database (~/Library/Messages/chat.db) for the 1-to-1 conversation with the
// people in ~/.smith/config.json, and sends new messages (theirs and yours) to the hub.
// It only reads: it never sends texts or changes anything in Messages.
//
//   osascript -l JavaScript ~/.smith/smith-messages.js            send new messages
//   osascript -l JavaScript ~/.smith/smith-messages.js --dry-run  show what would be sent
//
// install.sh sets it up to run every 5 minutes while the Mac is awake.

const APPLE_EPOCH = 978307200; // 2001-01-01 in Unix seconds
const BACKFILL_DAYS = 14;
const BATCH = 300;

// ---------------------------------------------------------------------------
// Pure helpers (also tested with Node in the repo)

/** Message text: the plain column if set, otherwise decoded from attributedBody (newer macOS). */
function messageText(row) {
  if (row.text && String(row.text).trim()) return String(row.text);
  return row.body ? textFromTypedstream(row.body) : '';
}

/**
 * Pull the string out of an NSAttributedString "typedstream" blob (given as hex), the way
 * newer macOS stores message text. The text follows the "NSString" class name as
 * 0x2B ('+'), a length (1 byte, or 0x81 + 2 bytes, or 0x82 + 4 bytes, little-endian), then UTF-8.
 */
function textFromTypedstream(hex) {
  const bytes = [];
  for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.substr(i, 2), 16));
  const marker = [0x4e, 0x53, 0x53, 0x74, 0x72, 0x69, 0x6e, 0x67]; // "NSString"
  let at = -1;
  for (let i = 0; i + marker.length <= bytes.length; i++) {
    if (marker.every((b, j) => bytes[i + j] === b)) {
      at = i + marker.length;
      break;
    }
  }
  if (at < 0) return '';
  let plus = -1;
  for (let i = at; i < Math.min(at + 12, bytes.length); i++) {
    if (bytes[i] === 0x2b) {
      plus = i;
      break;
    }
  }
  if (plus < 0) return '';
  let p = plus + 1;
  let len = bytes[p++];
  if (len === 0x81) {
    len = bytes[p] | (bytes[p + 1] << 8);
    p += 2;
  } else if (len === 0x82) {
    len = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24);
    p += 4;
  }
  return utf8Decode(bytes.slice(p, p + len));
}

function utf8Decode(b) {
  let out = '';
  for (let i = 0; i < b.length; ) {
    const c = b[i++];
    let cp;
    if (c < 0x80) cp = c;
    else if (c >> 5 === 0x6) cp = ((c & 0x1f) << 6) | (b[i++] & 0x3f);
    else if (c >> 4 === 0xe) cp = ((c & 0x0f) << 12) | ((b[i++] & 0x3f) << 6) | (b[i++] & 0x3f);
    else cp = ((c & 0x07) << 18) | ((b[i++] & 0x3f) << 12) | ((b[i++] & 0x3f) << 6) | (b[i++] & 0x3f);
    out += String.fromCodePoint(cp);
  }
  return out.replace(/￼/g, '').trim(); // drop attachment placeholders
}

/** Apple's message date (nanoseconds, or seconds on old macOS, since 2001) → ISO time. */
function appleDateToIso(d) {
  const n = Number(d);
  const seconds = n > 1e12 ? n / 1e9 : n;
  return new Date((seconds + APPLE_EPOCH) * 1000).toISOString();
}

/** Last 10 digits of a phone number, or the lower-cased email. */
function handleKey(h) {
  const s = String(h).trim().toLowerCase();
  if (s.includes('@')) return s;
  const digits = s.replace(/\D/g, '');
  return digits.slice(-10);
}

function sqlString(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

/** SQL for new messages in 1-to-1 chats with the configured handles. */
function buildQuery(handles, afterRowId, sinceAppleNs) {
  const keys = handles.map(handleKey).filter(Boolean);
  const emails = keys.filter((k) => k.includes('@')).map(sqlString);
  const phones = keys.filter((k) => !k.includes('@')).map(sqlString);
  const match = [
    emails.length ? `lower(h.id) IN (${emails.join(',')})` : '',
    phones.length
      ? `substr(replace(replace(replace(replace(replace(h.id,'+',''),'-',''),' ',''),'(',''),')',''), -10) IN (${phones.join(',')})`
      : '',
  ].filter(Boolean).join(' OR ');
  return `SELECT m.ROWID AS rowid, m.guid AS guid, m.text AS text, hex(m.attributedBody) AS body, m.is_from_me AS me, m.date AS date
FROM message m
JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
JOIN chat c ON c.ROWID = cmj.chat_id
JOIN chat_handle_join chj ON chj.chat_id = c.ROWID
JOIN handle h ON h.ROWID = chj.handle_id
WHERE (${match || '0'})
  AND c.style = 45
  AND m.associated_message_type = 0
  AND m.ROWID > ${Number(afterRowId) || 0}
  ${sinceAppleNs ? `AND m.date > ${sinceAppleNs}` : ''}
GROUP BY m.ROWID
ORDER BY m.ROWID
LIMIT ${BATCH};`;
}

/** Rows from sqlite3 -json → messages for the hub. */
function toMessages(rows) {
  return rows
    .map((r) => ({ id: r.guid, from: Number(r.me) === 1 ? 'me' : 'them', text: messageText(r), at: appleDateToIso(r.date), rowid: Number(r.rowid) }))
    .filter((m) => m.text);
}

// ---------------------------------------------------------------------------
// Email (Apple Mail's own index, "Envelope Index", read-only)

const MAIL_BACKFILL_DAYS = 3;
const MAIL_BATCH = 100;

/**
 * SQL for new inbox mail. `domain` (e.g. "simmons.edu") keeps only mail sent to that
 * address; empty = every account's inbox. Mail dates are Unix seconds.
 */
function buildMailQuery(afterRowId, sinceUnix, domain) {
  const d = String(domain || '').trim().toLowerCase().replace(/^.*@/, ''); // accept a full address too
  const toDomain = d
    ? `AND EXISTS (SELECT 1 FROM recipients r JOIN addresses ra ON ra.ROWID = r.address WHERE r.message = m.ROWID AND lower(ra.address) LIKE ${sqlString('%@' + d)})`
    : '';
  return `SELECT m.ROWID AS rowid, m.date_received AS date, s.subject AS subject, a.address AS address, a.comment AS name, su.summary AS summary
FROM messages m
LEFT JOIN subjects s ON s.ROWID = m.subject
LEFT JOIN addresses a ON a.ROWID = m.sender
LEFT JOIN summaries su ON su.ROWID = m.summary
LEFT JOIN mailboxes mb ON mb.ROWID = m.mailbox
WHERE m.ROWID > ${Number(afterRowId) || 0}
  AND m.deleted = 0
  AND lower(mb.url) LIKE '%inbox%'
  ${sinceUnix ? `AND m.date_received > ${Number(sinceUnix)}` : ''}
  ${toDomain}
ORDER BY m.ROWID
LIMIT ${MAIL_BATCH};`;
}

/** Rows from the mail index → emails for the hub. */
function toEmails(rows) {
  return rows.map((r) => ({
    id: `mail-${r.rowid}-${r.date}`,
    from: String(r.name || '').trim(),
    fromAddress: String(r.address || '').trim(),
    subject: String(r.subject || '').trim(),
    snippet: String(r.summary || '').trim().slice(0, 2000),
    at: new Date(Number(r.date) * 1000).toISOString(),
    rowid: Number(r.rowid),
  }));
}

if (typeof module !== 'undefined') {
  module.exports = { textFromTypedstream, messageText, appleDateToIso, handleKey, buildQuery, toMessages, buildMailQuery, toEmails };
}

// ---------------------------------------------------------------------------
// macOS side (osascript)

// eslint-disable-next-line no-unused-vars
function run(argv) {
  ObjC.import('Foundation');
  const app = Application.currentApplication();
  app.includeStandardAdditions = true;
  const home = ObjC.unwrap($.NSHomeDirectory());
  const dir = `${home}/.smith`;
  const sh = (cmd) => app.doShellScript(cmd, { alteringLineEndings: false });
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  const readFile = (path) => {
    const s = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);
    return s.isNil() ? null : ObjC.unwrap(s);
  };
  const writeFile = (path, text) => $(text).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null);
  // Runs as the "Beatrix Sync" app (no terminal), so it writes its own log file.
  const log = (msg) => {
    try {
      sh(`printf '%s\\n' ${q(`${new Date().toISOString()} ${msg}`)} >> ${q(dir + '/log.txt')}`);
    } catch {}
  };
  const denied = (msg) => /authorization denied|unable to open|not permitted|operation not permitted/i.test(msg);
  const FDA = "Can't read it: switch on Beatrix Sync in System Settings → Privacy & Security → Full Disk Access.";

  const dryRun = Array.isArray(argv) && argv.includes('--dry-run');
  const config = JSON.parse(readFile(`${dir}/config.json`) || 'null');
  if (!config || !config.hubUrl || !config.token) return 'Missing or incomplete ~/.smith/config.json (run install.sh again).';
  const state = JSON.parse(readFile(`${dir}/state.json`) || '{}');
  const saveState = () => writeFile(`${dir}/state.json`, JSON.stringify(state));

  /** POST a JSON body to the hub; returns the HTTP status as a string. */
  function post(path, payload) {
    writeFile(`${dir}/payload.json`, JSON.stringify(payload));
    writeFile(`${dir}/headers.txt`, `Authorization: Bearer ${config.token}\nContent-Type: application/json\n`);
    try {
      return sh(
        `/usr/bin/curl -sS -m 90 -o ${q(dir + '/response.json')} -w '%{http_code}' -X POST -H @${q(dir + '/headers.txt')} --data-binary @${q(dir + '/payload.json')} ${q(config.hubUrl.replace(/\/+$/, '') + path)}`,
      ).trim();
    } catch (e) {
      log(`Couldn't reach the hub: ${e}`);
      return 'unreachable';
    } finally {
      sh(`rm -f ${q(dir + '/headers.txt')} ${q(dir + '/payload.json')}`);
    }
  }

  /** Run a read-only query; [] on any error. */
  const query = (db, sql) => {
    try {
      const out = sh(`/usr/bin/sqlite3 -readonly -json ${q(db)} ${q(sql)}`);
      return out.trim() ? JSON.parse(out) : [];
    } catch {
      return [];
    }
  };
  const mask = (h) => (String(h).includes('@') ? String(h).replace(/^(.).*(@.*)$/, '$1…$2') : '…' + String(h).replace(/\D/g, '').slice(-4));

  // When nothing matches on a first run, explain why (stays in the local log only).
  function diagnoseTexts(db) {
    const total = query(db, 'SELECT count(*) AS n FROM message')[0]?.n ?? 0;
    const recent = query(db, `SELECT count(*) AS n FROM message WHERE date > ${Math.floor((Date.now() / 1000 - APPLE_EPOCH - BACKFILL_DAYS * 86400) * 1e9)}`)[0]?.n ?? 0;
    const wanted = config.handles.map(handleKey);
    const last4 = wanted.filter((k) => !k.includes('@')).map((k) => k.slice(-4));
    const handles = query(db, 'SELECT DISTINCT id FROM handle').map((r) => r.id);
    const exact = handles.filter((h) => wanted.includes(handleKey(h)));
    const similar = handles.filter((h) => !exact.includes(h) && last4.some((d) => String(h).replace(/\D/g, '').endsWith(d)));
    const allTime = exact.length
      ? query(db, buildQuery(config.handles, 0, 0).replace(/LIMIT \d+;$/, 'LIMIT 1000;')).length
      : 0;
    return `[Check: Messages on this Mac has ${total} messages (${recent} in the last ${BACKFILL_DAYS} days). Her number/email ${exact.length ? `found (${exact.map(mask).join(', ')}), ${allTime} one-to-one messages with her in total` : 'NOT found'}${similar.length ? `; similar: ${similar.map(mask).join(', ')}` : ''}. If recent is 0, turn on Messages in iCloud; if not found, check the number in ~/.smith/config.json.]`;
  }
  function diagnoseMail(index) {
    const since = Math.floor(Date.now() / 1000 - MAIL_BACKFILL_DAYS * 86400);
    const inbox = query(index, `SELECT count(*) AS n FROM messages m JOIN mailboxes mb ON mb.ROWID = m.mailbox WHERE lower(mb.url) LIKE '%inbox%' AND m.date_received > ${since}`)[0]?.n;
    const any = query(index, `SELECT count(*) AS n FROM messages m WHERE m.date_received > ${since}`)[0]?.n;
    const domains = query(index, `SELECT lower(substr(a.address, instr(a.address, '@') + 1)) AS d, count(*) AS n FROM recipients r JOIN addresses a ON a.ROWID = r.address JOIN messages m ON m.ROWID = r.message WHERE m.date_received > ${since} GROUP BY d ORDER BY n DESC LIMIT 5`)
      .map((r) => `${r.d} (${r.n})`).join(', ');
    const boxes = query(index, `SELECT DISTINCT substr(url, 1, instr(url, '://') + 2) AS scheme FROM mailboxes`).map((r) => r.scheme).join(' ');
    return `[Check: ${any ?? '?'} emails in the Mail index in the last ${MAIL_BACKFILL_DAYS} days, ${inbox ?? '?'} in an inbox; sent to: ${domains || 'none'}; account types: ${boxes || '?'}. Looking for mail to ${config.mailDomain || 'any address'}.]`;
  }

  // --- Texts with one person (Messages) ------------------------------------
  function syncTexts() {
    if (!Array.isArray(config.handles) || !config.handles.length) return 'Texts: not set up.';
    const db = `${home}/Library/Messages/chat.db`;
    const firstRun = !state.lastRowId;
    const since = firstRun ? Math.floor((Date.now() / 1000 - APPLE_EPOCH - BACKFILL_DAYS * 86400) * 1e9) : 0;
    let out;
    try {
      out = sh(`/usr/bin/sqlite3 -readonly -json ${q(db)} ${q(buildQuery(config.handles, state.lastRowId || 0, since))}`);
    } catch (e) {
      return denied(String(e)) ? `Texts: ${FDA}` : `Texts: sqlite3 failed: ${e}`;
    }
    const rows = out.trim() ? JSON.parse(out) : [];
    const messages = toMessages(rows);
    const lastRowId = rows.length ? Math.max(...rows.map((r) => Number(r.rowid))) : state.lastRowId || 0;
    if (dryRun) {
      return [`Texts: ${messages.length} would be sent${firstRun ? ` (first run: last ${BACKFILL_DAYS} days)` : ''}:`]
        .concat(messages.slice(-10).map((m) => `  ${m.at} ${m.from === 'me' ? 'me  ' : 'them'}: ${m.text}`))
        .join('\n');
    }
    if (!messages.length) {
      state.lastRowId = lastRowId;
      saveState();
      return firstRun ? `Texts: none found for the last ${BACKFILL_DAYS} days. ${diagnoseTexts(db)}` : 'Texts: nothing new.';
    }
    const status = post('/messages', { contact: config.contact || '', messages: messages.map(({ rowid, ...m }) => m) });
    if (status !== '200') return `Texts: hub answered ${status}; will retry.`;
    state.lastRowId = lastRowId;
    saveState();
    return `Texts: sent ${messages.length}.`;
  }

  // --- Email (Apple Mail) ---------------------------------------------------
  function syncMail() {
    if (!config.mail) return 'Email: not set up.';
    let index;
    try {
      index = sh(`ls -d ${q(home + '/Library/Mail')}/V*/MailData/'Envelope Index' 2>/dev/null | xargs -I{} stat -f '%m %N' {} 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2-`).trim();
    } catch (e) {
      return denied(String(e)) ? `Email: ${FDA}` : 'Email: Mail app data not found.';
    }
    if (!index) return 'Email: Mail app data not found (is your account added to the Mail app?).';
    const firstRun = !state.lastMailRowId;
    const since = firstRun ? Math.floor(Date.now() / 1000 - MAIL_BACKFILL_DAYS * 86400) : 0;
    let out;
    try {
      out = sh(`/usr/bin/sqlite3 -readonly -json ${q(index)} ${q(buildMailQuery(state.lastMailRowId || 0, since, config.mailDomain))}`);
    } catch (e) {
      return denied(String(e)) ? `Email: ${FDA}` : `Email: couldn't read the Mail index (${String(e).slice(0, 160)}).`;
    }
    const rows = out.trim() ? JSON.parse(out) : [];
    const emails = toEmails(rows);
    const lastMailRowId = rows.length ? Math.max(...rows.map((r) => Number(r.rowid))) : state.lastMailRowId || 0;
    if (dryRun) {
      return [`Email: ${emails.length} would be sent${firstRun ? ` (first run: last ${MAIL_BACKFILL_DAYS} days)` : ''}:`]
        .concat(emails.slice(-10).map((e) => `  ${e.at} ${e.from || e.fromAddress}: ${e.subject}`))
        .join('\n');
    }
    if (!emails.length) {
      state.lastMailRowId = lastMailRowId;
      saveState();
      return firstRun ? `Email: none found for the last ${MAIL_BACKFILL_DAYS} days. ${diagnoseMail(index)}` : 'Email: nothing new.';
    }
    const status = post('/email', { emails: emails.map(({ rowid, ...e }) => e) });
    if (status !== '200') return `Email: hub answered ${status}; will retry.`;
    state.lastMailRowId = lastMailRowId;
    saveState();
    return `Email: sent ${emails.length}.`;
  }

  const result = [syncTexts(), syncMail()].join(' ');
  if (!dryRun) log(result);
  return result;
}
