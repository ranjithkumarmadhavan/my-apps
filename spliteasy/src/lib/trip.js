// Optional trip tools (each group turns on the ones it wants, any time during the trip) and the maths
// behind them: budget left, the shared kitty, quick-add picks and settle-up reminders. Everything is
// worked out on the device from the group state, so it also works offline.
import { fractionDigits, formatMoney } from './money.js';
import { isPersonal } from './insights.js';
import { isOn } from './switches';

export const TOOLS = [
  { id: 'budget', emoji: '🎯', label: 'Budget', blurb: "Set a limit and see what's left, and what you can spend today" },
  { id: 'kitty', emoji: '👛', label: 'Shared kitty', blurb: 'Everyone puts cash in one pot; pay for things from it' },
  { id: 'plan', emoji: '🗓️', label: 'Day plan', blurb: 'Day-by-day schedule with places, maps and contacts' },
  { id: 'docs', emoji: '🎫', label: 'Tickets & docs', blurb: "Flight tickets, hotel and cab bookings: today's on top, and they open offline" },
  { id: 'food', emoji: '🍜', label: 'Must-try food', blurb: 'Dishes not to miss and where to eat them, ticked off as you go' },
  { id: 'checklist', emoji: '✅', label: 'Checklist', blurb: "Packing list and to-dos, with who's doing what" },
  { id: 'polls', emoji: '📊', label: 'Polls', blurb: 'Quick votes: where to eat, what to do next' },
  { id: 'quick', emoji: '⚡', label: 'Quick add', blurb: 'One-tap buttons for things you buy again and again' },
];
export const TRIP_TAB_TOOLS = ['plan', 'docs', 'food', 'checklist', 'polls'];

export const hasTool = (state, id) => !!state.group.features?.includes(id) && isOn(id);

const dayNumber = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86400000;
export const daysBetween = (a, b) => dayNumber(b) - dayNumber(a);
export const addDays = (iso, n) => new Date((dayNumber(iso) + n) * 86400000).toISOString().slice(0, 10);

/** "Day 3" for a date inside the trip, else ''. */
export function tripDay(group, iso) {
  if (!group.tripStart || iso < group.tripStart || (group.tripEnd && iso > group.tripEnd)) return '';
  return `Day ${daysBetween(group.tripStart, iso) + 1}`;
}

/** Amount in the group currency, or null when the currency has no exchange rate set. */
function toGroupCurrency(group, amount, cur) {
  if (cur === group.currency) return amount;
  const rate = Number(group.rates?.[cur]);
  if (!(rate > 0)) return null;
  return Math.round(amount * rate * 10 ** (fractionDigits(group.currency) - fractionDigits(cur)));
}

/**
 * Things part paid, with the rest still to pay. What's left is worked out from the expenses paid towards
 * each one; `last` is the newest of those (its split and category carry over to the next payment).
 */
export function laterItems(state) {
  if (!isOn('later')) return [];
  return (state.later ?? [])
    .map((l) => {
      const linked = state.expenses.filter((e) => e.laterId === l.id).sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
      const paid = linked.reduce((s, e) => s + e.amount, 0);
      return { ...l, paid, left: l.total - paid, last: linked[0] };
    })
    .filter((l) => l.last && l.left > 0)
    .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.id - b.id);
}

/** A new expense paying the rest of a pay-later item, split like the last payment towards it. */
export function restExpense(item) {
  const e = item.last;
  let shares = e.shares;
  if (e.splitType === 'exact') {
    // Exact amounts were for the earlier payment: scale them to what's left.
    shares = e.shares.map((s) => ({ ...s, w: Math.floor((s.w * item.left) / e.amount) }));
    const first = shares.find((s) => s.w > 0) ?? shares[0];
    first.w += item.left - shares.reduce((sum, s) => sum + s.w, 0);
  }
  return { ...e, desc: `${item.title} (rest)`.slice(0, 80), amount: item.left, shares, kitty: false };
}

/** What can still be spent on each remaining day, with today's spending already taken off today. */
function dailyAllowance(group, today, total, spent, spentToday) {
  if (!total || !group.tripEnd || today > group.tripEnd) return null;
  const before = group.tripStart && today < group.tripStart;
  const days = daysBetween(before ? group.tripStart : today, group.tripEnd) + 1;
  if (before) return { kind: 'per-day', amount: Math.max(0, Math.floor((total - spent) / days)), days };
  const perDay = Math.floor((total - (spent - spentToday)) / days);
  return { kind: 'today', amount: Math.max(0, perDay - spentToday), over: spentToday > perDay, days };
}

/** The viewer's own budget for this trip: their share of every expense plus their private ones. Null when not set. */
export function myBudgetStatus(state, today) {
  const { group, meId } = state;
  const mine = state.mine ?? { budget: 0, expenses: [] };
  const sum = { spent: 0, today: 0, toPay: 0, skipped: 0, priv: 0 };
  const add = (raw, cur, key, isToday) => {
    if (!raw) return;
    const v = toGroupCurrency(group, raw, cur);
    if (v === null) return void sum.skipped++;
    sum[key] += v;
    if (isToday) sum.today += v;
    return v;
  };
  for (const e of state.expenses) add(e.shares.find((s) => s.m === meId)?.a ?? 0, e.currency, 'spent', e.date === today && !e.laterId);
  for (const p of isOn('private') ? mine.expenses : []) sum.priv += add(p.amount, p.currency, 'spent', p.date === today) ?? 0;
  for (const l of laterItems(state)) {
    const share = l.last.shares.find((s) => s.m === meId)?.a ?? 0;
    add(Math.round((l.left * share) / l.last.amount), l.currency, 'toPay', false);
  }
  const total = mine.budget;
  const used = sum.spent + sum.toPay;
  return {
    currency: group.currency,
    total,
    spent: sum.spent,
    priv: sum.priv,
    toPay: sum.toPay,
    used,
    left: total - used,
    pct: total ? used / total : 0,
    skipped: sum.skipped,
    daily: dailyAllowance(group, today, total, used, sum.today),
  };
}

