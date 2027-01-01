// Cards and sheets for the optional trip tools: turning them on (any time, mid-trip too), the budget,
// the shared kitty, quick add, changes waiting to sync, and a closed trip.
import { useState } from 'react';
import { api } from '../lib/api';
import { categoriesOf, categoryOf } from '../lib/categories';
import { fullUrl, linkProps } from '../lib/router';
import { formatMoney, toMajorString, toMinor } from '../lib/money';
import { people } from '../lib/useGroup';
import { send, discard, keepMine } from '../lib/outbox';
import { isOn } from '../lib/switches';
import { TOOLS, budgetStatus, budgetTone, hasTool, kittyStatus, quickPicks, whatsappShare } from '../lib/trip';
import { Avatar, ErrorText, Sheet, formatDate, todayISO, useToast } from '../components/ui.jsx';

const TONE_LABEL = { good: 'On track', warning: 'Getting close', critical: 'Over budget' };

// ---------- turning tools on ----------

const hintKey = (gid) => `spliteasy:tools-hint:${gid}`;

/** One-time card on the Expenses tab telling a group the trip tools exist. */
export function ToolsHint({ state, onOpen }) {
  const key = hintKey(state.group.id);
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return true;
    }
  });
  if (hidden || state.group.features?.length || state.group.closedAt) return null;
  const hide = () => {
    try {
      localStorage.setItem(key, '1');
    } catch {
      // storage blocked
    }
    setHidden(true);
  };
  return (
    <section className="tools-hint">
      <span className="tools-hint-emoji" aria-hidden>
        🧳
      </span>
      <div>
        <strong>Trip tools</strong>
        <p className="muted small">Budget, shared kitty, day plan, tickets, must-try food, checklist and polls. Turn on only what you need, even mid-trip.</p>
        <button className="btn small primary" onClick={onOpen}>
          See trip tools
        </button>
      </div>
      <button className="chip-x" aria-label="Hide this tip" onClick={hide}>
        ×
      </button>
    </section>
  );
}

