// The interactive Insights tab: three ways to look at the same trip (the group's money, what it cost me, and my
// private expenses), with categories and dates that can be switched off. Worked out on the device, so it's
// instant and works offline. Private expenses only ever come from state.mine, which the server sends to their owner.
import { fractionDigits } from './money.js';
import { UNCATEGORIZED, isPersonal } from './insights.js';

const dayNumber = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86400000;
const isoOfDay = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
const sum = (rows) => rows.reduce((s, r) => s + r.v, 0);

/** Like insights.js currencyOptions, but counting private expenses too. */
export function exploreCurrencies(state, privates) {
  const { group } = state;
  const used = [...new Set([...state.expenses, ...privates].map((e) => e.currency))].sort((a, b) =>
    a === group.currency ? -1 : b === group.currency ? 1 : a.localeCompare(b),
  );
  return { used, canCombine: used.length > 1 && used.every((c) => c === group.currency || Number(group.rates?.[c]) > 0) };
}

/**
 * Every expense as rows { key, e, v, cat, date, kind } for one view, before any filter.
 * kind: 'shared' | 'personal' (only one person shares in it) | 'private' (only me).
 * group: whole amounts. me: my share of each, plus my private ones. private: just those.
 */
function rowsFor(scope, state, privates, view) {
  const { group, meId } = state;
  const conv = (amount, cur) =>
    view !== 'all' || cur === group.currency ? amount : Math.round(amount * Number(group.rates?.[cur]) * 10 ** (fractionDigits(group.currency) - fractionDigits(cur)));
  const fits = (e) => view === 'all' || e.currency === view;
  const row = (e, raw, kind) => ({ key: `${kind === 'private' ? 'p' : 'e'}${e.id}`, e, v: conv(raw, e.currency), cat: e.category || UNCATEGORIZED, date: e.date, kind, conv });
  const mine = privates.filter(fits).map((e) => row(e, e.amount, 'private'));
  if (scope === 'private') return mine;
  const shared = state.expenses
    .filter(fits)
    .map((e) => row(e, scope === 'me' ? e.shares.find((s) => s.m === meId)?.a ?? 0 : e.amount, isPersonal(e) ? 'personal' : 'shared'))
    .filter((r) => r.v > 0);
  return scope === 'me' ? [...shared, ...mine] : shared;
}

/**
 * @param scope 'group' | 'me' | 'private'
 * @param view 'all' (converted to the group currency) or a currency code
 * @param off Set of category ids left out
 * @param from, to ISO dates or '' (no limit)
 */