/** Does this expense count towards the group budget? Not personal buys, nor what the group chose to leave out. */
export const countsInBudget = (group, e) => !isPersonal(e) && e.inBudget !== false && !group.budget?.skip?.includes(e.category);

/**
 * Budget progress in the group currency, counting shared spending only (personal buys are left out,
 * like in Insights, and so are expenses and categories the group leaves out). Money still to pay on
 * pay-later items is already taken off what's left. Returns null when no budget is set.
 */
export function budgetStatus(state, today) {
  const { group } = state;
  const total = group.budget?.total || 0;
  const catBudgets = group.budget?.cats || {};
  if (!total && !Object.keys(catBudgets).length) return null;
  let spent = 0;
  let spentToday = 0;
  let skipped = 0;
  let toPay = 0;
  let leftOut = 0;
  const byCat = {};
  for (const e of state.expenses) {
    if (isPersonal(e)) continue;
    if (!countsInBudget(group, e)) {
      leftOut++;
      continue;
    }
    const v = toGroupCurrency(group, e.amount, e.currency);
    if (v === null) {
      skipped++;
      continue;
    }
    spent += v;
    if (e.date === today && !e.laterId) spentToday += v; // a villa's final payment isn't today's pocket money
    const c = e.category || 'none';
    byCat[c] = (byCat[c] ?? 0) + v;
  }

  for (const l of laterItems(state)) {
    if (!countsInBudget(group, l.last)) continue;
    const v = toGroupCurrency(group, l.left, l.currency);
    if (v === null) continue;
    toPay += v;
    const c = l.last.category || 'none';
    byCat[c] = (byCat[c] ?? 0) + v;
  }
  const used = spent + toPay;
  return {
    currency: group.currency,
    total,
    spent,
    toPay,
    used,
    leftOut,
    left: total - used,
    pct: total ? used / total : 0,
    cats: Object.entries(catBudgets).map(([id, budget]) => ({ id, budget, spent: byCat[id] ?? 0 })),
    skipped,
    daily: dailyAllowance(group, today, total, used, spentToday),
  };
}

/** "good" under 80% of the budget, "warning" up to 100%, "critical" over it. */
export const budgetTone = (spent, budget) => (spent > budget ? 'critical' : spent >= budget * 0.8 ? 'warning' : 'good');

/** The kitty: money put in, spent from it, left, and who put in what (group currency). */
export function kittyStatus(state) {
  const { group } = state;
  if (group.kittyHolder === null || group.kittyHolder === undefined) return null;
  const cur = group.currency;
  const ins = state.payments.filter((p) => p.kind === 'kitty_in' && p.currency === cur);
  const outs = state.expenses.filter((e) => e.kitty && e.currency === cur);
  const put = ins.reduce((s, p) => s + p.amount, 0);
  const spent = outs.reduce((s, e) => s + e.amount, 0);
  const byMember = new Map();
  for (const p of ins) byMember.set(p.from, (byMember.get(p.from) ?? 0) + p.amount);
  const active = state.members.filter((m) => !m.removed);
  const members = active.map((m) => ({ m: m.id, put: byMember.get(m.id) ?? 0 })).sort((a, b) => b.put - a.put);
  const left = put - spent;
  // A top-up suggestion: the average put in so far, per person (rounded up to a whole unit).
  const unit = 10 ** fractionDigits(cur);
  const each = active.length && put ? Math.ceil(put / active.length / unit) * unit : 0;
  return {
    holder: group.kittyHolder,
    currency: cur,
    put,
    spent,
    left,
    members,
    expenses: outs.length,
    low: put > 0 && left <= put * 0.15,
    topUpEach: each,
  };
}

const norm = (s) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Things the group buys again and again ("Chai", "Auto"), most used first, from the last 60 days. */
export function quickPicks(state, today, limit = 6) {
  const since = addDays(today, -60);
  const seen = new Map();
  for (const e of [...state.expenses].sort((a, b) => b.createdAt - a.createdAt)) {
    if (e.date < since || e.pending) continue;
    const k = norm(e.desc);
    const hit = seen.get(k);
    if (hit) hit.count++;
    else seen.set(k, { count: 1, last: e });
  }
  return [...seen.values()]
    .filter((x) => x.count >= 2)
    .sort((a, b) => b.count - a.count || b.last.createdAt - a.last.createdAt)
    .slice(0, limit)
    .map((x) => x.last);
}

/** The most recently added expense (to copy its split). */
export const lastExpense = (state) => [...state.expenses].sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;

/** WhatsApp message nudging someone to settle up. */
export function reminderText({ groupName, debtor, creditor, amount, currency, upi, link }) {
  const money = formatMoney(amount, currency);
  return [
    `Hi ${debtor} 👋 a gentle reminder for "${groupName}": you owe ${creditor} ${money}.`,
    upi ? `UPI: ${upi}` : '',
    `See the details on SplitEasy: ${link}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** WhatsApp with a message ready: straight to that person's chat when their number is known, else pick a chat. */
export const whatsappShare = (text, number = '') => `https://wa.me/${number.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
export const mapsLink = (place) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
