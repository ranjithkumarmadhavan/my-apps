// Insights: tap a total (Group / My trip / Private), switch categories off, pick dates, and everything follows.
// With the "insights_filters" switch off, people get the simpler InsightsClassic instead.
import { useEffect, useMemo, useRef, useState } from 'react';
import { explore, exploreCurrencies, quickFacts } from '../lib/explore';
import { UNCATEGORIZED } from '../lib/insights';
import { formatMoney, fractionDigits } from '../lib/money';
import { linkProps } from '../lib/router';
import { addDays } from '../lib/trip';
import { isOn } from '../lib/switches';
import { ADMIN_MEMBER, people as lookup } from '../lib/useGroup';
import { categoriesOf, categoryOf } from '../lib/categories';
import { Segmented, formatDate, todayISO } from '../components/ui.jsx';
import InsightsClassic from './InsightsClassic.jsx';

const NONE = { id: UNCATEGORIZED, label: 'Uncategorized', emoji: '❔' };
const catColor = (id) => `var(--cat-${id}, var(--cat-own))`;
const pct = (part, whole) => {
  const p = whole ? (part / whole) * 100 : 0;
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
};
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const shortDay = (iso) => formatDate(iso, { day: 'numeric', month: 'short' });
const longKey = (t) => (t.monthly ? formatDate(`${t.key}-01`, { month: 'long', year: 'numeric' }) : formatDate(t.key, { weekday: 'short', day: 'numeric', month: 'short' }));

export default function InsightsTab({ state }) {
  return isOn('insights_filters') ? <Explore state={state} /> : <InsightsClassic state={state} />;
}

