// Rule test for the SplitEasy trip tools: node scripts/test-trip-tools.mjs [baseUrl] (default: the dev server).
// Uses throwaway accounts, deleted at the end.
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
const ok = (label, cond, extra = '') => { if (!cond) fails++; console.log(cond ? 'PASS' : 'FAIL', label, extra); };
const pw = 'T' + crypto.randomUUID(), o = client(), m = client(), x = client(), d = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}@deploytest.spliteasy.test`;
for (const [c, n] of [[o, 'owner'], [m, 'mate'], [x, 'outsider']]) await c(A, { action: 'signup', name: n, email: n + d, password: pw });
const id = (await o(S, { action: 'create_group', name: 'Trip test', currency: 'INR', guests: ['Guest'] }))[1].groupId;
let g = (await o(S, { action: 'group', id }))[1];
await m(S, { action: 'join', token: g.group.inviteToken });
const C = (c, b) => c(S, { groupId: id, ...b }), G = async (c = o) => (await c(S, { action: 'group', id }))[1], e = (r) => r[0] + ' ' + (r[1].error ?? 'ok');
g = await G();
const [me, guest, mate] = g.members.map((x) => x.id);
ok('defaults', JSON.stringify(g.group.features) === '[]' && g.group.kittyHolder === null && g.group.closedAt === 0 && Array.isArray(g.checklist) && Array.isArray(g.polls), JSON.stringify(g.group));

// settings
ok('bad dates', (await C(o, { action: 'trip_settings', tripStart: '2026-10-05', tripEnd: '2026-10-01' }))[0] === 400);
ok('bad budget', (await C(o, { action: 'trip_settings', budget: { total: -5 } }))[0] === 400);
const out = await C(x, { action: 'trip_settings', features: ['budget'] });
ok('outsider', out[0] === 404, JSON.stringify(out).slice(0, 300));
let r = await C(m, { action: 'trip_settings', features: ['budget', 'kitty', 'nonsense', 'plan', 'checklist', 'polls'], tripStart: '2026-10-01', tripEnd: '2026-10-04', budget: { total: 1000000, cats: { food: 300000, junk: 5 } } });
g = await G();
ok('settings saved by a member', r[0] === 200 && g.group.features.join() === 'budget,kitty,checklist,plan,polls' && g.group.tripEnd === '2026-10-04' && g.group.budget.total === 1000000 && JSON.stringify(g.group.budget.cats) === '{"food":300000}', e(r) + JSON.stringify(g.group));
ok('activity trip_tools', g.activity[0].type === 'trip_tools' && g.activity[0].on.length === 5);

// kitty
ok('kitty expense before holder', (await C(o, { action: 'save_expense', desc: 'x', currency: 'INR', amount: 100, date: '2026-10-02', splitType: 'equal', kitty: true, payers: [{ m: me, a: 100 }], split: [{ m: me, w: 1 }] }))[0] === 400);
ok('kitty_in before holder', (await C(o, { action: 'save_payment', kind: 'kitty_in', from: me, to: me, currency: 'INR', amount: 100, date: '2026-10-02' }))[0] === 400);
await C(o, { action: 'trip_settings', kittyHolder: me });
ok('self kitty_in', (await C(o, { action: 'save_payment', kind: 'kitty_in', from: me, to: me, currency: 'INR', amount: 100000, date: '2026-10-02' }))[0] === 200);
ok('self plain payment refused', (await C(o, { action: 'save_payment', from: me, to: me, currency: 'INR', amount: 100, date: '2026-10-02' }))[0] === 400);
ok('kitty_in to non-holder refused', (await C(m, { action: 'save_payment', kind: 'kitty_in', from: mate, to: guest, currency: 'INR', amount: 100, date: '2026-10-02' }))[0] === 400);
ok('kitty_in other currency refused', (await C(m, { action: 'save_payment', kind: 'kitty_in', from: mate, to: me, currency: 'USD', amount: 100, date: '2026-10-02' }))[0] === 400);
ok('bad kind', (await C(m, { action: 'save_payment', kind: 'kitty_move', from: mate, to: me, currency: 'INR', amount: 100, date: '2026-10-02' }))[0] === 400);
await C(m, { action: 'save_payment', kind: 'kitty_in', from: mate, to: me, currency: 'INR', amount: 100000, date: '2026-10-02' });
await C(o, { action: 'save_payment', kind: 'kitty_in', from: guest, to: me, currency: 'INR', amount: 100000, date: '2026-10-02' });
const everyone = [me, guest, mate].map((m) => ({ m, w: 1 }));
ok('kitty expense wrong payer', (await C(o, { action: 'save_expense', desc: 'x', currency: 'INR', amount: 90000, date: '2026-10-02', splitType: 'equal', kitty: true, payers: [{ m: mate, a: 90000 }], split: everyone }))[0] === 400);
ok('kitty expense wrong currency', (await C(o, { action: 'save_expense', desc: 'x', currency: 'USD', amount: 90000, date: '2026-10-02', splitType: 'equal', kitty: true, payers: [{ m: me, a: 90000 }], split: everyone }))[0] === 400);
r = await C(o, { action: 'save_expense', desc: 'Lunch from kitty', currency: 'INR', amount: 90000, date: '2026-10-02', splitType: 'equal', kitty: true, payers: [{ m: me, a: 90000 }], split: everyone });
ok('kitty expense', r[0] === 200, e(r));
g = await G();
const net = (mid) => (g.expenses.reduce((s, e) => s + e.payers.filter((p) => p.m === mid).reduce((a, p) => a + p.a, 0) - e.shares.filter((p) => p.m === mid).reduce((a, p) => a + p.a, 0), 0) + g.payments.reduce((s, p) => s + (p.from === mid ? p.amount : 0) - (p.to === mid ? p.amount : 0), 0));
// each put 1000 in, each spent 300 => each is owed 700 by the holder; holder: +3000 in hand... net for guest = +100000 - 30000 = 70000
ok('kitty balances', net(guest) === 70000 && net(mate) === 70000 && net(me) === -140000, [net(me), net(guest), net(mate)].join());
ok('kitty flags', g.expenses[0].kitty === true && g.payments.every((p) => p.kind === 'kitty_in'));
// handover
r = await C(m, { action: 'trip_settings', kittyHolder: mate });
g = await G();
const move = g.payments.find((p) => p.kind === 'kitty_move');
ok('handover payment', r[0] === 200 && move && move.amount === 210000 && move.from === me && move.to === mate && g.group.kittyHolder === mate, JSON.stringify(move));
ok('balances after handover', net(me) === 70000 && net(mate) === -140000, [net(me), net(mate)].join());
const old = g.expenses.find((e) => e.kitty);
ok('old kitty expense still editable by old holder', (await C(o, { action: 'save_expense', id: old.id, version: old.version, desc: 'Lunch (edited)', currency: 'INR', amount: 90000, date: '2026-10-02', splitType: 'equal', kitty: true, payers: [{ m: me, a: 90000 }], split: everyone }))[0] === 200);

// client ids
const cid = crypto.randomUUID();
const exp = { action: 'save_expense', clientId: cid, desc: 'Offline chai', currency: 'INR', amount: 6000, date: '2026-10-03', splitType: 'equal', payers: [{ m: mate, a: 6000 }], split: everyone };
const r1 = await C(m, exp), r2 = await C(m, exp);
g = await G();
ok('expense retry not duplicated', r1[1].expenseId === r2[1].expenseId && g.expenses.filter((e) => e.desc === 'Offline chai').length === 1 && !('clientId' in g.expenses[0]));
const pcid = crypto.randomUUID();
const pay = { action: 'save_payment', clientId: pcid, from: guest, to: mate, currency: 'INR', amount: 1234, date: '2026-10-03' };
const p1 = await C(m, pay), p2 = await C(m, pay);
g = await G();
ok('payment retry not duplicated', p1[1].paymentId === p2[1].paymentId && g.payments.filter((p) => p.amount === 1234).length === 1);
ok('bad client id ignored', (await C(m, { ...exp, clientId: 'nope' }))[0] === 200 && (await C(m, { ...exp, clientId: 'nope' }))[0] === 200);

// checklist
ok('item empty', (await C(m, { action: 'save_item', text: ' ' }))[0] === 400);
ok('item bad assignee', (await C(m, { action: 'save_item', text: 'x', assignee: 99999 }))[0] === 400);
await C(m, { action: 'save_item', text: 'Sunscreen', kind: 'pack', assignee: me });
await C(o, { action: 'save_item', text: 'Book cab', kind: 'todo' });
g = await G();
const [it1, it2] = g.checklist;
ok('items', g.checklist.length === 2 && it1.assignee === me && it1.kind === 'pack' && it2.kind === 'todo' && it2.assignee === null);
await C(o, { action: 'toggle_item', id: it1.id, done: true });
await C(o, { action: 'save_item', id: it2.id, text: 'Book cab to airport', kind: 'todo', assignee: mate });
g = await G();
ok('toggle + edit', g.checklist[0].done && g.checklist[0].doneBy === me && g.checklist[1].text === 'Book cab to airport' && g.checklist[1].assignee === mate);
ok('delete item', (await C(m, { action: 'delete_item', id: it1.id }))[0] === 200 && (await C(m, { action: 'delete_item', id: it1.id }))[0] === 409 && (await C(m, { action: 'toggle_item', id: it1.id, done: true }))[0] === 409);

// plan
ok('plan bad time', (await C(m, { action: 'save_plan', day: '2026-10-02', time: '25:00', title: 'x' }))[0] === 400);
ok('plan no title', (await C(m, { action: 'save_plan', day: '2026-10-02', title: '' }))[0] === 400);
await C(o, { action: 'save_contact', name: 'Driver', kind: 'driver', phone: '+91 98450 12345' });
g = await G();
const contactId = g.contacts[0].id;
await C(m, { action: 'save_plan', day: '2026-10-02', time: '18:30', title: 'Sunset cruise', place: 'Panjim jetty', contactId, details: 'Line one\nLine two' });
await C(m, { action: 'save_plan', day: '2026-10-02', time: '09:00', title: 'Breakfast' });
await C(m, { action: 'save_plan', day: '2026-10-01', time: '', title: 'Arrive', contactId: 999999 });
g = await G();
ok('plan order + fields', g.plan.map((p) => p.title).join() === 'Arrive,Breakfast,Sunset cruise' && g.plan[2].contactId === contactId && g.plan[0].contactId === null && g.plan[2].details === 'Line one\nLine two', JSON.stringify(g.plan));
const cruise = g.plan[2];
ok('plan edit', (await C(o, { action: 'save_plan', id: cruise.id, version: 1, day: '2026-10-03', time: '18:00', title: 'Sunset cruise', place: 'Panjim' }))[0] === 200);
ok('plan stale edit', (await C(m, { action: 'save_plan', id: cruise.id, version: 1, day: '2026-10-03', title: 'late' }))[0] === 409);
ok('plan delete stale/ok', (await C(m, { action: 'delete_plan', id: cruise.id, version: 1 }))[0] === 409 && (await C(m, { action: 'delete_plan', id: cruise.id, version: 2 }))[0] === 200);

// polls
ok('poll needs 2 options', (await C(m, { action: 'create_poll', question: 'Where?', options: ['A', 'a', ' '] }))[0] === 400);
ok('poll max 6', (await C(m, { action: 'create_poll', question: 'Where?', options: ['1', '2', '3', '4', '5', '6', '7'] }))[0] === 400);
await C(m, { action: 'create_poll', question: 'Dinner?', options: ['Shack', 'Villa', 'Street'] });
await C(o, { action: 'create_poll', question: 'Activities?', options: ['Scuba', 'Trek', 'Spa'], multi: true });
g = await G();
const [multi, single] = g.polls;
ok('poll created', multi.question === 'Activities?' && multi.multi && !single.multi && single.votes.length === 3);
ok('single rejects two', (await C(o, { action: 'vote_poll', id: single.id, choices: [0, 1] }))[0] === 400);
await C(o, { action: 'vote_poll', id: single.id, choices: [1] });
await C(m, { action: 'vote_poll', id: single.id, choices: [1] });
await C(o, { action: 'vote_poll', id: single.id, choices: [2] }); // change vote
await C(o, { action: 'vote_poll', id: multi.id, choices: [0, 2, 2, 9] });
g = await G();
ok('votes', JSON.stringify(g.polls[1].votes) === JSON.stringify([[], [mate], [me]]) && JSON.stringify(g.polls[0].votes) === JSON.stringify([[me], [], [me]]), JSON.stringify(g.polls.map((p) => p.votes)));
ok('mate cannot close owner poll? (owner is group creator, so mate cannot)', (await C(m, { action: 'close_poll', id: multi.id, closed: true }))[0] === 403);
ok('owner closes mate poll', (await C(o, { action: 'close_poll', id: single.id, closed: true }))[0] === 200);
ok('vote on closed', (await C(m, { action: 'vote_poll', id: single.id, choices: [0] }))[0] === 400);
ok('mate deletes own poll', (await C(m, { action: 'delete_poll', id: single.id }))[0] === 200);
ok('outsider poll', (await C(x, { action: 'vote_poll', id: multi.id, choices: [0] }))[0] === 404);

// close trip
r = await o(S, { action: 'close_group', id, closed: true });
let list = (await m(S, { action: 'groups' }))[1].groups;
ok('closed', r[0] === 200 && list.find((x) => x.id === id).closedAt > 0);
await m(S, { action: 'close_group', id, closed: false });
list = (await o(S, { action: 'groups' }))[1].groups;
g = await G();
ok('reopened', list.find((x) => x.id === id).closedAt === 0 && g.activity.some((a) => a.type === 'trip_close') && g.activity[0].type === 'trip_reopen');
ok('features off keeps data', (await C(o, { action: 'trip_settings', features: [] }))[0] === 200 && (await G()).checklist.length === 1);

for (const c of [m, o, x]) console.log('cleanup', (await c(A, { action: 'delete_account', confirm: 'DELETE', password: pw }))[1].ok);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
