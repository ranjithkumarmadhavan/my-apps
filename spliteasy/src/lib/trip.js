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
  { id: 'checklist', emoji: '✅', label: 'Checklist', blurb: "Packing list and to-dos, with who's doing what" },
  { id: 'polls', emoji: '📊', label: 'Polls', blurb: 'Quick votes: where to eat, what to do next' },
  { id: 'quick', emoji: '⚡', label: 'Quick add', blurb: 'One-tap buttons for things you buy again and again' },
];
export const TRIP_TAB_TOOLS = ['plan', 'docs', 'checklist', 'polls'];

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
 * Budget progress in the group currency, counting shared spending only (personal buys are left out,
 * like in Insights). Returns null when no budget is set.
 */
export function budgetStatus(state, today) {
  const { group } = state;
  const total = group.budget?.total || 0;
  const catBudgets = group.budget?.cats || {};
  if (!total && !Object.keys(catBudgets).length) return null;
  let spent = 0;
  let spentToday = 0;
  let skipped = 0;
  const byCat = {};
  for (const e of state.expenses) {
    if (isPersonal(e)) continue;
    const v = toGroupCurrency(group, e.amount, e.currency);
    if (v === null) {
      skipped++;
      continue;
    }
    spent += v;
    if (e.date === today) spentToday += v;
    const c = e.category || 'none';
    byCat[c] = (byCat[c] ?? 0) + v;
  }

  // What's left for each remaining day of the trip, with today's spending already taken off today.
  let daily = null;
  if (total && group.tripEnd && today <= group.tripEnd) {
    const before = group.tripStart && today < group.tripStart;
    const from = before ? group.tripStart : today;
    const days = daysBetween(from, group.tripEnd) + 1;
    if (before) daily = { kind: 'per-day', amount: Math.max(0, Math.floor((total - spent) / days)), days };
    else {
      const perDay = Math.floor((total - (spent - spentToday)) / days);
      daily = { kind: 'today', amount: Math.max(0, perDay - spentToday), over: spentToday > perDay, days };
    }
  }
  return {
    currency: group.currency,
    total,
    spent,
    left: total - spent,
    pct: total ? spent / total : 0,
    cats: Object.entries(catBudgets).map(([id, budget]) => ({ id, budget, spent: byCat[id] ?? 0 })),
    skipped,
    daily,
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
