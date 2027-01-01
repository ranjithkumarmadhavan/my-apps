// Rule test for SplitEasy tickets & docs: node scripts/test-docs.mjs [baseUrl] (default: the dev server).
// Uses throwaway accounts, deleted at the end (which also deletes the test group and its files).
import { deflateSync } from 'node:zlib';

const B = process.argv[2] || 'http://localhost:5174', A = '/api/auth.php', S = '/spliteasy/api/index.php';
const live = !B.includes('localhost');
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

// test files
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF', 'latin1').toString('base64');
function png(w = 64, h = 48) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const raw = Buffer.alloc((w * 3 + 1) * h, 120);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const photo = png();

const pw = 'T' + crypto.randomUUID(), o = client(), m = client(), x = client(), d = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}@deploytest.spliteasy.test`;
for (const [c, n] of [[o, 'docsowner'], [m, 'docsmate'], [x, 'docsoutsider']]) await c(A, { action: 'signup', name: n, email: n + d, password: pw });
const id = (await o(S, { action: 'create_group', name: 'Docs test', currency: 'INR' }))[1].groupId;
let g = (await o(S, { action: 'group', id }))[1];
await m(S, { action: 'join', token: g.group.inviteToken });
const C = (c, b) => c(S, { groupId: id, ...b }), G = async (c = o) => (await c(S, { action: 'group', id }))[1], e = (r) => r[0] + ' ' + (r[1].error ?? 'ok');
const [me, mate] = (await G()).members.map((x) => x.id);

let r = await C(m, { action: 'trip_settings', features: ['docs', 'plan'] });
g = await G();
ok('docs tool on', r[0] === 200 && g.group.features.join() === 'plan,docs' && Array.isArray(g.docs), e(r));

// adding
ok('outsider add', (await C(x, { action: 'save_doc', title: 'x', file: { data: pdf } }))[0] === 404);
ok('no file', (await C(o, { action: 'save_doc', title: 'x' }))[0] === 400);
ok('not a photo or pdf', (await C(o, { action: 'save_doc', title: 'x', file: { data: Buffer.from('hello world, not a file').toString('base64') } }))[0] === 400);
ok('no name', (await C(o, { action: 'save_doc', title: '  ', file: { data: pdf } }))[0] === 400);
ok('end before start', (await C(o, { action: 'save_doc', title: 'x', from: '2026-10-05', to: '2026-10-01', file: { data: pdf } }))[0] === 400);
ok('bad time', (await C(o, { action: 'save_doc', title: 'x', from: '2026-10-05', time: '25:00', file: { data: pdf } }))[0] === 400);
const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10.2 * 1024 * 1024, 32)]).toString('base64');
ok('over 10 MB', (await C(o, { action: 'save_doc', title: 'x', file: { data: big } }))[0] === 400);

const plan = await C(o, { action: 'save_plan', day: '2026-10-02', time: '06:00', title: 'Airport pickup' });
const planId = (await G()).plan[0].id;
r = await C(o, { action: 'save_doc', title: 'Flight ticket', kind: 'flight', from: '2026-10-02', time: '06:30', planId, file: { data: pdf } });
ok('add pdf', plan[0] === 200 && r[0] === 200, e(r));
r = await C(m, { action: 'save_doc', title: 'Hotel booking', kind: 'nonsense', from: '2026-10-01', to: '2026-10-04', time: '12:00', planId: 99999, file: { data: photo } });
ok('add photo', r[0] === 200, e(r));
r = await C(o, { action: 'save_doc', title: 'Insurance', kind: 'other', time: '09:00', file: { data: pdf } });
r = await C(m, { action: 'save_doc', title: 'Mate passport', kind: 'other', private: true, file: { data: photo } });
ok('add private', r[0] === 200, e(r));

g = await G();
const [flight, hotel, ins] = g.docs;
ok('owner sees 3 (not the private one)', g.docs.length === 3 && !g.docs.some((x) => x.title === 'Mate passport'), JSON.stringify(g.docs.map((x) => x.title)));
ok('fields', flight.kind === 'flight' && flight.from === '2026-10-02' && flight.to === '2026-10-02' && flight.time === '06:30' && flight.planId === planId && flight.mime === 'application/pdf' && flight.by === me && flight.version === 1, JSON.stringify(flight));
ok('bad kind → other, bad plan → none, range kept', hotel.kind === 'other' && hotel.planId === null && hotel.from === '2026-10-01' && hotel.to === '2026-10-04' && hotel.by === mate, JSON.stringify(hotel));
ok('whole trip has no dates or time', ins.from === null && ins.to === null && ins.time === '', JSON.stringify(ins));
ok('private not in activity', !g.activity.some((a) => a.title === 'Mate passport') && g.activity.filter((a) => a.type === 'doc_add').length === 3);
const mg = await G(m);
const priv = mg.docs.find((x) => x.title === 'Mate passport');
ok('mate sees 4 incl. own private', mg.docs.length === 4 && priv?.private === true);

// opening
r = await C(m, { action: 'doc_file', id: flight.id });
ok('member opens pdf', r[0] === 200 && r[1].mime === 'application/pdf' && r[1].data === pdf, e(r));
r = await C(o, { action: 'doc_file', id: hotel.id });
ok(live ? 'photo re-saved as jpeg' : 'photo stored', r[0] === 200 && (live ? r[1].mime === 'image/jpeg' && r[1].data.startsWith('/9j/') : r[1].data === photo), e(r) + ' ' + r[1].mime);
ok('outsider open', (await C(x, { action: 'doc_file', id: flight.id }))[0] === 404);
ok('other member opens private', (await C(o, { action: 'doc_file', id: priv.id }))[0] === 409);
ok('owner opens own private', (await C(m, { action: 'doc_file', id: priv.id }))[0] === 200);

// changing
ok('mate edits owner doc', (await C(m, { action: 'save_doc', id: flight.id, version: 1, title: 'x', from: null }))[0] === 403);
ok('mate deletes owner doc', (await C(m, { action: 'delete_doc', id: flight.id }))[0] === 403);
ok('group creator edits private of mate', (await C(o, { action: 'save_doc', id: priv.id, version: 1, title: 'x' }))[0] === 409);
ok('group creator deletes private of mate', (await C(o, { action: 'delete_doc', id: priv.id }))[0] === 409);
ok('group creator changes who sees mate doc', (await C(o, { action: 'save_doc', id: hotel.id, version: 1, title: 'Hotel booking', private: true }))[0] === 403);
r = await C(o, { action: 'save_doc', id: hotel.id, version: 1, title: 'Hotel (edited)', kind: 'stay', from: '2026-10-01', to: '2026-10-05' });
g = await G();
ok('group creator edits mate shared doc', r[0] === 200 && g.docs.find((x) => x.id === hotel.id).title === 'Hotel (edited)' && g.docs.find((x) => x.id === hotel.id).version === 2, e(r));
ok('stale edit', (await C(m, { action: 'save_doc', id: hotel.id, version: 1, title: 'x' }))[0] === 409);
r = await C(m, { action: 'save_doc', id: priv.id, version: 1, title: 'Mate passport', private: false });
g = await G();
ok('owner of private makes it shared', r[0] === 200 && g.docs.some((x) => x.id === priv.id && !x.private), e(r));

// plan link cleared when the plan item goes
r = await C(o, { action: 'delete_plan', id: planId, version: 1 });
g = await G();
ok('plan delete unlinks', r[0] === 200 && g.docs.find((x) => x.id === flight.id).planId === null, e(r));

// deleting
r = await C(o, { action: 'delete_doc', id: ins.id });
g = await G();
ok('delete', r[0] === 200 && !g.docs.some((x) => x.id === ins.id) && g.activity[0].type === 'doc_delete', e(r));
ok('deleted file gone', (await C(o, { action: 'doc_file', id: ins.id }))[0] === 409);
ok('delete again', (await C(o, { action: 'delete_doc', id: ins.id }))[0] === 409);

for (const c of [m, o, x]) console.log('cleanup', (await c(A, { action: 'delete_account', confirm: 'DELETE', password: pw }))[1].ok);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
