import { useMemo, useState } from 'react';
import { buildInsights, currencyOptions, UNCATEGORIZED } from '../lib/insights';
import { formatMoney } from '../lib/money';
import { linkProps } from '../lib/router';
import { ADMIN_MEMBER, people as lookup } from '../lib/useGroup';
import { categoryOf } from '../lib/categories';
import { Segmented, formatDate } from '../components/ui.jsx';

// Every category keeps its own colour whatever its rank (see --cat-* in styles.css).
// A group's own categories share one slate colour; their emoji and name tell them apart.
const NONE = { id: UNCATEGORIZED, label: 'Uncategorized', emoji: '❔' };
const catColor = (id) => `var(--cat-${id}, var(--cat-own))`;
const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

// The simpler Insights, shown when the admin has switched "insights_filters" off (see InsightsTab.jsx).
export default function InsightsClassic({ state }) {
  const { used, canCombine } = currencyOptions(state);
  const curOptions = [...(canCombine ? [{ value: 'all', label: `All in ${state.group.currency}` }] : []), ...used.map((c) => ({ value: c, label: c }))];
  const [view, setView] = useState(curOptions[0]?.value);
  const current = curOptions.some((o) => o.value === view) ? view : curOptions[0]?.value;
  const adminView = state.meId === ADMIN_MEMBER;
  const [who, setWho] = useState('everyone');
  const mine = who === 'me' && !adminView;
  const data = useMemo(() => current && buildInsights(state, current, mine), [state, current, mine]);
  const { name } = lookup(state);
  const cat = (id) => (id === UNCATEGORIZED || !categoryOf(state, id).id ? NONE : categoryOf(state, id));

  if (!data || (!data.count && !data.personal.length)) {
    return (
      <div className="empty">
        <span className="empty-emoji" aria-hidden>
          📊
        </span>
        <p>
          <strong>{mine ? 'Nothing for you here yet.' : 'No insights yet.'}</strong>
          <br />
          Add a few expenses with a category, and you'll see where the money goes.
        </p>
      </div>
    );
  }

  const money = (v) => formatMoney(v, data.currency);
  return (
    <div className="insights">
      <div className="insight-filters">
        {!adminView && (
          <Segmented
            label="Whose spending"
            value={who}
            onChange={setWho}
            options={[
              { value: 'everyone', label: 'Everyone' },
              { value: 'me', label: 'Just me' },
            ]}
          />
        )}
        {curOptions.length > 1 && <Segmented label="Currency" value={current} options={curOptions} onChange={setView} />}
      </div>
      {used.length > 1 && !canCombine && (
        <p className="muted small">Set exchange rates in group settings (⋯ at the top) to see all currencies together.</p>
      )}

      {data.count > 0 && (
        <>
          <section className="stat-grid insight-stats">
            <div className="stat-card wide">
              <span className="muted">{mine ? 'Your share of group spending' : 'Group spending'}</span>
              <strong className="money">{money(data.total)}</strong>
              <span className="muted small">
                {data.count} {data.count === 1 ? 'expense' : 'expenses'} · {formatDate(data.firstDate, { day: 'numeric', month: 'short' })}
                {data.lastDate !== data.firstDate && ` – ${formatDate(data.lastDate, { day: 'numeric', month: 'short', year: 'numeric' })}`}
              </span>
            </div>
            <div className="stat-card">
              <span className="muted">Per day</span>
              <strong className="money">{money(data.perDay)}</strong>
              <span className="muted small">
                over {data.days} {data.days === 1 ? 'day' : 'days'}
              </span>
            </div>
            {!mine && (
              <div className="stat-card">
                <span className="muted">Per person</span>
                <strong className="money">{money(data.perPerson)}</strong>
                <span className="muted small">on average</span>
              </div>
            )}
          </section>

          <CategoryCard cat={cat} data={data} money={money} groupId={state.group.id} />
          <TimelineCard data={data} money={money} />
          {!mine && data.people.length > 1 && <PaidCard data={data} money={money} name={name} />}
          <TopCard cat={cat} data={data} money={money} groupId={state.group.id} />
        </>
      )}
      {data.personal.length > 0 && <PersonalCard data={data} money={money} name={name} groupId={state.group.id} mine={mine} />}
    </div>
  );
}

function Card({ title, sub, children }) {
  return (
    <section className="insight-card">
      <h3>{title}</h3>
      {sub && <p className="muted small">{sub}</p>}
      {children}
    </section>
  );
}