export function TripToolsSheet({ state, reload, onClose }) {
  const toast = useToast();
  const { group } = state;
  const { active, name } = people(state);
  const cur = group.currency;
  const [features, setFeatures] = useState(new Set(group.features ?? []));
  const [start, setStart] = useState(group.tripStart ?? '');
  const [end, setEnd] = useState(group.tripEnd ?? '');
  const [total, setTotal] = useState(group.budget?.total ? toMajorString(group.budget.total, cur) : '');
  const [cats, setCats] = useState(() =>
    Object.fromEntries(Object.entries(group.budget?.cats ?? {}).map(([c, v]) => [c, toMajorString(v, cur)])),
  );
  const [showCats, setShowCats] = useState(Object.keys(group.budget?.cats ?? {}).length > 0);
  const [skip, setSkip] = useState(new Set(group.budget?.skip ?? []));
  const [holder, setHolder] = useState(group.kittyHolder ?? state.meId ?? active[0]?.id);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const flip = (id) => {
    const s = new Set(features);
    s.has(id) ? s.delete(id) : s.add(id);
    setFeatures(s);
  };
  const minor = (t) => (String(t).trim() === '' ? 0 : toMinor(t, cur));

  async function save(e) {
    e.preventDefault();
    setError('');
    const body = { groupId: group.id, features: TOOLS.map((t) => t.id).filter((t) => features.has(t)), tripStart: start, tripEnd: end };
    if (features.has('budget')) {
      const t = minor(total);
      const c = Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, minor(v)]));
      if (t === null || Object.values(c).some((v) => v === null)) return setError('Please check the budget amounts');
      body.budget = { total: t, cats: c, skip: [...skip] };
    }
    if (features.has('kitty') && holder !== group.kittyHolder && holder) {
      const k = kittyStatus(state);
      if (k && k.left > 0 && !window.confirm(`${formatMoney(k.left, cur)} is left in the kitty. It'll be recorded as handed over from ${name(k.holder)} to ${name(holder)}.`)) return;
      body.kittyHolder = holder;
    }
    setBusy(true);
    try {
      await api('trip_settings', body);
      toast('Trip tools saved');
      reload();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Sheet title="Trip tools" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <p className="muted small">Turn on what helps this trip. You can change this any time, and turning a tool off keeps its data.</p>
        <ul className="tool-list">
          {TOOLS.filter((t) => isOn(t.id)).map((t) => (
            <li key={t.id}>
              <label className="tool-row">
                <span className="tool-emoji" aria-hidden>
                  {t.emoji}
                </span>
                <span className="row-main">
                  <span className="row-title">{t.label}</span>
                  <span className="row-sub">{t.blurb}</span>
                </span>
                <input type="checkbox" className="switch" checked={features.has(t.id)} onChange={() => flip(t.id)} />
              </label>
            </li>
          ))}
        </ul>

        <fieldset className="field">
          <legend>Trip dates (optional)</legend>
          <small className="muted">Used for the daily budget, day numbers in the plan and the trip summary.</small>
          <div className="two-col">
            <label className="field">
              <span>From</span>
              <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="field">
              <span>To</span>
              <input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
            </label>
          </div>
        </fieldset>

        {features.has('budget') && (
          <fieldset className="field box">
            <legend>🎯 Budget in {cur}</legend>
            <label className="field">
              <span>For the whole trip</span>
              <input inputMode="decimal" placeholder="e.g. 50000" value={total} onChange={(e) => setTotal(e.target.value)} />
            </label>
            {showCats ? (
              <div className="cat-budgets">
                {categoriesOf(state).map((c) => (
                  <label key={c.id} className="rate-row">
                    <span>
                      {c.emoji} {c.label}
                    </span>
                    <input inputMode="decimal" placeholder="no limit" value={cats[c.id] ?? ''} onChange={(e) => setCats({ ...cats, [c.id]: e.target.value })} />
                    <span>{cur}</span>
                  </label>
                ))}
              </div>
            ) : (
              <button type="button" className="link-btn" onClick={() => setShowCats(true)}>
                + Limits per category (optional)
              </button>
            )}
            <div className="field">
              <span>Leave out of the budget</span>
              <div className="chip-row">
                {categoriesOf(state).map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    className={`chip ${skip.has(c.id) ? 'on' : ''}`}
                    aria-pressed={skip.has(c.id)}
                    onClick={() => {
                      const s = new Set(skip);
                      s.has(c.id) ? s.delete(c.id) : s.add(c.id);
                      setSkip(s);
                    }}
                  >
                    {c.emoji} {c.label}
                  </button>
                ))}
              </div>
            </div>
            <small className="muted">
              Counts shared spending. Personal buys (only one person shares in them) are left out, and you can leave out a single expense on its own page.
            </small>
          </fieldset>
        )}

        {features.has('kitty') && (
          <fieldset className="field box">
            <legend>👛 Kitty</legend>
            <label className="field">
              <span>Who holds the cash?</span>
              <select value={holder ?? ''} onChange={(e) => setHolder(Number(e.target.value))}>
                {active.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.isMe ? `${m.name} (you)` : m.name}
                  </option>
                ))}
              </select>
            </label>
            <small className="muted">Money put in counts as paid to the holder, and spending from the kitty as paid by the holder, so balances stay right.</small>
          </fieldset>
        )}

        <ErrorText error={error} />
        <button className="btn primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </form>
    </Sheet>
  );
}

// ---------- budget ----------

