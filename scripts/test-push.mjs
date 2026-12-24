// Rule test for SplitEasy phone notifications: node scripts/test-push.mjs [baseUrl] (default: the dev server).
// Checks the server's encryption (RFC 8291) and signatures (RFC 8292) by decrypting and verifying them here,
// plus who gets notified (the mock records what it would send; the live server's queue isn't visible).
// Uses throwaway accounts, deleted at the end. Real delivery needs a real phone: use "Send a test" in the app.
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';

const B = process.argv[2] || 'http://localhost:5174', A = '/api/auth.php', S = '/spliteasy/api/index.php';
const dev = B.includes('localhost');
function client() {
  let c = '';
  return async (u, b) => {
    const r = await fetch(B + u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', cookie: c }, body: JSON.stringify(b) });
    const s = r.headers.get('set-cookie');
    if (s) c = s.split(';')[0];
    const t = await r.text();
    try { return [r.status, JSON.parse(t)]; } catch { return [r.status, t.slice(0, 300)]; }
  };
}
let fails = 0;
const ok = (label, cond, extra = '') => { if (!cond) fails++; console.log(cond ? 'PASS' : 'FAIL', label, cond ? '' : extra); };
const e = (r) => r[0] + ' ' + (r[1].error ?? 'ok');

/** A pretend browser: its own keys, as PushManager.subscribe() would make. */
function device(name) {
  const ecdh = createECDH('prime256v1');
  const pub = ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, pub, auth, endpoint: `https://fcm.googleapis.com/fcm/send/test-${name}-${randomBytes(6).toString('hex')}`, keys: { p256dh: pub.toString('base64url'), auth: auth.toString('base64url') } };
}
/** RFC 8291 decryption, written from the spec independently of the server code. */
function decrypt(dev, body) {
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20], as = body.subarray(21, 21 + idlen), data = body.subarray(21 + idlen);
  const secret = dev.ecdh.computeSecret(as);
  const prk = Buffer.from(hkdfSync('sha256', secret, dev.auth, Buffer.concat([Buffer.from('WebPush: info\0'), dev.pub, as]), 32));
  const cek = Buffer.from(hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  if (rs !== 4096 || idlen !== 65) throw new Error('bad header');
  return plain.subarray(0, plain.lastIndexOf(2)).toString();
}

const pw = 'T' + crypto.randomUUID(), o = client(), m = client(), x = client(), d = `${Date.now().toString(36)}@deploytest.spliteasy.test` // new emails each run, so a crashed run can't block the next;
for (const [c, n] of [[o, 'pushowner'], [m, 'pushmate'], [x, 'pushoutsider']]) await c(A, { action: 'signup', name: n, email: n + d, password: pw });
const id = (await o(S, { action: 'create_group', name: 'Push test', currency: 'INR', guests: ['Guest'] }))[1].groupId;
let g = (await o(S, { action: 'group', id }))[1];
await m(S, { action: 'join', token: g.group.inviteToken });
const C = (c, b) => c(S, { groupId: id, ...b }), G = async (c = o) => (await c(S, { action: 'group', id }))[1];
g = await G();
const [me, guest, mate] = g.members.map((x) => x.id);

