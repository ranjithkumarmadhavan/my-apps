// Pay later (things part paid, with the rest still to pay) and each person's own private budget.
import { useState } from 'react';
import { api } from '../lib/api';
import { categoryOf } from '../lib/categories';
import { linkProps } from '../lib/router';
import { formatMoney, toMajorString, toMinor } from '../lib/money';
import { isOn } from '../lib/switches';
import { budgetTone, daysBetween, laterItems, myBudgetStatus } from '../lib/trip';
import { ADMIN_MEMBER } from '../lib/useGroup';
import { ErrorText, Sheet, formatDate, todayISO, useToast } from '../components/ui.jsx';
import { Progress } from './TripCards.jsx';

// ---------- pay later ----------

function dueText(due) {
  if (!due) return { text: 'No due date', tone: 'muted' };
  const days = daysBetween(todayISO(), due);
  const date = formatDate(due, { day: 'numeric', month: 'short' });
  if (days < 0) return { text: `Was due ${date}`, tone: 'neg' };
  if (days === 0) return { text: 'Due today', tone: 'neg' };
  if (days === 1) return { text: 'Due tomorrow', tone: 'muted' };
  return { text: `Due ${date}`, tone: 'muted' };
}

/** "₹15,000 + $200" */
const totals = (items) => {
  const by = new Map();
  for (const l of items) by.set(l.currency, (by.get(l.currency) ?? 0) + l.left);
  return [...by].map(([c, v]) => formatMoney(v, c)).join(' + ');
};

export function LaterCard({ state, reload }) {
  const [editing, setEditing] = useState(null);
  const items = laterItems(state);
  if (!items.length) return null;
  return (
    <section className="later-card">
      <div className="section-head">
        <h3>⏳ Pay later</h3>
        <strong className="money">{totals(items)}</strong>
      </div>
      <ul className="later-list">
        {items.map((l) => {
          const due = dueText(l.due);
          return (
            <li key={l.id}>
              <button className="later-main" disabled={l.pending} onClick={() => setEditing(l)} aria-label={`Edit ${l.title}`}>
                <span className="row-title">
                  <span aria-hidden>{categoryOf(state, l.last.category).emoji}</span> {l.title}
                </span>
                <span className="small">
                  <strong>{formatMoney(l.left, l.currency)}</strong> <span className="muted">left of {formatMoney(l.total, l.currency)}</span>
                </span>
                <span className={`small ${due.tone}`}>{l.pending ? '⏳ Waiting to sync' : due.text}</span>
              </button>
              {!l.pending && (
                <a className="btn small primary" {...linkProps(`/g/${state.group.id}/expense/new?later=${l.id}`)}>
                  Mark paid
                </a>
              )}
            </li>
          );
        })}
      </ul>
      {editing && <LaterSheet item={editing} groupId={state.group.id} reload={reload} onClose={() => setEditing(null)} />}
    </section>
  );
}

/** One line on the Balances tab: this money isn't in the balances yet. */
export function LaterNote({ state }) {
  const items = laterItems(state);
  if (!items.length) return null;
  return (
    <p className="note later-note">
      <span aria-hidden>⏳</span> {totals(items)} in Pay later isn't counted below until someone pays it.
    </p>
  );
}

