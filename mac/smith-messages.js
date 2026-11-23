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

if (typeof module !== 'undefined') {
  module.exports = { textFromTypedstream, messageText, appleDateToIso, handleKey, buildQuery, toMessages };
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
  const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`);

  const dryRun = argv.includes('--dry-run');
  const config = JSON.parse(readFile(`${dir}/config.json`) || 'null');
  if (!config || !config.hubUrl || !config.token || !Array.isArray(config.handles) || !config.handles.length) {
    return 'Missing or incomplete ~/.smith/config.json (run install.sh again).';
  }
  const state = JSON.parse(readFile(`${dir}/state.json`) || '{}');
  const db = `${home}/Library/Messages/chat.db`;
  const firstRun = !state.lastRowId;
  const since = firstRun ? Math.floor((Date.now() / 1000 - APPLE_EPOCH - BACKFILL_DAYS * 86400) * 1e9) : 0;

  let out;
  try {
    out = sh(`/usr/bin/sqlite3 -readonly -json ${q(db)} ${q(buildQuery(config.handles, state.lastRowId || 0, since))}`);
  } catch (e) {
    const msg = String(e);
    if (/authorization denied|unable to open|not permitted/i.test(msg)) {
      return 'Can\'t read Messages: give Full Disk Access to /usr/bin/osascript in System Settings → Privacy & Security → Full Disk Access.';
    }
    return `sqlite3 failed: ${msg}`;
  }
  const rows = out.trim() ? JSON.parse(out) : [];
  const messages = toMessages(rows);
  const lastRowId = rows.length ? Math.max(...rows.map((r) => Number(r.rowid))) : state.lastRowId || 0;

  if (dryRun) {
    return [`${messages.length} message(s) would be sent${firstRun ? ` (first run: last ${BACKFILL_DAYS} days)` : ''}:`]
      .concat(messages.slice(-20).map((m) => `  ${m.at} ${m.from === 'me' ? 'me  ' : 'them'}: ${m.text}`))
      .join('\n');
  }
  if (!messages.length) {
    if (lastRowId !== state.lastRowId) writeFile(`${dir}/state.json`, JSON.stringify({ lastRowId }));
    return 'Nothing new.';
  }

  const payload = JSON.stringify({ contact: config.contact || '', messages: messages.map(({ rowid, ...m }) => m) });
  writeFile(`${dir}/payload.json`, payload);
  writeFile(`${dir}/headers.txt`, `Authorization: Bearer ${config.token}\nContent-Type: application/json\n`);
  let status;
  try {
    status = sh(
      `/usr/bin/curl -sS -m 60 -o ${q(dir + '/response.json')} -w '%{http_code}' -X POST -H @${q(dir + '/headers.txt')} --data-binary @${q(dir + '/payload.json')} ${q(config.hubUrl.replace(/\/+$/, '') + '/messages')}`,
    ).trim();
  } catch (e) {
    log(`Couldn't reach the hub: ${e}`);
    return 'Hub unreachable; will retry next time.';
  } finally {
    sh(`rm -f ${q(dir + '/headers.txt')} ${q(dir + '/payload.json')}`);
  }
  if (status !== '200') {
    log(`Hub answered ${status}; will retry next time.`);
    return `Hub answered ${status}.`;
  }
  writeFile(`${dir}/state.json`, JSON.stringify({ lastRowId }));
  const res = JSON.parse(readFile(`${dir}/response.json`) || '{}');
  log(`Sent ${messages.length} message(s); ${res.followups ? res.followups.length : 0} open request(s).`);
  return `Sent ${messages.length} message(s).`;
}