// encryption + signature
const probe = device('probe');
let r = await o(S, { action: 'push_selftest', ...probe.keys });
let text = '';
try { text = decrypt(probe, Buffer.from(r[1].body, 'base64url')); } catch (err) { text = 'ERR ' + err.message; }
ok('server encryption decrypts (RFC 8291)', text === 'SplitEasy push self-test ✓', text);
const auth = r[1].authorization ?? '';
const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(auth) ?? [];
const cfg = (await o(S, { action: 'push_config' }))[1];
let sigOk = false, claims = {};
try {
  const [h, c, s] = jwt.split('.');
  claims = JSON.parse(Buffer.from(c, 'base64url'));
  const raw = Buffer.from(k, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  sigOk = verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
} catch (err) { claims = { err: err.message }; }
ok('VAPID signature verifies (RFC 8292)', sigOk && claims.aud === 'https://selftest.invalid' && claims.exp > Date.now() / 1000 && claims.sub.startsWith('mailto:'), JSON.stringify(claims));
ok('public key matches push_config', k === cfg.key && Buffer.from(cfg.key, 'base64url').length === 65);
ok('default kinds', cfg.kinds.join() === 'money,tags,remind,tickets' && cfg.thisDevice === false, JSON.stringify(cfg));

// subscribing
const md = device('mate'), od = device('owner');
ok('bad endpoint host', (await m(S, { action: 'push_subscribe', endpoint: 'https://evil.example.com/x', keys: md.keys }))[0] === 400);
ok('http endpoint', (await m(S, { action: 'push_subscribe', endpoint: 'http://fcm.googleapis.com/x', keys: md.keys }))[0] === 400);
ok('look-alike host', (await m(S, { action: 'push_subscribe', endpoint: 'https://fcm.googleapis.com.evil.io/x', keys: md.keys }))[0] === 400);
ok('bad keys', (await m(S, { action: 'push_subscribe', endpoint: md.endpoint, keys: { p256dh: 'abc', auth: md.keys.auth } }))[0] === 400);
ok('point not on curve', (await m(S, { action: 'push_subscribe', endpoint: md.endpoint, keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url'), auth: md.keys.auth } }))[0] === 400);
r = await m(S, { action: 'push_subscribe', endpoint: md.endpoint, keys: md.keys, tz: 'Asia/Kolkata' });
ok('mate subscribes', r[0] === 200, e(r));
r = await o(S, { action: 'push_subscribe', endpoint: od.endpoint, keys: od.keys, tz: 'Not/AZone' });
ok('owner subscribes (bad tz ignored)', r[0] === 200, e(r));
ok('thisDevice', (await m(S, { action: 'push_config', endpoint: md.endpoint }))[1].thisDevice === true);
ok('outsider has no test target', (await x(S, { action: 'push_test' }))[0] === 400);
g = await G();
ok('canNudge', g.members.find((x) => x.id === mate).canNudge === true && g.members.find((x) => x.id === guest).canNudge === false, JSON.stringify(g.members));

// triggers
const log = async (c) => (dev ? (await c(S, { action: 'dev_push_log' }))[1].log : null);
const everyone = [me, guest, mate].map((m) => ({ m, w: 1 }));
r = await C(o, { action: 'save_expense', desc: 'Dinner', currency: 'INR', amount: 300000, date: '2026-10-02', splitType: 'equal', payers: [{ m: me, a: 300000 }], split: everyone });
await C(o, { action: 'save_expense', desc: 'Only me and guest', currency: 'INR', amount: 1000, date: '2026-10-02', splitType: 'equal', payers: [{ m: me, a: 1000 }], split: [{ m: me, w: 1 }, { m: guest, w: 1 }] });
await C(m, { action: 'save_payment', from: mate, to: me, currency: 'INR', amount: 50000, date: '2026-10-03' });
ok('expense + payment saved', r[0] === 200);
if (dev) {
  const ml = await log(m), ol = await log(o);
  ok('mate told about Dinner with share', ml.length === 1 && ml[0].kind === 'money' && ml[0].payload.body === 'pushowner added “Dinner” ₹3,000.00 · your share ₹1,000.00' && ml[0].payload.title === '👥 Push test', JSON.stringify(ml));
  ok('owner told about payment, not own expenses', ol.length === 1 && ol[0].payload.body === 'pushmate paid you ₹500.00', JSON.stringify(ol));
}
// muting, prefs, tags, polls, items
await C(m, { action: 'mute_group', muted: true });
g = await G(m);
ok('muted flag', g.group.muted === true && (await G()).members.find((x) => x.id === mate).canNudge === false);
await C(o, { action: 'save_expense', desc: 'While muted', currency: 'INR', amount: 3000, date: '2026-10-02', splitType: 'equal', payers: [{ m: me, a: 3000 }], split: everyone });
await C(m, { action: 'mute_group', muted: false });
if (dev) ok('muted group sends nothing', (await log(m)).length === 1);
r = await m(S, { action: 'push_prefs', kinds: ['tags', 'polls', 'bogus'] });
ok('prefs saved', r[0] === 200 && r[1].kinds.join() === 'tags,polls', e(r));
await C(o, { action: 'save_expense', desc: 'Money off', currency: 'INR', amount: 3000, date: '2026-10-02', splitType: 'equal', payers: [{ m: me, a: 3000 }], split: everyone });
await C(o, { action: 'save_note', body: 'Hey @pushmate bring the tickets', mentions: [mate, guest] });
await C(o, { action: 'trip_settings', features: ['polls', 'checklist'] });
await C(o, { action: 'create_poll', question: 'Beach or hills?', options: ['Beach', 'Hills'] });
await C(o, { action: 'save_item', text: 'Sunscreen', kind: 'pack', assignee: mate });
if (dev) {
  const ml = (await log(m)).slice(1);
  ok('tags + polls only (money and items off)', ml.map((x) => x.kind).join() === 'tags,polls' && ml[0].payload.body.startsWith('pushowner tagged you in a note: “Hey @pushmate') && ml[0].payload.url.includes('tab=notes&note='), JSON.stringify(ml.map((x) => [x.kind, x.payload.body])));
}
await m(S, { action: 'push_prefs', kinds: ['money', 'tags', 'remind', 'tickets', 'items'] });
await C(o, { action: 'save_item', text: 'Hat', kind: 'pack', assignee: mate });
if (dev) ok('items when on', (await log(m)).at(-1).payload.body === 'pushowner put “Hat” on the checklist for you');

// reminders
ok('remind self', (await C(o, { action: 'remind', to: me, currency: 'INR', amount: 100 }))[0] === 400);
ok('remind outsider', (await C(x, { action: 'remind', to: mate, currency: 'INR', amount: 100 }))[0] === 404);
r = await C(o, { action: 'remind', to: guest, currency: 'INR', amount: 100000 });
ok('remind guest → not sent (WhatsApp instead)', r[0] === 200 && r[1].sent === false, e(r));
// On the live server the fake devices above really get sent to, Google rejects them and the server drops
// them (as it should for a dead device), so add the mate's device again first.
await m(S, { action: 'push_subscribe', endpoint: md.endpoint + 'b', keys: md.keys, tz: 'Asia/Kolkata' });
r = await C(o, { action: 'remind', to: mate, currency: 'INR', amount: 100000 });
ok('remind mate → sent', r[0] === 200 && r[1].sent === true, e(r));
ok('remind again soon → 429', (await C(o, { action: 'remind', to: mate, currency: 'INR', amount: 100000 }))[0] === 429);
if (dev) ok('remind text', (await log(m)).at(-1).payload.body === 'pushowner sent a friendly reminder: you owe them ₹1,000.00. Tap to settle up.');

// 8 AM tickets (dev can run the job now; live runs from cron)
if (dev) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  await C(o, { action: 'trip_settings', features: ['docs'] });
  const pdf = Buffer.from('%PDF-1.4\n%%EOF').toString('base64');
  await C(o, { action: 'save_doc', title: 'Flight', kind: 'flight', from: today, time: '06:30', file: { data: pdf } });
  await C(o, { action: 'save_doc', title: 'Secret', kind: 'other', from: today, private: true, file: { data: pdf } });
  await C(o, { action: 'save_doc', title: 'Hotel', kind: 'stay', from: today, to: today, file: { data: pdf } });
  await m(S, { action: 'dev_push_morning' });
  await m(S, { action: 'dev_push_morning' }); // once a day only
  const t = (await log(m)).filter((x) => x.kind === 'tickets');
  ok('morning tickets (no private of others, once per device)', t.length === 2 && t[0].endpoint !== t[1].endpoint && t[0].payload.body === 'Flight (06:30), Hotel' && t[0].payload.title === '🎫 Needed today · 👥 Push test', JSON.stringify(t));
}

// unsubscribing
await m(S, { action: 'push_unsubscribe', endpoint: md.endpoint });
await m(S, { action: 'push_unsubscribe', endpoint: md.endpoint + 'b' });
ok('unsubscribed', (await m(S, { action: 'push_config', endpoint: md.endpoint }))[1].thisDevice === false && (await G()).members.find((x) => x.id === mate).canNudge === false);
ok('test needs a device', (await m(S, { action: 'push_test' }))[0] === 400);

for (const c of [m, o, x]) console.log('cleanup', (await c(A, { action: 'delete_account', confirm: 'DELETE', password: pw }))[1].ok);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
