// Rule test for the optional WhatsApp number and "@all" tags: node scripts/test-whatsapp.mjs [baseUrl]
// Throwaway accounts (new emails each run), deleted at the end.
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
const pw = 'T' + crypto.randomUUID(), d = `${Date.now().toString(36)}@deploytest.spliteasy.test`;
const o = client(), m = client(), x = client(), made = [];

let r = await o(A, { action: 'signup', name: 'waowner', email: 'waowner' + d, password: pw, whatsapp: '12345' });
ok('bad number refused at sign-up', r[0] === 400 && /WhatsApp/.test(r[1].error), e(r));
r = await o(A, { action: 'signup', name: 'waowner', email: 'waowner' + d, password: pw, whatsapp: '098765 43210' });
made.push(o);
ok('Indian mobile gets +91, no pop-up', r[0] === 200 && r[1].user.whatsapp === '+919876543210' && r[1].user.askWhatsapp === false, JSON.stringify(r[1]));
r = await m(A, { action: 'signup', name: 'wamate', email: 'wamate' + d, password: pw });
made.push(m);
ok('no number at sign-up: no pop-up either', r[1].user.whatsapp === '' && r[1].user.askWhatsapp === false);
r = await m(A, { action: 'whatsapp', whatsapp: '+44 7700 900123' });
ok('pop-up save (other country)', r[0] === 200 && r[1].user.whatsapp === '+447700900123', e(r));
r = await m(A, { action: 'whatsapp', whatsapp: '+0123' });
ok('pop-up bad number', r[0] === 400);
r = await m(A, { action: 'whatsapp', skip: true });
ok('skip keeps the saved number', r[1].user.whatsapp === '+447700900123');
r = await m(A, { action: 'profile', whatsapp: '' });
ok('profile can remove it', r[0] === 200 && r[1].user.whatsapp === '' && r[1].user.askWhatsapp === false, e(r));
r = await m(A, { action: 'profile', whatsapp: '9123456789' });
ok('profile can set it', r[1].user.whatsapp === '+919123456789');
ok('not signed in', (await x(A, { action: 'whatsapp', skip: true }))[0] === 401);
await x(A, { action: 'signup', name: 'waguest', email: 'waguest' + d, password: pw });
made.push(x);

const id = (await o(S, { action: 'create_group', name: 'WA test', currency: 'INR', guests: ['Guest'] }))[1].groupId;
let g = (await o(S, { action: 'group', id }))[1];
await m(S, { action: 'join', token: g.group.inviteToken });
await x(S, { action: 'join', token: g.group.inviteToken });
g = (await m(S, { action: 'group', id }))[1];
const by = Object.fromEntries(g.members.map((p) => [p.name, p]));
ok('group members see numbers', by.waowner.whatsapp === '+919876543210' && by.wamate.whatsapp === '+919123456789' && by.waguest.whatsapp === '' && by.Guest.whatsapp === '', JSON.stringify(g.members));

// @all: the app sends every other member's id; the server notifies the ones with accounts
const ids = g.members.map((p) => p.id);
r = await o(S, { action: 'save_note', groupId: id, body: 'Dinner at 8, @all be on time', mentions: ids });
ok('@all note saved', r[0] === 200, e(r));
for (const [c, n] of [[m, 'wamate'], [x, 'waguest']]) {
  const t = (await c(S, { action: 'mentions' }))[1];
  ok(`${n} gets the in-app tag`, JSON.stringify(t).includes('Dinner at 8'), JSON.stringify(t).slice(0, 200));
}
if (dev) {
  // only people with notifications on get a phone notification
  const keys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.from('6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296', 'hex'), Buffer.from('4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5', 'hex')]).toString('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') };
  r = await m(S, { action: 'push_subscribe', endpoint: 'https://fcm.googleapis.com/fcm/send/wa-' + Date.now(), keys });
  ok('mate subscribes', r[0] === 200, e(r));
  await o(S, { action: 'save_note', groupId: id, body: 'Bus leaves 7am @everyone', mentions: ids });
  const log = (await m(S, { action: 'dev_push_log' }))[1].log;
  ok('@all push says everyone', log.length === 1 && log[0].payload.body.startsWith('waowner tagged everyone in a note: “Bus leaves 7am'), JSON.stringify(log));
  ok('no push for people without notifications', (await x(S, { action: 'dev_push_log' }))[1].log.length === 0);
}
for (const c of made) console.log('cleanup', (await c(A, { action: 'delete_account', confirm: 'DELETE', password: pw }))[1].ok);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