function LaterSheet({ item, groupId, reload, onClose }) {
  const toast = useToast();
  const [title, setTitle] = useState(item.title);
  const [totalText, setTotalText] = useState(toMajorString(item.total, item.currency));
  const [due, setDue] = useState(item.due ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action, body, msg) {
    setBusy(true);
    setError('');
    try {
      await api(action, { groupId, id: item.id, ...body });
      toast(msg);
      reload();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  const save = (e) => {
    e.preventDefault();
    const total = toMinor(totalText, item.currency);
    if (!total) return setError('Please enter the full price');
    run('save_later', { version: item.version, title, total, due }, 'Saved');
  };
  const done = () =>
    window.confirm(`Nothing more to pay for “${item.title}”? The ${formatMoney(item.left, item.currency)} left is taken off Pay later. What's already paid stays as it is.`) &&
    run('delete_later', {}, 'Removed from Pay later');

  return (
    <Sheet title="Pay later" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field">
          <span>Name</span>
          <input required maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          <span>Full price ({item.currency})</span>
          <input inputMode="decimal" required value={totalText} onChange={(e) => setTotalText(e.target.value)} />
          <small className="muted">{formatMoney(item.paid, item.currency)} paid so far.</small>
        </label>
        <label className="field">
          <span>
            Due on <span className="muted">(optional)</span>
          </span>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          <small className="muted">Everyone sharing it gets a notification that morning, if they've turned notifications on.</small>
        </label>
        <ErrorText error={error} />
        <button className="btn primary" disabled={busy}>
          Save
        </button>
        <button type="button" className="btn" disabled={busy} onClick={done}>
          Nothing more to pay
        </button>
      </form>
    </Sheet>
  );
}

// ---------- my budget ----------

const canHaveBudget = (state) => state.meId !== ADMIN_MEMBER && isOn('mybudget');

/** Slim line on the Expenses tab, once a personal budget is set. */
export function MyBudgetStrip({ state }) {
  if (!canHaveBudget(state)) return null;
  const b = myBudgetStatus(state, todayISO());
  if (!b.total) return null;
  const money = (v) => formatMoney(v, b.currency);
  return (
    <a className="budget-strip" {...linkProps(`/g/${state.group.id}?tab=insights`)}>
      <span className="budget-strip-text">
        <span>
          🔒 My budget: {b.left >= 0 ? `${money(b.left)} left` : `${money(-b.left)} over`} <span className="muted">of {money(b.total)}</span>
        </span>
        {b.daily?.kind === 'today' && <span className={`small ${b.daily.over ? 'neg' : 'pos'}`}>Today: {money(b.daily.amount)} more</span>}
      </span>
      <Progress value={b.used} max={b.total} tone={budgetTone(b.used, b.total)} label={`${Math.round(b.pct * 100)}% of your budget used.`} />
    </a>
  );
}

export function MyBudgetCard({ state, reload }) {
  const [editing, setEditing] = useState(false);
  if (!canHaveBudget(state)) return null;
  const b = myBudgetStatus(state, todayISO());
  const money = (v) => formatMoney(v, b.currency);
  const tone = budgetTone(b.used, b.total);
  return (
    <section className="insight-card budget-card">
      <div className="section-head">
        <h3>🔒 My budget</h3>
        {b.total > 0 && (
          <button className="link-btn" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </div>
      {b.total ? (
        <>
          <div className="budget-big">
            <strong className={b.left < 0 ? 'neg' : ''}>{money(Math.abs(b.left))}</strong>
            <span className="muted">{b.left >= 0 ? `left of ${money(b.total)}` : `over your ${money(b.total)} budget`}</span>
          </div>
          <Progress value={b.used} max={b.total} tone={tone} label={`${Math.round(b.pct * 100)}% used`} />
          <ul className="my-budget-lines small">
            <li>
              <span>Your share of group expenses</span>
              <span>{money(b.spent - b.priv)}</span>
            </li>
            {b.priv > 0 && (
              <li>
                <span>Your private expenses</span>
                <span>{money(b.priv)}</span>
              </li>
            )}
            {b.toPay > 0 && (
              <li>
                <span>Your share of Pay later</span>
                <span>{money(b.toPay)}</span>
              </li>
            )}
          </ul>
          {b.daily?.kind === 'today' && (
            <p className="small">
              Today you can still spend <strong className={b.daily.over ? 'neg' : 'pos'}>{money(b.daily.amount)}</strong>
            </p>
          )}
          {b.skipped > 0 && (
            <p className="muted small">
              {b.skipped} {b.skipped === 1 ? 'expense is' : 'expenses are'} in other currencies without an exchange rate, so not counted.
            </p>
          )}
          <p className="muted small">Only you can see this.</p>
        </>
      ) : (
        <>
          <p className="muted small">
            Set your own limit for this trip. It counts your share of group expenses{isOn('private') ? ' plus your private ones' : ''}, and only you can see it.
          </p>
          <button className="btn small" onClick={() => setEditing(true)}>
            Set my budget
          </button>
        </>
      )}
      {editing && <MyBudgetSheet state={state} reload={reload} onClose={() => setEditing(false)} />}
    </section>
  );
}

function MyBudgetSheet({ state, reload, onClose }) {
  const toast = useToast();
  const cur = state.group.currency;
  const now = state.mine?.budget ?? 0;
  const [text, setText] = useState(now ? toMajorString(now, cur) : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(amount) {
    setBusy(true);
    setError('');
    try {
      await api('my_budget', { groupId: state.group.id, amount });
      toast(amount ? 'Your budget is saved' : 'Your budget is removed');
      reload();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Sheet title="My budget" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const v = toMinor(text, cur);
          v ? save(v) : setError('Please enter a valid amount');
        }}
      >
        <label className="field">
          <span>For this trip ({cur})</span>
          <input inputMode="decimal" required placeholder="e.g. 20000" value={text} onChange={(e) => setText(e.target.value)} />
          <small className="muted">Only you can see this. The group budget is separate.</small>
        </label>
        <ErrorText error={error} />
        <button className="btn primary" disabled={busy}>
          Save
        </button>
        {now > 0 && (
          <button type="button" className="btn" disabled={busy} onClick={() => save(0)}>
            Remove my budget
          </button>
        )}
      </form>
    </Sheet>
  );
}