export function explore(state, { scope, view, off = new Set(), from = '', to = '', privates = [] }) {
  const inDates = (r) => (!from || r.date >= from) && (!to || r.date <= to);
  const on = (r) => !off.has(r.cat);
  // Things only one person shares in aren't the group's spending; they're listed on their own in that view.
  const counts = (s) => (r) => s !== 'group' || r.kind === 'shared';
  const all = Object.fromEntries(['group', 'me', 'private'].map((s) => [s, rowsFor(s, state, privates, view).filter(inDates)]));
  const totals = Object.fromEntries(Object.entries(all).map(([s, rows]) => [s, sum(rows.filter(counts(s)).filter(on))]));

  const base = all[scope].filter(counts(scope));
  const rows = base.filter(on);
  const total = sum(rows);

  // Categories keep the order of the unfiltered totals, so nothing jumps about when one is switched off.
  const byCat = new Map();
  for (const r of base) {
    const c = byCat.get(r.cat) ?? { id: r.cat, total: 0, on: on(r), rows: [] };
    c.total += r.v;
    c.rows.push(r);
    byCat.set(r.cat, c);
  }
  const categories = [...byCat.values()].sort((a, b) => b.total - a.total || a.id.localeCompare(b.id));
  for (const c of categories) c.rows.sort((a, b) => b.v - a.v);
  const left = categories.filter((c) => !c.on);

  // The days come from before the category filter: leaving out Travel mustn't change how long the trip was.
  const dates = base.map((r) => r.date).sort();
  const days = dates.length ? dayNumber(dates.at(-1)) - dayNumber(dates[0]) + 1 : 0;
  const monthly = days > 45;
  const byKey = new Map();
  for (const r of rows) {
    const key = monthly ? r.date.slice(0, 7) : r.date;
    (byKey.get(key) ?? byKey.set(key, []).get(key)).push(r);
  }
  const keys = [];
  if (days && monthly) {
    let [y, m] = dates[0].split('-').map(Number);
    for (;;) {
      const key = `${y}-${String(m).padStart(2, '0')}`;
      keys.push(key);
      if (key >= dates.at(-1).slice(0, 7)) break;
      m === 12 ? ((m = 1), y++) : m++;
    }
  } else if (days) for (let n = dayNumber(dates[0]); n <= dayNumber(dates.at(-1)); n++) keys.push(isoOfDay(n));
  const timeline = keys.map((key) => {
    const list = (byKey.get(key) ?? []).sort((a, b) => b.v - a.v);
    return { key, monthly, total: sum(list), rows: list, parts: partsOf(list, categories) };
  });

  // who paid and whose share, group view only
  const perPerson = new Map();
  const person = (m) => perPerson.get(m) ?? perPerson.set(m, { m, paid: 0, share: 0, cats: new Map() }).get(m);
  if (scope === 'group') {
    for (const r of rows) {
      for (const p of r.e.payers) person(p.m).paid += r.conv(p.a, r.e.currency);
      for (const s of r.e.shares) {
        if (!(s.a > 0)) continue;
        const p = person(s.m);
        const a = r.conv(s.a, r.e.currency);
        p.share += a;
        p.cats.set(r.cat, (p.cats.get(r.cat) ?? 0) + a);
      }
    }
  }
  const people = [...perPerson.values()]
    .filter((p) => p.paid || p.share)
    .map((p) => ({ ...p, cats: [...p.cats].map(([id, t]) => ({ id, total: t })).sort((a, b) => b.total - a.total) }))
    .sort((a, b) => b.paid - a.paid || b.share - a.share);
  const sharers = people.filter((p) => p.share > 0).length;

  const personal = new Map();
  if (scope === 'group') {
    for (const r of all.group.filter((x) => x.kind === 'personal' && on(x))) {
      const m = r.e.shares.find((s) => s.a > 0).m;
      const p = personal.get(m) ?? { m, total: 0, rows: [] };
      p.total += r.v;
      p.rows.push(r);
      personal.set(m, p);
    }
  }

  const kind = (k) => sum(rows.filter((r) => r.kind === k));
  return {
    scope,
    currency: view === 'all' ? state.group.currency : view,
    totals,
    total,
    count: rows.length,
    firstDate: dates[0] ?? null,
    lastDate: dates.at(-1) ?? null,
    days,
    perDay: days ? Math.round(total / days) : 0,
    perPerson: sharers ? Math.round(total / sharers) : 0,
    sharers,
    categories,
    leftOut: { total: sum(left.flatMap((c) => c.rows)), ids: left.map((c) => c.id) },
    timeline,
    people,
    top: [...rows].sort((a, b) => b.v - a.v).slice(0, 5),
    personal: [...personal.values()].sort((a, b) => b.total - a.total),
    split: scope === 'me' ? { shared: kind('shared'), personal: kind('personal'), private: kind('private') } : null,
  };
}

/** A day's total per category, in the order of the category list. */
function partsOf(rows, categories) {
  const by = new Map();
  for (const r of rows) by.set(r.cat, (by.get(r.cat) ?? 0) + r.v);
  return categories.filter((c) => by.has(c.id)).map((c) => ({ id: c.id, total: by.get(c.id) }));
}

/** Up to three things worth knowing, as data; the screen puts them into words. */
export function quickFacts(data) {
  const facts = [];
  if (!data.total) return facts;
  const spent = data.timeline.filter((t) => t.total);
  if (spent.length > 1) {
    const t = spent.reduce((a, b) => (b.total > a.total ? b : a));
    const main = [...t.parts].sort((a, b) => b.total - a.total)[0];
    facts.push({ id: 'peak', key: t.key, monthly: t.monthly, total: t.total, mostly: main.id !== UNCATEGORIZED && main.total >= t.total / 2 && data.categories.length > 1 ? main.id : null });
  }
  const food = data.categories.find((c) => c.id === 'food' && c.on);
  const foodDays = new Set(food?.rows.map((r) => r.date)).size;
  if (foodDays > 1) {
    const eaters = data.scope === 'group' ? new Set(food.rows.flatMap((r) => r.e.shares.filter((s) => s.a > 0).map((s) => s.m))).size : 1;
    facts.push({ id: 'food', each: Math.round(food.total / foodDays / eaters), days: foodDays });
  }
  if (data.split?.private) facts.push({ id: 'private', share: data.split.private / data.total });
  const big = data.top[0];
  if (data.count > 2 && big.v >= data.total * 0.2) facts.push({ id: 'big', desc: big.e.desc, share: big.v / data.total });
  return facts.slice(0, 3);
}
