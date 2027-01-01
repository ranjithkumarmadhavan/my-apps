// Trip summary as a 1080×1350 PNG (a good size for WhatsApp and Instagram), drawn on a canvas on the
// device. Always light, so it looks the same for whoever receives it.
import { balances, combine, formatMoney, settlePlan } from './money.js';
import { buildInsights, currencyOptions, UNCATEGORIZED } from './insights.js';
import { categoryOf } from './categories.js';
import { daysBetween } from './trip.js';

const W = 1080;
const H = 1350;
// Same fixed category colours as the Insights donut (light steps).
const CAT = {
  food: ['#f47230', '🍽️', 'Food'],
  travel: ['#257de0', '🚕', 'Travel'],
  stay: ['#6a4ce2', '🏨', 'Stay'],
  shopping: ['#ee7fac', '🛍️', 'Shopping'],
  fun: ['#f2a600', '🎉', 'Fun'],
  bills: ['#00b894', '🧾', 'Bills'],
  other: ['#008a17', '📦', 'Other'],
  [UNCATEGORIZED]: ['#a3aca8', '🧾', 'No category'],
};
// A group's own category: one shared slate, told apart by its emoji and name.
const look = (state, id) => {
  const own = CAT[id] ? null : categoryOf(state, id);
  return CAT[id] ?? (own.id ? ['#4b5a66', own.emoji, own.label] : CAT[UNCATEGORIZED]);
};
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const fmtDate = (iso, opts) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', opts);
};

/** The numbers on the card. */
export function summaryData(state) {
  const { group } = state;
  const { used, canCombine } = currencyOptions(state);
  const view = canCombine ? 'all' : used.includes(group.currency) ? group.currency : used[0];
  const ins = view ? buildInsights(state, view, false) : null;
  const first = group.tripStart || ins?.firstDate;
  const last = group.tripEnd || ins?.lastDate;
  const days = first && last ? daysBetween(first, last) + 1 : 0;
  const byCur = balances(state.expenses, state.payments);
  const net = view === 'all' ? combine(byCur, group.currency, group.rates) : byCur[view];
  const left = net ? settlePlan(net).length : 0;
  const people = state.members.filter((m) => !m.removed).length;
  const name = (id) => state.members.find((m) => m.id === id)?.name ?? 'Someone';
  const topPayer = ins?.people.slice().sort((a, b) => b.paid - a.paid)[0];
  return {
    title: group.name,
    emoji: group.emoji,
    currency: ins?.currency ?? group.currency,
    total: ins?.total ?? 0,
    count: ins?.count ?? 0,
    people,
    days,
    perPerson: people ? Math.round((ins?.total ?? 0) / people) : 0,
    perDay: days ? Math.round((ins?.total ?? 0) / days) : 0,
    dates: first && last ? (first === last ? fmtDate(first, { day: 'numeric', month: 'short', year: 'numeric' }) : `${fmtDate(first, { day: 'numeric', month: 'short' })} – ${fmtDate(last, { day: 'numeric', month: 'short', year: 'numeric' })}`) : '',
    cats: (ins?.categories ?? []).slice(0, 5).map((c) => ({ ...c, look: look(state, c.id) })),
    biggest: ins?.top?.[0]?.e ?? null,
    biggestValue: ins?.top?.[0]?.v ?? 0,
    topPayer: topPayer && topPayer.paid > 0 ? { name: name(topPayer.m), paid: topPayer.paid } : null,
    left,
  };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return `${t}…`;
}

