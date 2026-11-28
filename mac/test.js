// Tests for the parts of smith-messages.js that don't need macOS: node --test mac/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { textFromTypedstream, messageText, appleDateToIso, handleKey, buildQuery, toMessages, buildMailQuery, toEmails } = require('./smith-messages.js');

/** Build a minimal typedstream blob like the ones in chat.db. */
function blob(text) {
  const utf8 = [...Buffer.from(text, 'utf8')];
  let len;
  if (utf8.length < 0x80) len = [utf8.length];
  else len = [0x81, utf8.length & 0xff, utf8.length >> 8];
  const head = [...Buffer.from('\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString\x01\x94\x84\x01', 'latin1')];
  return Buffer.from([...head, 0x2b, ...len, ...utf8, 0x86, 0x84]).toString('hex').toUpperCase();
}

test('decodes message text from attributedBody', () => {
  assert.equal(textFromTypedstream(blob('Can you grab milk?')), 'Can you grab milk?');
  assert.equal(textFromTypedstream(blob('Café 🙂 ' + 'x'.repeat(200))), 'Café 🙂 ' + 'x'.repeat(200));
  assert.equal(textFromTypedstream('00FF'), '');
  assert.equal(messageText({ text: 'plain', body: blob('ignored') }), 'plain');
  assert.equal(messageText({ text: null, body: blob('from body') }), 'from body');
});

test('dates, handles and the query', () => {
  assert.equal(appleDateToIso('785000000000000000'), new Date((785000000 + 978307200) * 1000).toISOString());
  assert.equal(appleDateToIso(785000000), appleDateToIso('785000000000000000'));
  assert.equal(handleKey('+1 (555) 123-4567'), '5551234567');
  assert.equal(handleKey(' Sam@iCloud.com '), 'sam@icloud.com');
  const sql = buildQuery(['+1 555 123 4567', "o'brien@example.com"], 42, 0);
  assert.match(sql, /IN \('5551234567'\)/);
  assert.match(sql, /lower\(h\.id\) IN \('o''brien@example\.com'\)/);
  assert.match(sql, /m\.ROWID > 42/);
  assert.match(sql, /c\.style = 45/);
  assert.doesNotMatch(sql, /m\.date >/);
  assert.match(buildQuery(['5551234567'], 0, 123), /m\.date > 123/);
});

test('rows become messages for the hub', () => {
  const rows = [
    { rowid: 1, guid: 'g1', text: null, body: blob('On my way?'), me: 0, date: 785000000000000000 },
    { rowid: 2, guid: 'g2', text: 'Yes', body: null, me: 1, date: 785000060000000000 },
    { rowid: 3, guid: 'g3', text: null, body: null, me: 0, date: 785000070000000000 },
  ];
  assert.deepEqual(toMessages(rows).map((m) => [m.id, m.from, m.text]), [['g1', 'them', 'On my way?'], ['g2', 'me', 'Yes']]);
});

test('mail: query keeps inbox mail to the school address, rows become emails', () => {
  const sql = buildMailQuery(7, 1795000000, '@Simmons.edu');
  assert.match(sql, /m\.ROWID > 7/);
  assert.match(sql, /m\.date_received > 1795000000/);
  assert.match(sql, /LIKE '%@simmons\.edu'/);
  assert.match(sql, /lower\(mb\.url\) LIKE '%inbox%'/);
  assert.doesNotMatch(buildMailQuery(0, 0, ''), /recipients/);
  const e = toEmails([{ rowid: 9, date: 1795000100, subject: 'Essay deadline', address: 'lee@simmons.edu', name: 'Professor Lee', summary: 'Submit by Friday' }]);
  assert.deepEqual(e[0], { id: 'mail-9-1795000100', from: 'Professor Lee', fromAddress: 'lee@simmons.edu', subject: 'Essay deadline', snippet: 'Submit by Friday', at: new Date(1795000100000).toISOString(), rowid: 9 });
});