export function Progress({ value, max, tone, label }) {
  const pct = max ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="progress" role="img" aria-label={label}>
      <span className={`tone-${tone}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Slim line on the Expenses tab. */
export function BudgetStrip({ state }) {
  if (!hasTool(state, 'budget')) return null;
  const b = budgetStatus(state, todayISO());
  if (!b || !b.total) return null;
  const tone = budgetTone(b.used, b.total);
  const money = (v) => formatMoney(v, b.currency);
  return (
    <a className="budget-strip" {...linkProps(`/g/${state.group.id}?tab=insights`)}>
      <span className="budget-strip-text">
        <span>
          🎯 {b.left >= 0 ? `${money(b.left)} left` : `${money(-b.left)} over`} <span className="muted">of {money(b.total)}</span>
        </span>
        {b.daily?.kind === 'today' && <span className={`small ${b.daily.over ? 'neg' : 'pos'}`}>Today: {money(b.daily.amount)} more</span>}
      </span>
      <Progress value={b.used} max={b.total} tone={tone} label={`${Math.round(b.pct * 100)}% of the budget used. ${TONE_LABEL[tone]}.`} />
    </a>
  );
}

/** Full budget card at the top of Insights. */
export function BudgetCard({ state, onEdit }) {
  if (!hasTool(state, 'budget')) return null;
  const b = budgetStatus(state, todayISO());
  const money = (v) => formatMoney(v, state.group.currency);
  if (!b) {
    return (
      <section className="insight-card">
        <h3>🎯 Budget</h3>
        <p className="muted">No budget set yet.</p>
        <button className="btn small" onClick={onEdit}>
          Set a budget
        </button>
      </section>
    );
  }
  const tone = b.total ? budgetTone(b.used, b.total) : 'good';
  return (
    <section className="insight-card budget-card">
      <div className="section-head">
        <h3>🎯 Budget</h3>
        <button className="link-btn" onClick={onEdit}>
          Edit
        </button>
      </div>
      {b.total > 0 && (
        <>
          <div className="budget-big">
            <strong className={b.left < 0 ? 'neg' : ''}>{b.left >= 0 ? money(b.left) : money(-b.left)}</strong>
            <span className="muted">{b.left >= 0 ? `left of ${money(b.total)}` : `over the ${money(b.total)} budget`}</span>
          </div>
          <Progress value={b.used} max={b.total} tone={tone} label={`${Math.round(b.pct * 100)}% used`} />
          <p className="budget-meta">
            <span className={`tone-text-${tone}`}>
              {tone === 'good' ? '✓' : '!'} {TONE_LABEL[tone]}
            </span>
            <span className="muted">
              {money(b.spent)} spent{b.toPay > 0 && ` + ${money(b.toPay)} to pay later`} · {Math.round(b.pct * 100)}%
            </span>
          </p>
          {b.daily && (
            <div className="today-box">
              {b.daily.kind === 'today' ? (
                <>
                  <span className="muted small">Today you can still spend</span>
                  <strong className={b.daily.over ? 'neg' : 'pos'}>{money(b.daily.amount)}</strong>
                  <span className="muted small">
                    {b.daily.over ? "Today's spending is over the daily share. " : ''}
                    {b.daily.days === 1 ? 'Last day of the trip.' : `${b.daily.days} days to go, including today.`}
                  </span>
                </>
              ) : (
                <>
                  <span className="muted small">Per day during the trip</span>
                  <strong>{money(b.daily.amount)}</strong>
                  <span className="muted small">over {b.daily.days} days</span>
                </>
              )}
            </div>
          )}
          {!state.group.tripEnd && <p className="muted small">Add trip dates to see how much you can spend each day.</p>}
        </>
      )}
      {b.cats.length > 0 && (
        <ul className="cat-budget-list">
          {b.cats.map((c) => {
            const t = budgetTone(c.spent, c.budget);
            const l = categoryOf(state, c.id);
            return (
              <li key={c.id}>
                <span className="cat-budget-head">
                  <span>
                    {l.emoji} {l.label}
                  </span>
                  <span className="small">
                    <span className={t === 'critical' ? 'neg' : ''}>{money(c.spent)}</span> <span className="muted">/ {money(c.budget)}</span>
                  </span>
                </span>
                <Progress value={c.spent} max={c.budget} tone={t} label={`${l.label}: ${TONE_LABEL[t]}`} />
              </li>
            );
          })}
        </ul>
      )}
      {b.leftOut > 0 && (
        <p className="muted small">
          {b.leftOut} {b.leftOut === 1 ? 'expense is' : 'expenses are'} left out of the budget.
        </p>
      )}
      {b.skipped > 0 && (
        <p className="muted small">
          {b.skipped} {b.skipped === 1 ? 'expense is' : 'expenses are'} in other currencies without an exchange rate, so not counted. Set rates in group settings.
        </p>
      )}
    </section>
  );
}

// ---------- kitty ----------

export function KittyCard({ state, reload, onSetup }) {
  const [adding, setAdding] = useState(false);
  const k = kittyStatus(state);
  if (!hasTool(state, 'kitty')) return null;
  const { name } = people(state);
  const { group } = state;
  if (!k) {
    return (
      <section className="kitty-card">
        <h3>👛 Shared kitty</h3>
        <p className="muted small">Choose who holds the cash to start the kitty.</p>
        <button className="btn small primary" onClick={onSetup}>
          Set up the kitty
        </button>
      </section>
    );
  }
  const money = (v) => formatMoney(v, k.currency);
  const topUp = whatsappShare(
    `👛 Kitty for "${group.name}" is down to ${money(Math.max(0, k.left))}. Please add ${money(k.topUpEach)} each to ${name(k.holder) === 'You' ? 'me' : name(k.holder)}.\n${fullUrl(`/g/${group.id}?tab=balances`)}`,
  );
  return (
    <section className={`kitty-card ${k.low ? 'low' : ''}`}>
      <div className="section-head">
        <h3>👛 Kitty</h3>
        <span className="muted small">held by {name(k.holder)}</span>
      </div>
      <div className="budget-big">
        <strong className={k.left < 0 ? 'neg' : ''}>{money(k.left)}</strong>
        <span className="muted">left</span>
      </div>
      <p className="muted small">
        {money(k.put)} put in · {money(k.spent)} spent from it
      </p>
      {k.low && (
        <p className="note warn small">
          {k.left <= 0 ? `The kitty is empty${k.left < 0 ? ` and ${name(k.holder)} has covered ${money(-k.left)}` : ''}.` : 'The kitty is running low.'} Time for a top-up of about{' '}
          {money(k.topUpEach)} each.
        </p>
      )}
      <ul className="kitty-people">
        {k.members.map((x) => (
          <li key={x.m}>
            <Avatar name={state.members.find((m) => m.id === x.m)?.name ?? '?'} size={24} />
            <span>{name(x.m)}</span>
            <span className={x.put ? '' : 'muted'}>{x.put ? money(x.put) : 'nothing yet'}</span>
          </li>
        ))}
      </ul>
      <div className="row-buttons">
        <button className="btn small primary" onClick={() => setAdding(true)}>
          + Add money
        </button>
        <a className="btn small" {...linkProps(`/g/${group.id}/expense/new?kitty=1`)}>
          Spend from kitty
        </a>
        {k.low && (
          <a className="btn small" href={topUp} target="_blank" rel="noreferrer">
            Ask for a top-up
          </a>
        )}
      </div>
      <p className="muted small kitty-foot">What's left is counted in the balances below, so settling up shares it out fairly.</p>
      {adding && <KittyMoneySheet state={state} holder={k.holder} reload={reload} onClose={() => setAdding(false)} />}
    </section>
  );
}

function KittyMoneySheet({ state, holder, reload, onClose }) {
  const toast = useToast();
  const { group } = state;
  const { active, name } = people(state);
  const cur = group.currency;
  const [from, setFrom] = useState(active.some((m) => m.id === state.meId) ? state.meId : active[0]?.id);
  const [amountText, setAmountText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = toMinor(amountText, cur);

  async function save(e) {
    e.preventDefault();
    if (!amount) return setError('Please enter a valid amount');
    setBusy(true);
    setError('');
    try {
      const res = await send('save_payment', { groupId: group.id, kind: 'kitty_in', from, to: holder, currency: cur, amount, date: todayISO(), note: '' });
      toast(res.queued ? "Saved on this phone. It'll sync when you're back online." : 'Added to the kitty');
      reload();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Sheet title="Add money to the kitty" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field">
          <span>Who put money in?</span>
          <select value={from} onChange={(e) => setFrom(Number(e.target.value))}>
            {active.map((m) => (
              <option key={m.id} value={m.id}>
                {m.isMe ? `${m.name} (you)` : m.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Amount ({cur})</span>
          <input className="amount-input" inputMode="decimal" required placeholder="0" value={amountText} onChange={(e) => setAmountText(e.target.value)} autoFocus />
        </label>
        <p className="muted small">
          {from === holder ? `${name(holder)} hold${name(holder) === 'You' ? '' : 's'} the kitty, so this is their own share going in.` : `Given to ${name(holder)}, who holds the kitty.`}
        </p>
        <ErrorText error={error} />
        <button className="btn primary" disabled={busy}>
          {busy ? 'Saving…' : 'Add to kitty'}
        </button>
      </form>
    </Sheet>
  );
}

// ---------- quick add ----------

export function QuickStrip({ state }) {
  if (!hasTool(state, 'quick') || state.group.closedAt) return null;
  const picks = quickPicks(state, todayISO());
  return (
    <div className="quick-picks">
      <span className="muted small">⚡ Quick add</span>
      {picks.length ? (
        <div className="chip-row">
          {picks.map((e) => (
            <a key={e.id} className="chip" {...linkProps(`/g/${state.group.id}/expense/new?from=${e.id}`)}>
              {e.desc} · {formatMoney(e.amount, e.currency)}
            </a>
          ))}
        </div>
      ) : (
        <span className="muted small">Things you add twice show up here as one-tap buttons.</span>
      )}
    </div>
  );
}

// ---------- offline changes ----------

const describe = (it, state) => {
  const b = it.body;
  if (it.action === 'save_payment') return b.kind === 'kitty_in' ? 'Money added to the kitty' : 'A payment';
  if (it.action === 'save_my_note') return `Your private note on “${state.expenses.find((e) => e.id === b.id)?.desc ?? 'an expense'}”`;
  if (it.action === 'delete_private') return 'Deleting a private expense';
  if (it.action === 'delete_expense') return `Deleting “${state.expenses.find((e) => e.id === b.id)?.desc ?? 'an expense'}”`;
  return `“${b.desc}”`;
};

/** "3 changes waiting to sync" and the "Needs your attention" cards for clashes. */
export function SyncCards({ state, queue }) {
  const waiting = queue.filter((x) => x.status === 'pending').length;
  const problems = queue.filter((x) => x.status !== 'pending');
  if (!waiting && !problems.length) return null;
  return (
    <>
      {waiting > 0 && (
        <p className="sync-note" role="status">
          <span aria-hidden>⏳</span> {waiting} {waiting === 1 ? 'change' : 'changes'} saved on this phone, waiting to sync.
        </p>
      )}
      {problems.map((it) => (
        <section key={it.cid} className="attention-card" role="alert">
          <strong>Needs your attention</strong>
          <p className="small">
            {describe(it, state)}:{' '}
            {it.status === 'conflict'
              ? it.error?.includes('deleted')
                ? 'someone deleted this while you were offline.'
                : 'someone else changed this while you were offline.'
              : `couldn't be saved. ${it.error}`}
          </p>
          {it.status === 'conflict' && it.action === 'save_expense' && (() => {
            const theirs = state.expenses.find((e) => e.id === it.body.id);
            return (
              <p className="small compare">
                <span>
                  Yours: {it.body.desc} · {formatMoney(it.body.amount, it.body.currency)}
                </span>
                <span>{theirs ? `Theirs: ${theirs.desc} · ${formatMoney(theirs.amount, theirs.currency)}` : 'Theirs: deleted'}</span>
              </p>
            );
          })()}
          <div className="row-buttons">
            {it.status === 'conflict' && (
              <button className="btn small primary" onClick={() => keepMine(it.cid, state)}>
                Keep mine
              </button>
            )}
            <button className="btn small" onClick={() => discard(it.cid)}>
              {it.status === 'conflict' ? 'Keep theirs' : 'Discard'}
            </button>
          </div>
        </section>
      ))}
    </>
  );
}

// ---------- closed trip ----------

export function ClosedBanner({ state, reload, onShare }) {
  const toast = useToast();
  if (!state.group.closedAt) return null;
  async function reopen() {
    try {
      await api('close_group', { id: state.group.id, closed: false });
      toast('Trip reopened');
      reload();
    } catch (e) {
      toast(e.message, 'err');
    }
  }
  return (
    <section className="closed-banner">
      <span aria-hidden>🏁</span>
      <div>
        <strong>This trip is closed</strong>
        <p className="muted small">Closed on {formatDate(new Date(state.group.closedAt * 1000).toISOString().slice(0, 10), { dateStyle: 'medium' })}. Everything stays readable.</p>
        <div className="row-buttons">
          {onShare && (
            <button className="btn small" onClick={onShare}>
              Share summary
            </button>
          )}
          <button className="btn small" onClick={reopen}>
            Reopen
          </button>
        </div>
      </div>
    </section>
  );
}