function ExpenseLinks({ rows, money, groupId }) {
  return (
    <ul className="mini-list">
      {rows.map(({ e, v }) => (
        <li key={e.id}>
          <a {...linkProps(`/g/${groupId}/expense/${e.id}`)}>
            <span className="row-title">{e.desc}</span>
            <span className="muted small">{formatDate(e.date, { day: 'numeric', month: 'short' })}</span>
            <span className="money">{money(v)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

// ---------- by category: donut + list (the list doubles as the legend and the table) ----------

function CategoryCard({ cat, data, money, groupId }) {
  const [open, setOpen] = useState(null);
  const R = 15.9155; // circumference 100, so dash lengths are percentages
  const GAP = data.categories.length > 1 ? 0.6 : 0;
  let offset = 0;
  const top = data.categories[0];

  return (
    <Card title="Where the money went">
      <div className="donut-row">
        <svg className="donut" viewBox="0 0 42 42" role="img" aria-label={`Spending by category. Biggest: ${cat(top.id).label}, ${pct(top.total, data.total)}%`}>
          <circle cx="21" cy="21" r={R} fill="none" className="donut-track" strokeWidth="6" />
          {data.categories.map((c) => {
            const len = (c.total / data.total) * 100;
            const seg = (
              <circle
                key={c.id}
                cx="21"
                cy="21"
                r={R}
                fill="none"
                strokeWidth={open === c.id ? 7.5 : 6}
                style={{ stroke: catColor(c.id) }}
                strokeDasharray={`${Math.max(len - GAP, 0.01)} ${100 - Math.max(len - GAP, 0.01)}`}
                strokeDashoffset={25 - offset}
                className={open && open !== c.id ? 'dim' : ''}
                onClick={() => setOpen(open === c.id ? null : c.id)}
              >
                <title>{`${cat(c.id).label}: ${money(c.total)} (${pct(c.total, data.total)}%)`}</title>
              </circle>
            );
            offset += len;
            return seg;
          })}
        </svg>
        <div className="donut-centre">
          <span className="muted small">{open ? cat(open).label : 'Top'}</span>
          <strong>{cat(open ?? top.id).emoji}</strong>
          <span className="small">{pct(data.categories.find((c) => c.id === (open ?? top.id)).total, data.total)}%</span>
        </div>
      </div>
      <ul className="cat-list">
        {data.categories.map((c) => (
          <li key={c.id} className={open === c.id ? 'open' : ''}>
            <button type="button" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
              <span className="swatch" style={{ background: catColor(c.id) }} aria-hidden />
              <span className="cat-name">
                {cat(c.id).emoji} {cat(c.id).label}
                <span className="bar" aria-hidden>
                  <span style={{ width: `${pct(c.total, data.categories[0].total)}%`, background: catColor(c.id) }} />
                </span>
              </span>
              <span className="cat-amount">
                <span className="money">{money(c.total)}</span>
                <span className="muted small">{pct(c.total, data.total)}%</span>
              </span>
            </button>
            {open === c.id && <ExpenseLinks rows={c.items} money={money} groupId={groupId} />}
          </li>
        ))}
      </ul>
      {data.uncategorized > 0 && (
        <p className="muted small">
          {data.uncategorized} {data.uncategorized === 1 ? 'expense has' : 'expenses have'} no category. Open {data.uncategorized === 1 ? 'it' : 'them'} and
          pick one for a clearer picture.
        </p>
      )}
    </Card>
  );
}

// ---------- over time ----------

function TimelineCard({ data, money }) {
  const [sel, setSel] = useState(null);
  if (data.timeline.length < 2) return null;
  const max = Math.max(...data.timeline.map((t) => t.total));
  const label = (t, long) =>
    t.monthly
      ? formatDate(`${t.key}-01`, { month: long ? 'long' : 'short', ...(long ? { year: 'numeric' } : {}) })
      : formatDate(t.key, long ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short' });
  const peak = data.timeline.reduce((a, b) => (b.total > a.total ? b : a));
  const shown = sel ?? peak;
  const n = data.timeline.length;
  const showLabel = (i) => n <= 8 || i === 0 || i === n - 1 || i === Math.floor((n - 1) / 2);

  return (
    <Card title={data.timeline[0].monthly ? 'Spending by month' : 'Spending by day'}>
      <p className="timeline-readout">
        <span className="muted small">{sel ? label(shown, true) : `Busiest: ${label(shown, true)}`}</span>
        <strong className="money">{money(shown.total)}</strong>
      </p>
      <div className="bars" role="list">
        {data.timeline.map((t) => (
          <button
            key={t.key}
            type="button"
            role="listitem"
            className={`bar-col ${shown === t ? 'on' : ''}`}
            onClick={() => setSel(sel === t ? null : t)}
            onMouseEnter={() => setSel(t)}
            onMouseLeave={() => setSel(null)}
            aria-label={`${label(t, true)}: ${money(t.total)}`}
          >
            <span className="bar-fill" style={{ height: t.total ? `${Math.max((t.total / max) * 100, 3)}%` : 0 }} />
          </button>
        ))}
      </div>
      <div className="bar-labels" aria-hidden>
        {data.timeline.map((t, i) => (
          <span key={t.key}>{showLabel(i) ? label(t, false) : ''}</span>
        ))}
      </div>
    </Card>
  );
}

// ---------- who paid vs. whose share ----------

function PaidCard({ data, money, name }) {
  const max = Math.max(...data.people.flatMap((p) => [p.paid, p.share]));
  return (
    <Card title="Who paid vs. their share">
      <p className="legend small">
        <span>
          <span className="swatch" style={{ background: 'var(--viz-paid)' }} aria-hidden /> Paid
        </span>
        <span>
          <span className="swatch" style={{ background: 'var(--viz-share)' }} aria-hidden /> Their share
        </span>
      </p>
      <ul className="paid-list">
        {data.people.map((p) => {
          const diff = p.paid - p.share;
          return (
            <li key={p.m}>
              <div className="paid-head">
                <strong>{name(p.m)}</strong>
                <span className={`small ${diff > 0 ? 'pos' : diff < 0 ? 'neg' : 'muted'}`}>
                  {diff > 0 ? `paid ${money(diff)} more` : diff < 0 ? `paid ${money(-diff)} less` : 'even'}
                </span>
              </div>
              {[
                ['Paid', p.paid, 'paid'],
                ['Share', p.share, 'share'],
              ].map(([label, v, k]) => (
                <div key={k} className="hbar">
                  <span className="hbar-track">
                    <span style={{ width: `${max ? Math.max((v / max) * 100, v ? 1.5 : 0) : 0}%`, background: `var(--viz-${k})` }} />
                  </span>
                  <span className="small hbar-value">
                    <span className="sr-only">{label}: </span>
                    {money(v)}
                  </span>
                </div>
              ))}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

// ---------- biggest expenses ----------

function TopCard({ cat, data, money, groupId }) {
  if (data.top.length < 2) return null;
  return (
    <Card title="Biggest expenses">
      <ol className="top-list">
        {data.top.map(({ e, v }) => (
          <li key={e.id}>
            <a {...linkProps(`/g/${groupId}/expense/${e.id}`)}>
              <span className="cat-icon" aria-hidden>
                {cat(e.category || UNCATEGORIZED).emoji}
              </span>
              <span className="row-main">
                <span className="row-title">{e.desc}</span>
                <span className="row-sub">{formatDate(e.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
              </span>
              <span className="money">{money(v)}</span>
            </a>
          </li>
        ))}
      </ol>
    </Card>
  );
}

// ---------- personal spending ----------

function PersonalCard({ data, money, name, groupId, mine }) {
  const [open, setOpen] = useState(null);
  return (
    <Card title="Personal spending" sub="Expenses only one person shares in. They're kept out of the charts above.">
      <ul className="cat-list">
        {data.personal.map((p) => (
          <li key={p.m} className={open === p.m ? 'open' : ''}>
            <button type="button" onClick={() => setOpen(open === p.m ? null : p.m)} aria-expanded={open === p.m}>
              <span className="cat-name">
                🙋 {mine ? 'You' : name(p.m)}
                <span className="muted small">
                  {' '}
                  · {p.items.length} {p.items.length === 1 ? 'expense' : 'expenses'}
                </span>
              </span>
              <span className="cat-amount">
                <span className="money">{money(p.total)}</span>
              </span>
            </button>
            {open === p.m && <ExpenseLinks rows={p.items} money={money} groupId={groupId} />}
          </li>
        ))}
      </ul>
    </Card>
  );
}
