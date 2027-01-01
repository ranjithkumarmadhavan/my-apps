// Rule test for notes on expenses (group and private) and a group's own categories:
// node scripts/test-expense-extras.mjs [baseUrl]. Throwaway accounts (new emails each run), deleted at the end.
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
const pw = 'T' + crypto.randomUUID(), d = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}@deploytest.spliteasy.test`;
const o = client(), m = client(), x = client();
for (const [c, n] of [[o, 'exowner'], [m, 'exmate'], [x, 'exoutsider']]) await c(A, { action: 'signup', name: n, email: n + d, password: pw });
const id = (await o(S, { action: 'create_group', name: 'Extras test', currency: 'INR', guests: [] }))[1].groupId;
const G = async (c = o) => (await c(S, { action: 'group', id }))[1], C = (c, b) => c(S, { groupId: id, ...b });
await m(S, { action: 'join', token: (await G()).group.inviteToken });
const [me, mate] = (await G()).members.map((p) => p.id);
const exp = (c, desc, extra = {}) => C(c, { action: 'save_expense', desc, currency: 'INR', amount: 10000, date: '2027-01-02', category: 'food', splitType: 'equal', payers: [{ m: me, a: 10000 }], split: [{ m: me, w: 1 }, { m: mate, w: 1 }], ...extra });
const find = (g, eid) => g.expenses.find((z) => z.id === eid);

try {
  // ---- notes
  let r = await exp(o, 'Dinner', { note: '  Table by the sea\nAsk for Ravi ', myNote: 'Secretly overpriced' });
  const eid = r[1].expenseId;
  let g = await G(m);
  ok('group note kept with its line break', find(g, eid)?.note === 'Table by the sea\nAsk for Ravi', e(r));
  ok('private note hidden from others', !JSON.stringify(g).includes('overpriced') && Object.keys(g.mine.notes).length === 0);
  g = await G();
  ok('private note back to its owner', g.mine.notes[eid] === 'Secretly overpriced', JSON.stringify(g.mine));
  const before = find(g, eid), acts = g.activity.length;
  ok('mate adds their own private note', (await C(m, { action: 'save_my_note', id: eid, note: 'Mate only' }))[0] === 200);
  g = await G();
  ok('each sees only theirs', g.mine.notes[eid] === 'Secretly overpriced' && !JSON.stringify(g).includes('Mate only') && (await G(m)).mine.notes[eid] === 'Mate only');
  ok('a private note leaves the expense and activity alone', find(g, eid).version === before.version && g.activity.length === acts);
  r = await exp(m, 'Dinner out', { id: eid, version: before.version });
  g = await G();
  ok('an older app version keeps both notes', find(g, eid).note.startsWith('Table') && g.mine.notes[eid] === 'Secretly overpriced', e(r));
  ok('note too long', (await exp(o, 'x', { note: 'a'.repeat(501) }))[0] === 400 && (await C(o, { action: 'save_my_note', id: eid, note: 'a'.repeat(501) }))[0] === 400);
  ok('outsider', (await C(x, { action: 'save_my_note', id: eid, note: 'x' }))[0] === 404);
  ok('no such expense', (await C(o, { action: 'save_my_note', id: 999999999, note: 'x' }))[0] === 404);
  await exp(o, 'Dinner out', { id: eid, version: find(g, eid).version, note: '', myNote: '' });
  g = await G();
  ok('clearing both', find(g, eid).note === '' && !(eid in g.mine.notes) && (await G(m)).mine.notes[eid] === 'Mate only');
  await C(o, { action: 'delete_expense', id: eid, version: find(g, eid).version });
  ok('deleted with the expense', Object.keys((await G(m)).mine.notes).length === 0);
  const priv = { action: 'save_private', desc: 'Gift', currency: 'INR', amount: 500, date: '2027-01-02', category: '' };
  const pid = (await C(o, { ...priv, note: 'For Maa' }))[1].privateId;
  await C(o, { ...priv, id: pid, desc: 'Gift 2' });
  ok('note on a private expense, kept when not sent', (await G()).mine.expenses[0].note === 'For Maa' && !JSON.stringify(await G(m)).includes('For Maa'));

  // ---- own categories
  ok('needs a name', (await C(o, { action: 'save_category', name: ' ', emoji: '🙏' }))[0] === 400);
  ok('built-in name taken', (await C(o, { action: 'save_category', name: 'Food', emoji: '🙏' }))[0] === 400);
  r = await C(m, { action: 'save_category', name: 'Temple visits', emoji: '🙏' });
  const cat = r[1].categoryId;
  g = await G();
  ok('added by anyone in the group', r[0] === 200 && g.categories.length === 1 && g.categories[0].id === cat && g.categories[0].name === 'Temple visits' && g.categories[0].emoji === '🙏', e(r));
  ok('same name again', (await C(o, { action: 'save_category', name: 'temple VISITS', emoji: '🙏' }))[0] === 400);
  ok('outsider cannot add', (await C(x, { action: 'save_category', name: 'x' }))[0] === 404);
  const e2 = (await exp(o, 'Pooja', { category: cat }))[1].expenseId;
  await C(o, { ...priv, id: pid, category: cat });
  g = await G();
  ok('used on expenses', find(g, e2).category === cat && g.mine.expenses[0].category === cat);
  const e3 = (await exp(o, 'Odd', { category: 'c999999999' }))[1].expenseId;
  ok('unknown category becomes none', find(await G(), e3).category === '');
  const g2 = (await x(S, { action: 'create_group', name: 'Other', currency: 'INR', guests: [] }))[1].groupId;
  const xs = (await x(S, { action: 'group', id: g2 }))[1].meId;
  await x(S, { action: 'save_expense', groupId: g2, desc: 'y', currency: 'INR', amount: 100, date: '2027-01-02', category: cat, splitType: 'equal', payers: [{ m: xs, a: 100 }], split: [{ m: xs, w: 1 }] });
  ok("another group's category doesn't work", (await x(S, { action: 'group', id: g2 }))[1].expenses[0].category === '');
  await C(o, { action: 'trip_settings', features: ['budget'], budget: { total: 100000, cats: { [cat]: 5000, food: 6000, c999999999: 5 }, skip: [cat, 'shopping'] } });
  g = await G();
  ok('works in the budget', g.group.budget.cats[cat] === 5000 && !g.group.budget.cats.c999999999 && g.group.budget.skip.includes(cat), JSON.stringify(g.group.budget));
  ok('renamed', (await C(o, { action: 'save_category', id: cat, name: 'Temples', emoji: '🛕' }))[0] === 200 && (await G()).categories[0].name === 'Temples');
  const v = find(await G(), e2).version;
  ok('deleted', (await C(m, { action: 'delete_category', id: cat }))[0] === 200);
  g = await G();
  ok('its expenses stay, with no category', g.categories.length === 0 && find(g, e2).category === '' && find(g, e2).amount === 10000 && find(g, e2).version === v && g.mine.expenses[0].category === '');
  ok('gone from the budget, the rest kept', JSON.stringify(g.group.budget) === '{"total":100000,"cats":{"food":6000},"skip":["shopping"]}', JSON.stringify(g.group.budget));
  ok('already deleted', (await C(o, { action: 'delete_category', id: cat }))[0] === 409);
  const many = []; // a few at a time: shared hosting turns away bigger bursts
  for (let i = 0; i < 30; i += 3) many.push(...(await Promise.all([0, 1, 2].map((k) => C(o, { action: 'save_category', name: `Cat ${i + k}` })))));
  ok('30 at most', many.every((z) => z[0] === 200) && (await C(o, { action: 'save_category', name: 'One more' }))[0] === 400, JSON.stringify(many.filter((z) => z[0] !== 200).slice(0, 3)));
  const all = (await G()).categories.map((z) => z.id);
  r = await C(o, { action: 'trip_settings', budget: { total: 100000000000, cats: Object.fromEntries(all.map((z) => [z, 99999999999])), skip: all } });
  ok('a limit on every one of them fits', r[0] === 200 && Object.keys((await G()).group.budget.cats).length === 30, e(r));

  if (dev) {
    const admin = client();
    await admin(A, { action: 'login', email: 'demo@spliteasy.test', password: 'demo1234' });
    const e4 = (await exp(o, 'Tea', { note: 'group note', myNote: 'owner secret' }))[1].expenseId;
    const look = await G(admin);
    ok("the admin's view has no private notes", look.meId === 0 && !JSON.stringify(look).includes('owner secret') && (await C(admin, { action: 'save_my_note', id: e4, note: 'x' }))[0] === 403);
    await admin(S, { action: 'admin_set_switch', name: 'expense_notes', on: false });
    await exp(o, 'Tea 2', { id: e4, version: 1, note: 'changed', myNote: 'changed' });
    g = await G();
    ok('notes switched off: kept as they were', find(g, e4).desc === 'Tea 2' && find(g, e4).note === 'group note' && g.mine.notes[e4] === 'owner secret' && (await C(o, { action: 'save_my_note', id: e4, note: 'x' }))[0] === 403);
    await admin(S, { action: 'admin_set_switch', name: 'expense_notes', on: true });
    await admin(S, { action: 'admin_set_switch', name: 'categories', on: false });
    const e5 = (await exp(o, 'z', { category: all[0] }))[1].expenseId;
    ok('categories switched off: no changes, existing ones still work', (await C(o, { action: 'save_category', name: 'z' }))[0] === 403 && (await C(o, { action: 'delete_category', id: all[0] }))[0] === 403 && find(await G(), e5).category === all[0]);
    await admin(S, { action: 'admin_set_switch', name: 'categories', on: true });
  }
} catch (err) {
  fails++;
  console.log('CRASHED', err);
}
if (dev) {
  // Even after a crash: these are off for everyone.
  const admin = client();
  await admin(A, { action: 'login', email: 'demo@spliteasy.test', password: 'demo1234' });
  for (const name of ['expense_notes', 'categories']) await admin(S, { action: 'admin_set_switch', name, on: true });
}
for (const c of [x, m, o]) console.log('cleanup', (await c(A, { action: 'delete_account', confirm: 'DELETE', password: pw }))[1].ok);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
