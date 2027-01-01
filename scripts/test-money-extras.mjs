// Rule test for pay later, private expenses, personal budgets and leaving expenses out of the group budget:
// node scripts/test-money-extras.mjs [baseUrl]. Throwaway accounts (new emails each run), deleted at the end.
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
const o = client(), m = client(), x = client();
for (const [c, n] of [[o, 'mxowner'], [m, 'mxmate'], [x, 'mxoutsider']]) await c(A, { action: 'signup', name: n, email: n + d, password: pw });
const id = (await o(S, { action: 'create_group', name: 'Money test', currency: 'INR', guests: ['Guest'] }))[1].groupId;
const G = async (c = o) => (await c(S, { action: 'group', id }))[1], C = (c, b) => c(S, { groupId: id, ...b });
await m(S, { action: 'join', token: (await G()).group.inviteToken });
let g = await G();
const [me, guest, mate] = g.members.map((p) => p.id);
const exp = (c, desc, amount, extra = {}) => C(c, { action: 'save_expense', desc, currency: 'INR', amount, date: '2027-01-02', category: 'stay', splitType: 'equal', payers: [{ m: me, a: amount }], split: [{ m: me, w: 1 }, { m: mate, w: 1 }], ...extra });

try {
  // ---- pay later
  ok('full price must be more than the advance', (await exp(o, 'Villa', 500000, { later: { total: 500000 } }))[0] === 400);
  ok('bad due date', (await exp(o, 'Villa', 500000, { later: { total: 2000000, due: '2027-02-31' } }))[0] === 400);
  const clientId = crypto.randomUUID();
  let r = await exp(o, 'Villa', 500000, { clientId, later: { total: 2000000, due: '2027-01-20' } });
  ok('advance saved', r[0] === 200, e(r));
  const again = await exp(o, 'Villa', 500000, { clientId, later: { total: 2000000, due: '2027-01-20' } });
  g = await G(m);
  ok('a retry makes no second item', again[1].expenseId === r[1].expenseId && g.later.length === 1 && g.expenses.length === 1, JSON.stringify(g.later));
  let l = g.later[0];
  ok('pay-later item', l.title === 'Villa' && l.total === 2000000 && l.due === '2027-01-20' && g.expenses[0].laterId === l.id && g.expenses[0].amount === 500000, JSON.stringify(l));
  ok('activity says what is left', g.activity[0].type === 'expense_add' && g.activity[0].rest === 1500000);
  ok('wrong currency for the rest', (await exp(m, 'Villa (rest)', 100000, { laterId: l.id, currency: 'USD' }))[0] === 400);
  r = await exp(m, 'Villa (rest)', 600000, { laterId: l.id, payers: [{ m: mate, a: 600000 }] });
  ok('part of the rest paid by someone else', r[0] === 200 && (await G()).expenses.filter((z) => z.laterId === l.id).length === 2, e(r));
  ok("can't set a price below what's paid", (await C(o, { action: 'save_later', id: l.id, version: l.version, title: 'Villa', total: 1100000 }))[0] === 400);
  ok('edit', (await C(m, { action: 'save_later', id: l.id, version: l.version, title: 'Beach villa', total: 1900000, due: '' }))[0] === 200);
  ok('old version refused', (await C(o, { action: 'save_later', id: l.id, version: l.version, title: 'x', total: 1900000 }))[0] === 409);
  g = await G();
  ok('edited', g.later[0].title === 'Beach villa' && g.later[0].due === null && g.later[0].total === 1900000);
  const adv = g.expenses.find((z) => z.desc === 'Villa');
  r = await exp(o, 'Villa advance', 500000, { id: adv.id, version: adv.version });
  ok('editing the advance keeps the link', r[0] === 200 && (await G()).expenses.find((z) => z.id === adv.id).laterId === l.id, e(r));
  ok('outsider', (await C(x, { action: 'delete_later', id: l.id }))[0] === 404);
  ok('nothing more to pay', (await C(m, { action: 'delete_later', id: l.id }))[0] === 200);
  g = await G();
  ok('payments stay as ordinary expenses', g.later.length === 0 && g.expenses.length === 2 && g.expenses.every((z) => z.laterId === null));
  r = await exp(o, 'Late one', 100, { laterId: l.id });
  ok('paying a removed item saves an ordinary expense', r[0] === 200 && (await G()).expenses.find((z) => z.id === r[1].expenseId).laterId === null, e(r));
  const old = (await G()).expenses.find((z) => z.desc === 'Late one');
  r = await exp(o, 'Late one', 100, { id: old.id, version: old.version, later: { total: 900 } });
  ok('an existing expense can become an advance', r[0] === 200 && (await G()).later.length === 1, e(r));
  const v = (await G()).expenses.find((z) => z.id === old.id).version;
  await C(o, { action: 'delete_expense', id: old.id, version: v });
  ok('deleting the only payment removes the item', (await G()).later.length === 0);

  // ---- leaving things out of the group budget
  r = await exp(o, 'Shoes', 300000, { category: 'shopping', inBudget: false });
  const shoes = (await G()).expenses.find((z) => z.id === r[1].expenseId);
  ok('left out of the budget', shoes.inBudget === false && adv.inBudget === true);
  await exp(o, 'Shoes', 300000, { id: shoes.id, version: shoes.version, category: 'shopping' });
  ok('an older app version keeps the choice', (await G()).expenses.find((z) => z.id === shoes.id).inBudget === false);
  await C(o, { action: 'trip_settings', features: ['budget'], budget: { total: 1000000, cats: {}, skip: ['shopping', 'junk'] } });
  ok('categories left out', JSON.stringify((await G()).group.budget.skip) === '["shopping"]');
  await C(o, { action: 'trip_settings', budget: { total: 1100000, cats: {} } });
  ok('older app version keeps the list', JSON.stringify((await G()).group.budget.skip) === '["shopping"]');
  await C(o, { action: 'trip_settings', budget: { total: 1100000, cats: {}, skip: [] } });
  ok('list cleared', !(await G()).group.budget.skip);

  // ---- private expenses
  const before = await G(m);
  const pc = crypto.randomUUID(), priv = { action: 'save_private', desc: 'Secret gift', currency: 'INR', amount: 123400, date: '2027-01-02', category: 'shopping', clientId: pc };
  r = await C(o, priv);
  ok('private saved, retry not doubled', r[0] === 200 && (await C(o, priv))[1].privateId === r[1].privateId, e(r));
  const pid = r[1].privateId, mine = await G(o), theirs = await G(m);
  ok('owner sees it', mine.mine.expenses.length === 1 && mine.mine.expenses[0].desc === 'Secret gift' && mine.mine.expenses[0].amount === 123400);
  ok('nobody else does, anywhere', !JSON.stringify(theirs).includes('Secret gift') && !JSON.stringify(theirs).includes('123400') && theirs.mine.expenses.length === 0);
  ok('no activity, balances untouched', theirs.activity[0].id === before.activity[0].id && theirs.expenses.length === before.expenses.length);
  ok("mate can't edit it", (await C(m, { ...priv, clientId: undefined, id: pid, desc: 'x' }))[0] === 404);
  ok("mate can't delete it", (await C(m, { action: 'delete_private', id: pid }))[0] === 404);
  ok('outsider refused', (await C(x, priv))[0] === 404);
  ok('owner edits', (await C(o, { ...priv, id: pid, amount: 50 }))[0] === 200 && (await G()).mine.expenses[0].amount === 50);
  ok('bad amount', (await C(o, { ...priv, clientId: undefined, amount: 0 }))[0] === 400);

  // ---- personal budget
  ok('bad budget', (await C(o, { action: 'my_budget', amount: -1 }))[0] === 400);
  ok('budget saved', (await C(o, { action: 'my_budget', amount: 777700 }))[0] === 200 && (await G()).mine.budget === 777700);
  ok('only mine', (await G(m)).mine.budget === 0 && !JSON.stringify(await G(m)).includes('777700'));
  ok('owner deletes the private one', (await C(o, { action: 'delete_private', id: pid }))[0] === 200 && (await G()).mine.expenses.length === 0);

  if (dev) {
    const admin = client();
    await admin(A, { action: 'login', email: 'demo@spliteasy.test', password: 'demo1234' });
    await C(o, { ...priv, clientId: undefined });
    const look = await G(admin);
    ok("the admin's view doesn't show it", look.meId === 0 && !JSON.stringify(look).includes('Secret gift') && look.mine.budget === 0);
    ok('the admin cannot add private ones', (await C(admin, { ...priv, clientId: undefined }))[0] === 403);
    for (const [sw, body] of [['later', null], ['private', priv], ['mybudget', { action: 'my_budget', amount: 5 }]]) {
      await admin(S, { action: 'admin_set_switch', name: sw, on: false });
      r = body ? await C(o, { ...body, clientId: undefined }) : await exp(o, 'x', 100, { later: { total: 200 } });
      ok(`${sw} switched off: refused`, r[0] === 403, e(r));
      await admin(S, { action: 'admin_set_switch', name: sw, on: true });
    }

    // due-today notification: only people who share it
    const keys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.from('6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296', 'hex'), Buffer.from('4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5', 'hex')]).toString('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') };
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    await exp(o, 'Boat', 100000, { later: { total: 300000, due: today } });
    await exp(o, 'Mine alone', 100000, { later: { total: 300000, due: today }, split: [{ m: me, w: 1 }, { m: guest, w: 1 }] });
    await m(S, { action: 'push_subscribe', endpoint: 'https://fcm.googleapis.com/fcm/send/mx-' + Date.now(), keys, tz: 'Asia/Kolkata' });
    await m(S, { action: 'dev_push_morning' });
    const log = (await m(S, { action: 'dev_push_log' }))[1].log.filter((z) => z.payload.title.includes('Due today'));
    ok('due today, only what they share', log.length === 1 && log[0].payload.body === 'Boat: ₹2,000.00 left to pay', JSON.stringify(log));

    // the maths, run from the app's own source
    const { createServer } = await import('vite');
    const vite = await createServer({ configFile: false, root: new URL('../spliteasy', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
    const t = await vite.ssrLoadModule('/src/lib/trip.js');
    const ex = (idn, amount, extra = {}) => ({ id: idn, desc: 'e' + idn, currency: 'INR', amount, date: '2027-01-01', category: 'food', splitType: 'equal', createdAt: idn, laterId: null, inBudget: true, payers: [{ m: 1, a: amount }], shares: [{ m: 1, a: amount / 2, w: 1 }, { m: 2, a: amount / 2, w: 1 }], ...extra });
    const state = {
      meId: 1, members: [], payments: [],
      group: { currency: 'INR', rates: {}, features: ['budget'], tripStart: '2027-01-01', tripEnd: '2027-01-10', budget: { total: 100000, cats: {}, skip: ['shopping'] } },
      expenses: [ex(1, 10000, { laterId: 9, category: 'stay' }), ex(2, 4000), ex(3, 5000, { category: 'shopping' }), ex(4, 6000, { inBudget: false })],
      later: [{ id: 9, title: 'Villa', currency: 'INR', total: 40000, due: null }],
      mine: { budget: 50000, expenses: [{ id: 1, desc: 'p', currency: 'INR', amount: 700, date: '2027-01-01', category: '' }] },
    };
    const b = t.budgetStatus(state, '2027-01-01');
    ok('group budget: 14000 spent, 30000 to pay, 56000 left', b.spent === 14000 && b.toPay === 30000 && b.left === 56000 && b.leftOut === 2, JSON.stringify(b));
    ok('group daily: (100000-44000+4000)/10-4000', b.daily.amount === 2000 && !b.daily.over, JSON.stringify(b.daily));
    const mb = t.myBudgetStatus(state, '2027-01-01');
    ok('my budget: 12500 shares + 700 private + 15000 to pay', mb.spent === 13200 && mb.priv === 700 && mb.toPay === 15000 && mb.left === 21800, JSON.stringify(mb));
    const exact = { ...state, expenses: [ex(1, 10000, { laterId: 9, splitType: 'exact', shares: [{ m: 1, a: 3333, w: 3333 }, { m: 2, a: 6667, w: 6667 }] })] };
    const rest = t.restExpense(t.laterItems(exact)[0]);
    ok('exact split scaled to the rest', rest.amount === 30000 && rest.shares[0].w + rest.shares[1].w === 30000 && rest.shares[1].w === 20001, JSON.stringify(rest.shares));
    await vite.close();
  }
} catch (err) {
  fails++;
  console.log('CRASHED', err);
}
for (const c of [x, m, o]) console.log('cleanup', (await c(A, { action: 'delete_account', confirm: 'DELETE', password: pw }))[1].ok);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
