// Checks the maths behind the interactive Insights tab (spliteasy/src/lib/explore.js): node scripts/test-insights.mjs
// Plain functions on made-up data: no server needed.
import { explore, exploreCurrencies, quickFacts } from '../spliteasy/src/lib/explore.js';

let fails = 0;
const ok = (label, cond, extra = '') => { if (!cond) fails++; console.log(cond ? 'PASS' : 'FAIL', label, cond ? '' : JSON.stringify(extra)); };
let id = 0;
const ex = (desc, category, date, amount, shares, payer = 1, currency = 'INR') => ({ id: ++id, desc, category, date, amount, currency, payers: [{ m: payer, a: amount }], shares: Object.entries(shares).map(([m, a]) => ({ m: Number(m), a })) });
const state = {
  group: { currency: 'INR', rates: { USD: '80' } },
  meId: 1,
  expenses: [
    ex('Flights', 'travel', '2026-10-01', 30000, { 1: 10000, 2: 10000, 3: 10000 }),
    ex('Villa', 'stay', '2026-10-02', 60000, { 1: 20000, 2: 40000 }, 2),
    ex('Dinner', 'food', '2026-10-02', 9000, { 1: 3000, 2: 3000, 3: 3000 }),
    ex('Lunch', 'food', '2026-10-04', 3000, { 2: 1500, 3: 1500 }, 3),
    ex('My hat', 'shopping', '2026-10-03', 500, { 1: 500 }, 2),
    ex('Their shoes', 'shopping', '2026-10-03', 4000, { 2: 4000 }, 2),
    ex('Mystery', '', '2026-10-04', 600, { 1: 300, 2: 300 }),
  ],
};
const privates = [{ id: 1, desc: 'Gift', category: 'shopping', date: '2026-10-05', amount: 2000, currency: 'INR' }, { id: 2, desc: 'Cab alone', category: 'travel', date: '2026-10-02', amount: 700, currency: 'INR' }];
const run = (o) => explore(state, { scope: 'group', view: 'INR', privates, ...o });
const cats = (d) => Object.fromEntries(d.categories.filter((c) => c.on).map((c) => [c.id, c.total]));

let d = run();
ok('the three totals', d.totals.group === 102600 && d.totals.me === 33800 + 2700 && d.totals.private === 2700, d.totals);
ok('group leaves out things bought for one person, and lists them', d.total === 102600 && !cats(d).shopping && d.personal.map((p) => [p.m, p.total]).join('|') === '2,4000|1,500', d.personal);
ok('group never contains private ones', !JSON.stringify(d.categories.concat(d.timeline, d.top)).includes('Gift') && !JSON.stringify(d.people).includes('700'));
ok('group per day, per person', d.days === 4 && d.perDay === 25650 && d.perPerson === 34200, [d.days, d.perDay, d.perPerson]);
ok('people add up', d.people.reduce((s, p) => s + p.paid, 0) === d.total && d.people.reduce((s, p) => s + p.share, 0) === d.total && d.people.every((p) => p.cats.reduce((s, c) => s + c.total, 0) === p.share));
ok('the days add up', d.timeline.length === 4 && d.timeline.reduce((s, t) => s + t.total, 0) === d.total && d.timeline.every((t) => t.parts.reduce((s, p) => s + p.total, 0) === t.total));

const order = d.categories.map((c) => c.id).join();
d = run({ off: new Set(['travel']) });
ok('without travel', d.total === 72600 && d.leftOut.total === 30000 && d.leftOut.ids.join() === 'travel' && !('travel' in cats(d)), d.total);
ok('all three cards follow the filter', d.totals.me === 23800 + 2000 && d.totals.private === 2000, d.totals);
ok('the trip is as long as before, and the order stays', d.days === 4 && d.timeline.length === 4 && d.timeline[0].total === 0 && d.perDay === 18150 && d.categories.map((c) => c.id).join() === order, d.days);
d = run({ off: new Set(['travel', 'stay', 'food', 'none']) });
ok('everything off is zero, not a crash', d.total === 0 && d.perDay === 0 && d.perPerson === 0 && d.top.length === 0 && d.people.length === 0 && quickFacts(d).length === 0);

d = run({ scope: 'me' });
ok('my trip = my share + just for me + private', d.split.shared === 33300 && d.split.personal === 500 && d.split.private === 2700 && d.total === 36500, d.split);
ok('my trip leaves out what I do not share in', !JSON.stringify(d.top).includes('Lunch') && d.people.length === 0 && d.personal.length === 0);
ok('private rows are marked', d.categories.flatMap((c) => c.rows).filter((r) => r.kind === 'private').length === 2 && new Set(d.categories.flatMap((c) => c.rows).map((r) => r.key)).size === 7);
d = run({ scope: 'private' });
ok('private only', d.total === 2700 && d.count === 2 && d.top.every((r) => r.kind === 'private'));
ok('no private ones: empty', run({ scope: 'private', privates: [] }).categories.length === 0 && run({ scope: 'me', privates: [] }).total === 33800);

d = run({ from: '2026-10-02', to: '2026-10-03' });
ok('dates', d.total === 69000 && d.days === 1 && d.totals.private === 700 && d.personal.length === 2, [d.total, d.days]);
ok('open-ended dates', run({ from: '2026-10-04' }).total === 3600 && run({ to: '2026-10-01' }).total === 30000);
ok('no expenses in the dates', run({ from: '2027-01-01' }).categories.length === 0);

let f = quickFacts(run());
ok('facts: busiest day, food per person a day, biggest', f.map((x) => x.id).join() === 'peak,food,big' && f[0].total === 69000 && f[0].mostly === 'stay' && f[1].each === 2000 && f[2].desc === 'Villa', f);
f = quickFacts(run({ off: new Set(['food', 'stay']) }));
ok('facts follow the filter', f.every((x) => x.id !== 'food') && f[0].total === 30000, f);

// a second currency
const two = { ...state, expenses: [...state.expenses, ex('Visa', 'bills', '2026-10-02', 1000, { 1: 500, 2: 500 }, 1, 'USD')] };
ok('currencies with a rate can be combined', exploreCurrencies(two, privates).canCombine && explore(two, { scope: 'group', view: 'all', privates }).total === 102600 + 80000);
ok('one currency at a time', explore(two, { scope: 'group', view: 'USD', privates }).total === 1000 && explore(two, { scope: 'group', view: 'INR', privates }).total === 102600);
ok('a private one in a currency with no rate', !exploreCurrencies(state, [{ ...privates[0], currency: 'EUR' }]).canCombine);

// long-running groups go by month
const flat = { ...state, expenses: [ex('Rent', 'bills', '2026-11-05', 1000, { 1: 500, 2: 500 }), ex('Rent', 'bills', '2027-02-05', 1000, { 1: 500, 2: 500 })] };
ok('month by month, across new year', explore(flat, { scope: 'group', view: 'INR' }).timeline.map((t) => t.key).join() === '2026-11,2026-12,2027-01,2027-02');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