function Explore({ state }) {
  const today = todayISO();
  const { group } = state;
  const adminView = state.meId === ADMIN_MEMBER;
  const hasPrivate = !adminView && isOn('private');
  const privates = useMemo(() => (hasPrivate ? state.mine?.expenses ?? [] : []), [hasPrivate, state.mine]);
  const { used, canCombine } = exploreCurrencies(state, privates);
  const curOptions = [...(canCombine ? [{ value: 'all', label: `All in ${group.currency}` }] : []), ...used.map((c) => ({ value: c, label: c }))];
  const [picked, setView] = useState(null);
  const view = curOptions.some((o) => o.value === picked) ? picked : curOptions[0]?.value ?? group.currency;

  const [chosen, setScope] = useState('group');
  const scope = adminView || (chosen === 'private' && !hasPrivate) ? 'group' : chosen;
  const [off, setOff] = useState(() => new Set());
  const [when, setWhen] = useState('all');
  const [from, setFrom] = useState(group.tripStart ?? '');
  const [to, setTo] = useState(group.tripEnd ?? '');
  const range = when === 'today' ? [today, today] : when === 'week' ? [addDays(today, -6), today] : when === 'custom' ? [from, to] : ['', ''];

  const data = useMemo(
    () => explore(state, { scope, view, off, from: range[0], to: range[1], privates }),
    [state, scope, view, off, range[0], range[1], privates],
  );
  const { name } = lookup(state);
  const cat = (id) => (id === UNCATEGORIZED || !categoryOf(state, id).id ? NONE : categoryOf(state, id));
  const money = (v) => formatMoney(v, data.currency);
  const reset = () => setOff(new Set());
  const ids = data.categories.map((c) => c.id);
  // Chips stay in one fixed order, whichever total is picked.
  const fixed = [...categoriesOf(state).map((c) => c.id), UNCATEGORIZED];
  const chips = [...data.categories].sort((a, b) => fixed.indexOf(a.id) - fixed.indexOf(b.id));
  const toggle = (id) => {
    const next = new Set(off);
    if (!next.delete(id)) next.add(id);
    setOff(next);
  };
  const isOnly = (id) => ids.every((x) => off.has(x) !== (x === id));
  /** Just this category; the same again brings the others back. */
  const only = (id) => setOff(isOnly(id) ? new Set() : new Set([...off, ...ids].filter((x) => x !== id)));

  if (!state.expenses.length && !privates.length) {
    return <Empty title="No insights yet.">Add a few expenses with a category, and you'll see where the money goes.</Empty>;
  }

  const SCOPES = [
    { id: 'group', emoji: '👥', label: 'Group' },
    ...(adminView ? [] : [{ id: 'me', emoji: '🙋', label: 'My trip' }]),
    ...(hasPrivate ? [{ id: 'private', emoji: '🔒', label: 'Private' }] : []),
  ];

  return (
    <div className="insights explore">
      {SCOPES.length > 1 && (
        <div className="scope-cards" role="radiogroup" aria-label="Whose spending">
          {SCOPES.map((s) => (
            <button key={s.id} type="button" role="radio" aria-checked={scope === s.id} className={`scope-card ${scope === s.id ? 'on' : ''}`} onClick={() => setScope(s.id)}>
              <span className="small">
                <span aria-hidden>{s.emoji}</span> {s.label}
              </span>
              <strong>{whole(data.totals[s.id], data.currency)}</strong>
            </button>
          ))}
        </div>
      )}

      <div className="stack-tight">
        {curOptions.length > 1 && <Segmented label="Currency" value={view} options={curOptions} onChange={setView} />}
        <Segmented
          label="Dates"
          value={when}
          onChange={setWhen}
          options={[
            { value: 'all', label: 'All dates' },
            { value: 'today', label: 'Today' },
            { value: 'week', label: 'Last 7 days' },
            { value: 'custom', label: 'Choose' },
          ]}
        />
        {when === 'custom' && (
          <div className="date-range">
            <label>
              <span className="small muted">From</span>
              <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label>
              <span className="small muted">To</span>
              <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        )}
        {used.length > 1 && !canCombine && <p className="muted small">Set exchange rates in group settings (⋯ at the top) to see all currencies together.</p>}
      </div>

      {data.categories.length > 0 && (
        <div className="cat-filter">
          <div className="cat-chips" role="group" aria-label="Categories to count">
            {chips.map((c) => (
              <FilterChip key={c.id} on={c.on} color={catColor(c.id)} label={cat(c.id).label} emoji={cat(c.id).emoji} onToggle={() => toggle(c.id)} onOnly={() => only(c.id)} />
            ))}
          </div>
          {data.leftOut.ids.length > 0 && (
            <p className="filter-line small" aria-live="polite">
              <span>
                <strong>{money(data.total)}</strong>{' '}
                {data.leftOut.ids.length === ids.length - 1 && ids.length > 2
                  ? `for ${cat(ids.find((x) => !off.has(x))).label} only`
                  : data.leftOut.ids.length < 3
                    ? `without ${data.leftOut.ids.map((x) => cat(x).label).join(' and ')}`
                    : `without ${data.leftOut.ids.length} categories`}{' '}
                <span className="muted">· {money(data.leftOut.total)} left out</span>
              </span>
              <button type="button" className="link-btn" onClick={reset}>
                Reset
              </button>
            </p>
          )}
        </div>
      )}

      {!data.categories.length ? (
        <Empty title={when === 'all' ? (scope === 'private' ? 'No private expenses yet.' : 'Nothing here yet.') : 'Nothing in these dates.'} emoji={scope === 'private' ? '🔒' : '📊'}>
          {when !== 'all' ? (
            <button type="button" className="btn small" onClick={() => setWhen('all')}>
              Show all dates
            </button>
          ) : scope === 'private' ? (
            'Choose “Only me” when you add an expense. Nobody else in the group can see it.'
          ) : scope === 'me' ? (
            "You don't share in any expense yet."
          ) : (
            'Add an expense that at least two people share.'
          )}
        </Empty>
      ) : (
        <>
          <Hero data={data} money={money} adminView={adminView} />
          {data.total > 0 ? (
            <>
              <Facts data={data} cat={cat} money={money} />
              <CategoryCard data={data} cat={cat} money={money} groupId={group.id} only={only} isOnly={isOnly} />
              <TimelineCard key={`${scope}${view}${range}`} data={data} cat={cat} money={money} groupId={group.id} />
              {scope === 'group' && data.people.length > 1 && <PeopleCard data={data} cat={cat} money={money} name={name} />}
              <TopCard data={data} cat={cat} money={money} groupId={group.id} />
            </>
          ) : (
            <Empty title="Every category is switched off.">
              <button type="button" className="btn small" onClick={reset}>
                Switch them all on
              </button>
            </Empty>
          )}
        </>
      )}
      {data.personal.length > 0 && <PersonalCard data={data} money={money} name={name} groupId={group.id} />}
    </div>
  );
}