export function drawSummary(canvas, d) {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const money = (v) => formatMoney(v, d.currency);

  // background
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#0f9d6b');
  g.addColorStop(1, '#0a6b49');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // header
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `110px ${FONT}`;
  ctx.fillText(d.emoji, 72, 160);
  ctx.font = `700 68px ${FONT}`;
  ctx.fillText(fitText(ctx, d.title, W - 144), 72, 252);
  ctx.font = `400 36px ${FONT}`;
  ctx.globalAlpha = 0.85;
  const sub = [d.dates, d.days > 1 ? `${d.days} days` : '', `${d.people} ${d.people === 1 ? 'person' : 'people'}`].filter(Boolean).join(' · ');
  ctx.fillText(fitText(ctx, sub, W - 144), 72, 306);
  ctx.globalAlpha = 1;

  // total
  ctx.font = `800 104px ${FONT}`;
  ctx.fillText(fitText(ctx, money(d.total), W - 144), 72, 426);
  ctx.font = `400 36px ${FONT}`;
  ctx.globalAlpha = 0.85;
  ctx.fillText(`spent together on ${d.count} ${d.count === 1 ? 'expense' : 'expenses'}`, 72, 476);
  ctx.globalAlpha = 1;

  // stat pills
  const stats = [
    ['Per person', money(d.perPerson)],
    ...(d.days > 1 ? [['Per day', money(d.perDay)]] : []),
  ];
  let x = 72;
  for (const [label, value] of stats) {
    ctx.font = `700 40px ${FONT}`;
    const w = Math.max(ctx.measureText(value).width, 200) + 56;
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    roundRect(ctx, x, 512, w, 124, 24);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `400 28px ${FONT}`;
    ctx.globalAlpha = 0.85;
    ctx.fillText(label, x + 28, 558);
    ctx.globalAlpha = 1;
    ctx.font = `700 40px ${FONT}`;
    ctx.fillText(value, x + 28, 610);
    x += w + 20;
  }

  // white card: where the money went
  const cy = 668;
  const ch = 450;
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, 48, cy, W - 96, ch, 36);
  ctx.fill();
  ctx.fillStyle = '#121816';
  ctx.font = `700 38px ${FONT}`;
  ctx.fillText('Where the money went', 96, cy + 70);
  const max = Math.max(1, ...d.cats.map((c) => c.total));
  let y = cy + 118;
  for (const c of d.cats) {
    const [color, emoji, label] = c.look;
    ctx.font = `400 32px ${FONT}`;
    ctx.fillStyle = '#121816';
    ctx.fillText(`${emoji} ${label}`, 96, y + 10);
    ctx.textAlign = 'right';
    ctx.font = `600 32px ${FONT}`;
    ctx.fillText(money(c.total), W - 96, y + 10);
    ctx.textAlign = 'left';
    const bw = ((W - 192) * c.total) / max;
    ctx.fillStyle = '#eef2f0';
    roundRect(ctx, 96, y + 26, W - 192, 14, 7);
    ctx.fill();
    ctx.fillStyle = color;
    roundRect(ctx, 96, y + 26, Math.max(14, bw), 14, 7);
    ctx.fill();
    y += 66;
  }
  if (!d.cats.length) {
    ctx.font = `400 32px ${FONT}`;
    ctx.fillStyle = '#5c6863';
    ctx.fillText('No shared expenses yet', 96, y + 10);
  }

  // highlights
  ctx.fillStyle = '#ffffff';
  ctx.font = `400 32px ${FONT}`;
  let hy = cy + ch + 58;
  const lines = [];
  if (d.biggest) lines.push(`💰 Biggest: ${d.biggest.desc} · ${money(d.biggestValue)}`);
  if (d.topPayer) lines.push(`🙌 ${d.topPayer.name} paid the most · ${money(d.topPayer.paid)}`);
  lines.push(d.left ? `🤝 ${d.left} ${d.left === 1 ? 'payment' : 'payments'} left to settle up` : '✅ Everyone is settled up');
  for (const l of lines.slice(0, 3)) {
    ctx.fillText(fitText(ctx, l, W - 144), 72, hy);
    hy += 46;
  }

  // footer
  ctx.globalAlpha = 0.75;
  ctx.font = `500 26px ${FONT}`;
  ctx.fillText('Split with SplitEasy · apps.ranjithkumarmadhavan.com', 72, H - 28);
  ctx.globalAlpha = 1;
}

export function summaryBlob(state) {
  const canvas = document.createElement('canvas');
  drawSummary(canvas, summaryData(state));
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

export const summaryFileName = (state) => `${state.group.name.replace(/[^\w\- ]+/g, '').trim() || 'trip'} - SplitEasy summary.png`;
