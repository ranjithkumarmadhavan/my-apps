// Rule test for the admin's feature switches: node scripts/test-switches.mjs (dev server only: signs in as
// the seeded dev admin). Uses throwaway accounts, deleted at the end, and turns every switch back on.
const B = process.argv[2] || 'http://localhost:5174', A = '/api/auth.php', S = '/spliteasy/api/index.php';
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

const admin = client(), o = client(), m = client(), pw = 'T' + crypto.randomUUID(), d = `${Date.now().toString(36)}@deploytest.spliteasy.test` // new emails each run, so a crashed run can't block the next;
await admin(A, { action: 'login', email: 'demo@spliteasy.test', password: 'demo1234' });
for (const [c, n] of [[o, 'swowner'], [m, 'swmate']]) await c(A, { action: 'signup', name: n, email: n + d, password: pw });
const id = (await o(S, { action: 'create_group', name: 'Switch test', currency: 'INR' }))[1].groupId;
let g = (await o(S, { action: 'group', id }))[1];
await m(S, { action: 'join', token: g.group.inviteToken });
const C = (c, b) => c(S, { groupId: id, ...b }), G = async (c = o) => (await c(S, { action: 'group', id }))[1];
const set = (name, on) => admin(S, { action: 'admin_set_switch', name, on });
g = await G();
const [me, mate] = g.members.map((x) => x.id);
await C(o, { action: 'trip_settings', features: ['checklist', 'kitty', 'budget'], kittyHolder: me });

ok('non-admin cannot switch', (await o(S, { action: 'admin_set_switch', name: 'checklist', on: false }))[1].error === 'Unknown action');
ok('unknown switch', (await set('nope', false))[0] === 400);
ok('all on at first', (await admin(S, { action: 'admin_switches' }))[1].off.length === 0 && (await G()).appOff.length === 0);

let r = await set('checklist', false);
ok('checklist off', r[0] === 200 && r[1].off.join() === 'checklist', e(r));
g = await G();
ok('hidden from group + appOff', !g.group.features.includes('checklist') && g.group.features.includes('kitty') && g.appOff.includes('checklist'), JSON.stringify(g.group.features));
ok('groups list has appOff', (await o(S, { action: 'groups' }))[1].appOff.join() === 'checklist');
ok('checklist action refused', (await C(o, { action: 'save_item', text: 'Hat', kind: 'pack' }))[0] === 403);
await C(o, { action: 'trip_settings', features: ['kitty', 'budget', 'polls'] }); // saved while checklist is off
await set('checklist', true);
g = await G();
ok("group's own choice comes back", ['checklist', 'kitty', 'budget', 'polls'].every((f) => g.group.features.includes(f)), JSON.stringify(g.group.features));
ok('checklist works again', (await C(o, { action: 'save_item', text: 'Hat', kind: 'pack' }))[0] === 200);

await set('kitty', false);
ok('kitty money refused', (await C(m, { action: 'save_payment', from: mate, to: me, currency: 'INR', amount: 100, date: '2026-12-01', kind: 'kitty_in' }))[0] === 403);
ok('kitty expense refused', (await C(o, { action: 'save_expense', desc: 'x', currency: 'INR', amount: 100, date: '2026-12-01', splitType: 'equal', kitty: true, payers: [{ m: me, a: 100 }], split: [{ m: me, w: 1 }] }))[0] === 403);
ok('ordinary payment still fine', (await C(m, { action: 'save_payment', from: mate, to: me, currency: 'INR', amount: 100, date: '2026-12-01' }))[0] === 200);
ok('kitty holder change refused', (await C(o, { action: 'trip_settings', kittyHolder: mate }))[0] === 403);
await set('kitty', true);

await set('close', false);
ok('close refused', (await o(S, { action: 'close_group', id, closed: true }))[0] === 403);
await set('close', true);
ok('close works', (await o(S, { action: 'close_group', id, closed: true }))[0] === 200);
await set('close', false);
ok('reopen still allowed when off', (await o(S, { action: 'close_group', id, closed: false }))[0] === 200);
await set('close', true);

const keys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'), auth: Buffer.alloc(16, 2).toString('base64url') };
await set('push', false);
ok('push off: subscribe refused', (await m(S, { action: 'push_subscribe', endpoint: 'https://fcm.googleapis.com/x', keys }))[0] === 403);
ok('push off: config says so', (await m(S, { action: 'push_config' }))[1].off === true);
await set('push', true);
await set('remind', false);
ok('remind refused', (await C(o, { action: 'remind', to: mate, currency: 'INR', amount: 100 }))[0] === 403);
await set('remind', true);

for (const f of ['budget', 'kitty', 'plan', 'docs', 'checklist', 'polls', 'quick', 'split_last', 'offline', 'close', 'summary', 'remind', 'shortcut', 'push', 'later', 'private', 'mybudget', 'duplicate', 'expense_notes', 'categories', 'food', 'doc_done', 'swipe', 'insights_filters']) await set(f, true);
ok('all back on', (await admin(S, { action: 'admin_switches' }))[1].off.length === 0);
for (const c of [m, o]) console.log('cleanup', (await c(A, { action: 'delete_account', confirm: 'DELETE', password: pw }))[1].ok);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