/** Whole units, for the small cards: "₹85,910". */
function whole(v, cur) {
  const unit = 10 ** fractionDigits(cur);
  return formatMoney(Math.round(v / unit) * unit, cur).replace(/\.0+(?=\D*$)/, '');
}

function Empty({ title, emoji = '📊', children }) {
  return (
    <div className="empty">
      <span className="empty-emoji" aria-hidden>
        {emoji}
      </span>
      <p>
        <strong>{title}</strong>
      </p>
      <div className="muted">{children}</div>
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

// ---------- category chips ----------

/** Tap: switch the category off or on. Press and hold: show only this one. */
function FilterChip({ on, color, emoji, label, onToggle, onOnly }) {
  const timer = useRef(null);
  const held = useRef(false);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  return (
    <button
      type="button"
      className={`filter-chip ${on ? 'on' : ''}`}
      aria-pressed={on}
      title={on ? `Leave out ${label}` : `Count ${label} again`}
      onPointerDown={() => {
        held.current = false;
        stop();
        timer.current = setTimeout(() => {
          held.current = true;
          navigator.vibrate?.(15);
          onOnly();
        }, 500);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (held.current) held.current = false;
        else onToggle();
      }}
    >
      <span className="dot" style={{ background: on ? color : undefined }} aria-hidden />
      <span aria-hidden>{emoji}</span> {label}
    </button>
  );
}

// ---------- the big number ----------

const SPLIT = [
  ['shared', 'Your share of group expenses'],
  ['personal', 'Just for you'],
  ['private', '🔒 Private'],
];

function Hero({ data, money, adminView }) {
  const title = data.scope === 'group' ? 'The group spent' : data.scope === 'me' ? 'This trip cost you' : 'Your private spending';
  const dates = data.firstDate === data.lastDate ? shortDay(data.firstDate) : `${shortDay(data.firstDate)} – ${formatDate(data.lastDate, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const parts = data.split ? SPLIT.filter(([k]) => data.split[k] > 0) : [];
  return (
    <section className="insight-card hero-total">
      <span className="muted">{title}</span>
      <strong className="hero-number">{money(data.total)}</strong>
      <span className="muted small">
        {plural(data.count, 'expense')} · {dates}
      </span>
      {parts.length > 1 && (
        <>
          <div className="split-bar" aria-hidden>
            {parts.map(([k]) => (
              <span key={k} className={`split-${k}`} style={{ flexGrow: data.split[k] }} />
            ))}
          </div>
          <ul className="split-list small">
            {parts.map(([k, label]) => (
              <li key={k}>
                <span className={`swatch split-${k}`} aria-hidden />
                <span>{label}</span>
                <strong>{money(data.split[k])}</strong>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="hero-stats">
        <span>
          <span className="muted small">Per day</span>
          <strong>{money(data.perDay)}</strong>
          <span className="muted small">over {plural(data.days, 'day')}</span>
        </span>
        {data.scope === 'group' && (
          <span>
            <span className="muted small">Per person</span>
            <strong>{money(data.perPerson)}</strong>
            <span className="muted small">{data.sharers ? `${plural(data.sharers, 'person').replace('persons', 'people')}, on average` : 'on average'}</span>
          </span>
        )}
      </div>
      {data.scope !== 'group' && !adminView && <p className="muted small only-you">🔒 Only you can see this page. Others see their own.</p>}
    </section>
  );
}

// ---------- quick facts ----------

function Facts({ data, cat, money }) {
  const facts = quickFacts(data);
  if (!facts.length) return null;
  const mine = data.scope !== 'group';
  const text = (f) => {
    if (f.id === 'peak')
      return (
        <>
          {mine ? 'Your' : 'The'} most expensive {f.monthly ? 'month' : 'day'} was <strong>{longKey(f)}</strong>: {money(f.total)}
          {f.mostly && `, mostly ${cat(f.mostly).label}`}.
        </>
      );
    if (f.id === 'food')
      return (
        <>
          {mine ? 'Your food' : 'Food'} cost about <strong>{money(f.each)}</strong> {mine ? 'a day' : 'per person a day'}, over {f.days} days with food expenses.
        </>
      );
    if (f.id === 'private')
      return (
        <>
          <strong>{pct(f.share, 1)}</strong> of what you spent is private.
        </>
      );
    return (
      <>
        “{f.desc}” alone is <strong>{pct(f.share, 1)}</strong> of this total.
      </>
    );
  };
  const ICON = { peak: '📅', food: '🍽️', private: '🔒', big: '💸' };
  return (
    <ul className="facts">
      {facts.map((f) => (
        <li key={f.id}>
          <span aria-hidden>{ICON[f.id]}</span>
          <span>{text(f)}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------- expenses behind a number ----------

const hrefOf = (groupId, r) => `/g/${groupId}/${r.kind === 'private' ? 'private' : 'expense'}/${r.e.id}`;
const Mark = ({ r }) => (r.kind === 'private' ? <span title="Private: only you can see it">🔒 </span> : null);

function RowLinks({ rows, money, groupId, cat }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 8);
  return (
    <>
      <ul className="mini-list">
        {shown.map((r) => (
          <li key={r.key}>
            <a {...linkProps(hrefOf(groupId, r))}>
              <span className="row-title">
                <Mark r={r} />
                {cat && <span aria-hidden>{cat(r.cat).emoji} </span>}
                {r.e.desc}
              </span>
              <span className="muted small">{cat ? '' : shortDay(r.date)}</span>
              <span className="money">{money(r.v)}</span>
            </a>
          </li>
        ))}
      </ul>
      {rows.length > shown.length && (
        <button type="button" className="link-btn small more-rows" onClick={() => setAll(true)}>
          Show {rows.length - shown.length} more
        </button>
      )}
    </>
  );
}

// ---------- by category: donut + list (the list doubles as the legend and the table) ----------

function CategoryCard({ data, cat, money, groupId, only, isOnly }) {
  const [picked, setOpen] = useState(null);
  const shown = data.categories.filter((c) => c.on);
  const open = shown.some((c) => c.id === picked) ? picked : null;
  const sel = shown.find((c) => c.id === open);
  const R = 15.9155; // circumference 100, so dash lengths are percentages
  const GAP = shown.length > 1 ? 0.6 : 0;
  let offset = 0;
  return (
    <Card title="Where the money went">
      <div className="donut-row big">
        <svg className="donut" viewBox="0 0 42 42" role="img" aria-label={`Spending by category. Biggest: ${cat(shown[0].id).label}, ${pct(shown[0].total, data.total)}`}>
          <circle cx="21" cy="21" r={R} fill="none" className="donut-track" strokeWidth="5" />
          {data.categories.map((c) => {
            // Switched-off ones stay in the drawing with no length, so the ring closes up smoothly.
            const len = c.on ? (c.total / data.total) * 100 : 0;
            const dash = c.on ? Math.max(len - GAP, 0.01) : 0;
            const seg = (
              <circle
                key={c.id}
                cx="21"
                cy="21"
                r={R}
                fill="none"
                strokeWidth={open === c.id ? 6.5 : 5}
                style={{ stroke: catColor(c.id), strokeDasharray: `${dash} ${100 - dash}`, strokeDashoffset: 25 - offset, opacity: c.on ? undefined : 0 }}
                className={open && open !== c.id ? 'dim' : ''}
                onClick={() => setOpen(open === c.id ? null : c.id)}
              >
                <title>{`${cat(c.id).label}: ${money(c.total)} (${pct(c.total, data.total)})`}</title>
              </circle>
            );
            offset += len;
            return seg;
          })}
        </svg>
        <div className="donut-centre">
          <span className="muted small">{sel ? `${cat(sel.id).emoji} ${cat(sel.id).label}` : 'Total'}</span>
          <strong className="donut-total">{whole(sel ? sel.total : data.total, data.currency)}</strong>
          <span className="muted small">{sel ? pct(sel.total, data.total) : plural(shown.length, 'category').replace('categorys', 'categories')}</span>
        </div>
      </div>
      <ul className="cat-list">
        {shown.map((c) => (
          <li key={c.id} className={open === c.id ? 'open' : ''}>
            <div className="cat-line">
              <button type="button" className="cat-main" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
                <span className="swatch" style={{ background: catColor(c.id) }} aria-hidden />
                <span className="cat-name">
                  {cat(c.id).emoji} {cat(c.id).label}
                  <span className="bar" aria-hidden>
                    <span style={{ width: `${(c.total / shown[0].total) * 100}%`, background: catColor(c.id) }} />
                  </span>
                </span>
                <span className="cat-amount">
                  <span className="money">{money(c.total)}</span>
                  <span className="muted small">{pct(c.total, data.total)}</span>
                </span>
              </button>
              {data.categories.length > 1 && (
                <button type="button" className="only-btn" onClick={() => only(c.id)} aria-label={isOnly(c.id) ? 'Show all categories' : `Show only ${cat(c.id).label}`}>
                  {isOnly(c.id) ? 'All' : 'Only'}
                </button>
              )}
            </div>
            {open === c.id && <RowLinks rows={c.rows} money={money} groupId={groupId} />}
          </li>
        ))}
      </ul>
      {shown.some((c) => c.id === UNCATEGORIZED) && <p className="muted small cat-tip">Some expenses have no category. Open them and pick one for a clearer picture.</p>}
    </Card>
  );
}

// ---------- over time ----------

function TimelineCard({ data, cat, money, groupId }) {
  const [sel, setSel] = useState(null); // tapped
  const [hover, setHover] = useState(null); // mouse only
  const line = data.timeline;
  if (line.length < 2) return null;
  const max = Math.max(...line.map((t) => t.total));
  const peak = line.reduce((a, b) => (b.total > a.total ? b : a));
  const picked = line.find((t) => t.key === sel);
  const shown = line.find((t) => t.key === hover) ?? picked ?? peak;
  const n = line.length;
  const showLabel = (i) => n <= 8 || i === 0 || i === n - 1 || i === Math.floor((n - 1) / 2);
  const label = (t) => (t.monthly ? formatDate(`${t.key}-01`, { month: 'short' }) : shortDay(t.key));
  return (
    <Card title={line[0].monthly ? 'Month by month' : 'Day by day'}>
      <p className="timeline-readout">
        <span className="muted small">{shown === peak && !picked && !hover ? `Busiest: ${longKey(shown)}` : longKey(shown)}</span>
        <strong className="money">{money(shown.total)}</strong>
      </p>
      <div className="bars stacked" role="list">
        {line.map((t) => (
          <button
            key={t.key}
            type="button"
            role="listitem"
            className={`bar-col ${shown.key === t.key ? 'on' : ''}`}
            onClick={() => setSel(sel === t.key ? null : t.key)}
            onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(t.key)}
            onPointerLeave={() => setHover(null)}
            aria-expanded={sel === t.key}
            aria-label={`${longKey(t)}: ${money(t.total)}`}
          >
            <span className="bar-stack" style={{ height: t.total ? `${Math.max((t.total / max) * 100, 3)}%` : 0 }}>
              {t.parts.map((p) => (
                <span key={p.id} style={{ flexGrow: p.total, background: catColor(p.id) }} />
              ))}
            </span>
          </button>
        ))}
      </div>
      <div className="bar-labels" aria-hidden>
        {line.map((t, i) => (
          <span key={t.key}>{showLabel(i) ? label(t) : ''}</span>
        ))}
      </div>
      {picked ? (
        <div className="day-detail">
          <strong className="small">{longKey(picked)}</strong>
          {picked.rows.length ? <RowLinks key={picked.key} rows={picked.rows} money={money} groupId={groupId} cat={cat} /> : <p className="muted small">Nothing spent.</p>}
        </div>
      ) : (
        <p className="muted small cat-tip">Tap a bar to see what was spent. Colours match the categories above.</p>
      )}
    </Card>
  );
}

// ---------- who paid vs. whose share ----------

function PeopleCard({ data, cat, money, name }) {
  const [open, setOpen] = useState(null);
  const max = Math.max(...data.people.flatMap((p) => [p.paid, p.share]));
  return (
    <Card title="People" sub="Tap someone to see what their share went on. Group expenses only.">
      <p className="legend small people-legend">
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
              <button type="button" className="person-btn" aria-expanded={open === p.m} onClick={() => setOpen(open === p.m ? null : p.m)}>
                <span className="paid-head">
                  <strong>
                    {name(p.m)} <span className="chev" aria-hidden>{open === p.m ? '▴' : '▾'}</span>
                  </strong>
                  <span className={`small ${diff > 0 ? 'pos' : diff < 0 ? 'neg' : 'muted'}`}>
                    {diff > 0 ? `paid ${money(diff)} more` : diff < 0 ? `paid ${money(-diff)} less` : 'even'}
                  </span>
                </span>
                {[
                  ['Paid', p.paid, 'paid'],
                  ['Share', p.share, 'share'],
                ].map(([label, v, k]) => (
                  <span key={k} className="hbar">
                    <span className="hbar-track">
                      <span style={{ width: `${max ? Math.max((v / max) * 100, v ? 1.5 : 0) : 0}%`, background: `var(--viz-${k})` }} />
                    </span>
                    <span className="small hbar-value">
                      <span className="sr-only">{label}: </span>
                      {money(v)}
                    </span>
                  </span>
                ))}
              </button>
              {open === p.m && (
                <ul className="person-cats small">
                  {p.cats.length ? (
                    p.cats.slice(0, 4).map((c) => (
                      <li key={c.id}>
                        <span>
                          {cat(c.id).emoji} {cat(c.id).label}
                        </span>
                        <span className="muted">{pct(c.total, p.share)}</span>
                        <strong>{money(c.total)}</strong>
                      </li>
                    ))
                  ) : (
                    <li className="muted">Shares in none of these expenses.</li>
                  )}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

// ---------- biggest expenses ----------

function TopCard({ data, cat, money, groupId }) {
  if (data.top.length < 2) return null;
  return (
    <Card title="Biggest expenses" sub={data.scope === 'me' ? 'By what each one cost you.' : undefined}>
      <ol className="top-list">
        {data.top.map((r) => (
          <li key={r.key}>
            <a {...linkProps(hrefOf(groupId, r))}>
              <span className="cat-icon" aria-hidden>
                {cat(r.cat).emoji}
              </span>
              <span className="row-main">
                <span className="row-title">
                  <Mark r={r} />
                  {r.e.desc}
                </span>
                <span className="row-sub">
                  {shortDay(r.date)} · {pct(r.v, data.total)} of the total
                </span>
              </span>
              <span className="money">{money(r.v)}</span>
            </a>
          </li>
        ))}
      </ol>
    </Card>
  );
}

// ---------- bought for one person ----------

function PersonalCard({ data, money, name, groupId }) {
  const [open, setOpen] = useState(null);
  return (
    <Card title="Bought for one person" sub="Everyone can see these, but only one person shares in them, so they're not in the group total.">
      <ul className="cat-list">
        {data.personal.map((p) => (
          <li key={p.m} className={open === p.m ? 'open' : ''}>
            <button type="button" onClick={() => setOpen(open === p.m ? null : p.m)} aria-expanded={open === p.m}>
              <span className="cat-name">
                🙋 {name(p.m)}
                <span className="muted small"> · {plural(p.rows.length, 'expense')}</span>
              </span>
              <span className="cat-amount">
                <span className="money">{money(p.total)}</span>
              </span>
            </button>
            {open === p.m && <RowLinks rows={p.rows} money={money} groupId={groupId} />}
          </li>
        ))}
      </ul>
    </Card>
  );
}
