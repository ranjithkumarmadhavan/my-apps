// Spending insights for a group, worked out on the device from the group state (so they work offline).
// "Personal" expenses are ones only a single person shares in (a souvenir, say): they're kept out of the
// group charts and summed separately.
import { fractionDigits } from './money.js';

export const UNCATEGORIZED = 'none';

export const isPersonal = (e) => e.shares.filter((s) => s.a > 0).length === 1;

/** Currencies the group's expenses use, plus "all" when they can be combined with the group's rates. */
export function currencyOptions(state) {
  const { group } = state;
  const used = [...new Set(state.expenses.map((e) => e.currency))].sort((a, b) =>
    a === group.currency ? -1 : b === group.currency ? 1 : a.localeCompare(b),
  );
  const canCombine = used.length > 1 && used.every((c) => c === group.currency || Number(group.rates?.[c]) > 0);
  return { used, canCombine };
}

/** amount in `cur` minor units -> `base` minor units, using the group's manual rates. */
function converter(base, rates) {
  return (amount, cur) => {
    if (cur === base) return amount;
    return Math.round(amount * Number(rates?.[cur]) * 10 ** (fractionDigits(base) - fractionDigits(cur)));
  };
}

const dayNumber = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86400000;
const isoOfDay = (n) => new Date(n * 86400000).toISOString().slice(0, 10);

/**
 * @param view 'all' or a currency code
 * @param mine true = only the viewer's share of each expense
 */
export function buildInsights(state, view, mine) {
  const { group, meId } = state;
  const currency = view === 'all' ? group.currency : view;
  const conv = converter(group.currency, group.rates);
  const value = (e) => {
    const raw = mine ? (e.shares.find((s) => s.m === meId)?.a ?? 0) : e.amount;
    return view === 'all' ? conv(raw, e.currency) : raw;
  };
  const conv1 = (amount, e) => (view === 'all' ? conv(amount, e.currency) : amount);

  const inView = state.expenses.filter((e) => view === 'all' || e.currency === view);
  const rows = inView.map((e) => ({ e, v: value(e) })).filter((r) => r.v > 0);
  const shared = rows.filter((r) => !isPersonal(r.e));
  const personalRows = rows.filter((r) => isPersonal(r.e));

  const total = shared.reduce((s, r) => s + r.v, 0);

  // by category, biggest first
  const cats = new Map();
  for (const r of shared) {
    const id = r.e.category || UNCATEGORIZED;
    const c = cats.get(id) ?? { id, total: 0, items: [] };
    c.total += r.v;
    c.items.push(r);
    cats.set(id, c);
  }
  const categories = [...cats.values()]
    .map((c) => ({ ...c, items: c.items.sort((a, b) => b.v - a.v) }))
    .sort((a, b) => b.total - a.total);

  // over time: one bar a day for trips, one a month for long-running groups
  let timeline = [];
  let firstDate = null;
  let lastDate = null;
  let days = 0;
  if (shared.length) {
    const dates = shared.map((r) => r.e.date).sort();
    firstDate = dates[0];
    lastDate = dates.at(-1);
    days = dayNumber(lastDate) - dayNumber(firstDate) + 1;
    const byKey = new Map();
    const monthly = days > 45;
    for (const r of shared) {
      const key = monthly ? r.e.date.slice(0, 7) : r.e.date;
      byKey.set(key, (byKey.get(key) ?? 0) + r.v);
    }
    if (monthly) {
      let [y, m] = firstDate.slice(0, 7).split('-').map(Number);
      const end = lastDate.slice(0, 7);
      for (;;) {
        const key = `${y}-${String(m).padStart(2, '0')}`;
        timeline.push({ key, total: byKey.get(key) ?? 0, monthly: true });
        if (key === end) break;
        m === 12 ? ((m = 1), y++) : m++;
      }
    } else {
      for (let n = dayNumber(firstDate); n <= dayNumber(lastDate); n++) {
        const key = isoOfDay(n);
        timeline.push({ key, total: byKey.get(key) ?? 0, monthly: false });
      }
    }
  }

  // who paid vs. whose share (shared expenses only)
  const perPerson = new Map();
  const person = (m) => perPerson.get(m) ?? perPerson.set(m, { m, paid: 0, share: 0 }).get(m);
  for (const { e } of shared) {
    for (const p of e.payers) person(p.m).paid += conv1(p.a, e);
    for (const s of e.shares) if (s.a > 0) person(s.m).share += conv1(s.a, e);
  }
  const sharers = [...perPerson.values()].filter((p) => p.share > 0).length;
  const people = [...perPerson.values()].filter((p) => p.paid || p.share).sort((a, b) => b.paid - a.paid || b.share - a.share);

  // personal spending, per person
  const personalBy = new Map();
  for (const r of personalRows) {
    const m = r.e.shares.find((s) => s.a > 0).m;
    const p = personalBy.get(m) ?? { m, total: 0, items: [] };
    p.total += r.v;
    p.items.push(r);
    personalBy.set(m, p);
  }

  return {
    currency,
    total,
    count: shared.length,
    firstDate,
    lastDate,
    days,
    perDay: days ? Math.round(total / days) : 0,
    perPerson: sharers ? Math.round(total / sharers) : 0,
    categories,
    uncategorized: cats.get(UNCATEGORIZED)?.items.length ?? 0,
    timeline,
    people,
    top: [...shared].sort((a, b) => b.v - a.v).slice(0, 5),
    personal: [...personalBy.values()].sort((a, b) => b.total - a.total),
  };
}
