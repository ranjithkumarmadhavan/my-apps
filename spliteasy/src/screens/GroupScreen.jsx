import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { fullUrl, linkProps, navigate } from '../lib/router';
import { balances, combine, formatMoney, settlePlan } from '../lib/money';
import { ADMIN_MEMBER, people, useGroup } from '../lib/useGroup';
import { groupCsv, downloadCsv } from '../lib/csv';
import {
  Avatar,
  ErrorText,
  Money,
  Segmented,
  Sheet,
  Spinner,
  TopBar,
  formatDate,
  useToast,
  SyncNote,
  todayISO,
} from '../components/ui.jsx';
import CategorySheet from '../components/CategorySheet.jsx';
import { categoryOf } from '../lib/categories';
import CurrencySelect from '../components/CurrencySelect.jsx';
import NotesTab, { PinnedStrip } from './NotesTab.jsx';
import InsightsTab from './InsightsTab.jsx';
import TripTab, { tripFabLabel, tripViews } from './TripTab.jsx';
import { BudgetCard, BudgetStrip, ClosedBanner, KittyCard, QuickStrip, SyncCards, ToolsHint, TripToolsSheet } from './TripCards.jsx';
import { LaterCard, LaterNote, MyBudgetCard, MyBudgetStrip } from './MoneyCards.jsx';
import SummarySheet from '../components/SummarySheet.jsx';
import { DocViewerHost, TodayDocsStrip, canChange } from './DocsView.jsx';
import { syncDocCopies } from '../lib/docs';
import { rememberGroup } from './AddShortcut.jsx';
import { discardTemp } from '../lib/outbox';
import { isOn, useSwitches } from '../lib/switches';
import { TOOLS, hasTool, laterItems, reminderText, whatsappShare } from '../lib/trip';
import { GROUP_EMOJIS } from './NewGroupScreen.jsx';

const TABS = [
  { value: 'expenses', label: 'Expenses' },
  { value: 'balances', label: 'Balances' },
  { value: 'trip', label: 'Trip' }, // only when the day plan, docs, food, checklist or polls are on
  { value: 'insights', label: 'Insights' },
  { value: 'notes', label: 'Notes' },
  { value: 'people', label: 'People' },
  { value: 'activity', label: 'Activity' },
];

export default function GroupScreen({ id, tab, noteId, view, user }) {
  const { state, error, offline, syncedAt, queue, reload } = useGroup(id);
  const on = useSwitches();
  const [settings, setSettings] = useState(false);
  const [closing, setClosing] = useState(false);
  const [tools, setTools] = useState(false);
  const [cats, setCats] = useState(false);
  const [summary, setSummary] = useState(false);
  const [addingNote, setAddingNote] = useState(false);
  const [addingTrip, setAddingTrip] = useState(false);
  const adminLook = state?.meId === ADMIN_MEMBER;

  // Keep copies of the tickets needed from today on, so they open without a signal.
  const docsKey = state?.group.features?.includes('docs') ? (state.docs ?? []).map((d) => d.id).join(',') : null;
  useEffect(() => {
    if (docsKey !== null && state && !offline) syncDocCopies(state.group.id, state.docs ?? [], todayISO());
  }, [docsKey, offline]);

  // The app-icon "Add expense" shortcut opens the group used last.
  useEffect(() => {
    if (state && !adminLook) rememberGroup(user.id, id);
  }, [id, user.id, !state, adminLook]);
  const contactsView = tab === 'notes' && view === 'contacts' && !noteId;

  // Six tabs don't fit across a phone: the bar scrolls sideways, so keep the current tab in view.
  useEffect(() => {
    const bar = document.querySelector('.tabs-wrap .segmented');
    const on = bar?.querySelector('.on');
    if (!bar) return;
    // Fade an edge while there are more tabs that way.
    const edges = () => {
      bar.classList.toggle('more-left', bar.scrollLeft > 4);
      bar.classList.toggle('more-right', bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 4);
    };
    edges();
    if (on) {
      const x = on.getBoundingClientRect().left - bar.getBoundingClientRect().left + bar.scrollLeft;
      bar.scrollTo({ left: x - (bar.clientWidth - on.offsetWidth) / 2, behavior: 'smooth' });
    }
    bar.addEventListener('scroll', edges, { passive: true });
    window.addEventListener('resize', edges);
    return () => {
      bar.removeEventListener('scroll', edges);
      window.removeEventListener('resize', edges);
    };
  }, [tab, !state]);

  if (!state) {
    return (
      <>
        <TopBar back={user.isAdmin ? '/admin?tab=groups' : '/'} />
        <main className="wrap page">
          {error ? (
            <ErrorText error={error} />
          ) : offline ? (
            <p className="muted">You're offline, and this group hasn't been opened on this device before.</p>
          ) : (
            <Spinner />
          )}
        </main>
      </>
    );
  }

  const { group } = state;
  const adminView = state.meId === ADMIN_MEMBER; // someone else's group, opened from the dashboard
  const hasTrip = tripViews(state).length > 0;
  const tabs = TABS.filter((t) => t.value !== 'trip' || hasTrip);
  const closed = !!group.closedAt;
  const myNet = {};
  for (const [cur, net] of Object.entries(balances(state.expenses, state.payments))) {
    if (net[state.meId]) myNet[cur] = net[state.meId];
  }

  return (
    <>
      <TopBar
        back={adminView ? '/admin?tab=groups' : '/'}
        title={`${group.emoji} ${group.name}`}
        right={
          <button className="icon-btn" aria-label="Group settings" onClick={() => setSettings(true)}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
              <circle cx="5" cy="12" r="2" fill="currentColor" />
              <circle cx="12" cy="12" r="2" fill="currentColor" />
              <circle cx="19" cy="12" r="2" fill="currentColor" />
            </svg>
          </button>
        }
      />
      <main className="wrap page has-fab">
        <SyncNote offline={offline} syncedAt={syncedAt} />
        {adminView ? (
          <p className="note warn">
            <strong>Admin view.</strong> You're not a member of this group. Any change you make shows here as “System admin”.
          </p>
        ) : (
        <section className="group-hero">
          <div className="my-balance">
            {Object.keys(myNet).length ? (
              [1, -1].map((sign) => {
                const list = Object.entries(myNet).filter(([, v]) => Math.sign(v) === sign);
                if (!list.length) return null;
                return (
                  <p key={sign} className={sign > 0 ? 'pos' : 'neg'}>
                    {sign > 0 ? 'You get back ' : 'You owe '}
                    {list.map(([cur, v], i) => (
                      <span key={cur}>
                        {i > 0 && ' + '}
                        <strong>{formatMoney(Math.abs(v), cur)}</strong>
                      </span>
                    ))}
                  </p>
                );
              })
            ) : (
              <p className="zero">You're all settled up</p>
            )}
          </div>
          {Object.keys(myNet).length > 0 && (
            <a className="btn small" {...linkProps(`/g/${id}?tab=balances`)}>
              Settle up
            </a>
          )}
        </section>
        )}

        <div className="tabs-wrap">
          <Segmented label="Group sections" value={tab} options={tabs} onChange={(t) => navigate(`/g/${id}?tab=${t}`, { replace: true })} />
        </div>

        <ClosedBanner state={state} reload={reload} onShare={on('summary') ? () => setSummary(true) : null} />
        <SyncCards state={state} queue={queue} />
        {tab === 'expenses' && !adminView && <ToolsHint state={state} onOpen={() => setTools(true)} />}
        {tab === 'expenses' && <TodayDocsStrip state={state} />}
        {tab === 'expenses' && <BudgetStrip state={state} />}
        {tab === 'expenses' && <MyBudgetStrip state={state} />}
        {tab === 'expenses' && <LaterCard state={state} reload={reload} />}
        {tab === 'expenses' && <QuickStrip state={state} />}
        {tab === 'expenses' && <PinnedStrip state={state} />}
        {tab === 'expenses' && <ExpensesTab state={state} reload={reload} />}
        {tab === 'balances' && <KittyCard state={state} reload={reload} onSetup={() => setTools(true)} />}
        {tab === 'balances' && <LaterNote state={state} />}
        {tab === 'balances' && <BalancesTab state={state} />}
        {tab === 'trip' && <TripTab state={state} view={view} reload={reload} adding={addingTrip} onAddDone={() => setAddingTrip(false)} />}
        {tab === 'insights' && (
          <div className="insights-top">
            <BudgetCard state={state} onEdit={() => setTools(true)} />
            <MyBudgetCard state={state} reload={reload} />
            {state.expenses.length > 0 && on('summary') && (
              <button className="btn share-summary" onClick={() => setSummary(true)}>
                🖼️ Share trip summary
              </button>
            )}
          </div>
        )}
        {tab === 'insights' && <InsightsTab state={state} />}
        {tab === 'notes' && <NotesTab state={state} view={contactsView ? 'contacts' : 'notes'} noteId={noteId} reload={reload} adding={addingNote} onAddDone={() => setAddingNote(false)} />}
        {tab === 'people' && <PeopleTab state={state} reload={reload} />}
        {tab === 'activity' && <ActivityTab state={state} />}
      </main>

      {tab === 'notes' ? (
        <button className="fab" onClick={() => setAddingNote(true)}>
          <span aria-hidden>+</span> {contactsView ? 'Add contact' : 'Add note'}
        </button>
      ) : tab === 'trip' ? (
        tripFabLabel(state, view) && (
          <button className="fab" onClick={() => setAddingTrip(true)}>
            <span aria-hidden>+</span> {tripFabLabel(state, view)}
          </button>
        )
      ) : closed ? null : (
        <a className="fab" {...linkProps(`/g/${id}/expense/new`)}>
          <span aria-hidden>+</span> Add expense
        </a>
      )}

      {settings && (
        <SettingsSheet
          state={state}
          reload={reload}
          onClose={() => setSettings(false)}
          onCloseTrip={() => (setSettings(false), setClosing(true))}
          onCategories={() => (setSettings(false), setCats(true))}
          onTools={() => (setSettings(false), setTools(true))}
          onSummary={() => (setSettings(false), setSummary(true))}
        />
      )}
      {closing && (
        <CloseTripSheet state={state} reload={reload} onClose={() => setClosing(false)} onSummary={() => (setClosing(false), setSummary(true))} />
      )}
      {cats && <CategorySheet state={state} reload={reload} onClose={() => setCats(false)} />}
      {tools && <TripToolsSheet state={state} reload={reload} onClose={() => setTools(false)} />}
      {summary && <SummarySheet state={state} onClose={() => setSummary(false)} />}
      <DocViewerHost />
    </>
  );
}

// ---------- expenses ----------

const NONE = [];

/** Two overlapping squares beside an expense: opens the form filled in from it, saved as a new one. */
function CopyButton({ href, desc }) {
  return (
    <a className="copy-btn" aria-label={`Duplicate ${desc}`} title="Duplicate" {...linkProps(href)}>
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden>
        <rect x="9" y="9" width="11.5" height="11.5" rx="2.5" />
        <path d="M15 5.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v8.5A1.5 1.5 0 0 0 5 15h.5" />
      </svg>
    </a>
  );
}

function ExpensesTab({ state, reload }) {
  const { name, obj } = people(state);
  const me = state.meId;
  const copying = isOn('duplicate') && !state.group.closedAt;
  const row = copying ? 'copy-row' : undefined;
  const newFrom = (query) => `/g/${state.group.id}/expense/new?${query}`;
  const priv = isOn('private') ? (state.mine?.expenses ?? NONE) : NONE;
  const feed = useMemo(() => {
    const items = [
      ...state.expenses.map((e) => ({ kind: 'e', date: e.date, at: e.createdAt, e })),
      ...priv.map((e) => ({ kind: 'm', date: e.date, at: e.createdAt, e })),
      ...state.payments.map((p) => ({ kind: 'p', date: p.date, at: p.createdAt, p })),
    ];
    items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.at - a.at));
    const months = [];
    for (const it of items) {
      const key = it.date.slice(0, 7);
      if (months.at(-1)?.key !== key) months.push({ key, items: [] });
      months.at(-1).items.push(it);
    }
    return months;
  }, [state.expenses, state.payments, priv]);

  if (!feed.length) {
    return (
      <div className="empty">
        <span className="empty-emoji" aria-hidden>
          🧾
        </span>
        <p>
          <strong>No expenses yet.</strong>
          <br />
          Tap “Add expense” to log the first one.
        </p>
      </div>
    );
  }

  return feed.map((month) => (
    <section key={month.key} className="month">
      <h3 className="month-head">{formatDate(`${month.key}-01`, { month: 'long', year: 'numeric' })}</h3>
      <ul className="list">
        {month.items.map((it) =>
          it.kind === 'm' ? (
            <li key={`m${it.e.id}`} className={row}>
              <PrivateRow e={it.e} emoji={categoryOf(state, it.e.category).emoji} groupId={state.group.id} />
              {copying && <CopyButton href={newFrom(`copyPrivate=${it.e.id}`)} desc={it.e.desc} />}
            </li>
          ) : it.kind === 'e' ? (
            <li key={`e${it.e.id}`} className={row}>
              <ExpenseRow e={it.e} emoji={categoryOf(state, it.e.category).emoji} myNote={state.mine?.notes?.[it.e.id]} me={me} name={name} groupId={state.group.id} />
              {copying && <CopyButton href={newFrom(`copy=${it.e.id}`)} desc={it.e.desc} />}
            </li>
          ) : (
            <li key={`p${it.p.id}`}>
              <PaymentRow p={it.p} name={name} obj={obj} groupId={state.group.id} reload={reload} />
            </li>
          ),
        )}
      </ul>
    </section>
  ));
}

function DateBox({ iso }) {
  return (
    <span className="date-box" aria-hidden>
      <span>{formatDate(iso, { month: 'short' })}</span>
      <strong>{Number(iso.slice(8))}</strong>
    </span>
  );
}

/** An "only me" expense: shown in the list to nobody but its owner. */
function PrivateRow({ e, emoji, groupId }) {
  return (
    <a className="list-row private-row" {...linkProps(`/g/${groupId}/private/${e.id}`)}>
      <DateBox iso={e.date} />
      <span className="cat-icon" aria-hidden>
        {emoji}
      </span>
      <span className="row-main">
        <span className="row-title">{e.desc}</span>
        <span className="row-sub">{e.pending ? '⏳ Waiting to sync · ' : ''}🔒 Only you can see this</span>
        {e.note && isOn('expense_notes') && <span className="row-sub row-note">📝 {e.note}</span>}
      </span>
      <span className="row-end">
        <Money amount={e.amount} currency={e.currency} tone="plain" />
      </span>
    </a>
  );
}

function ExpenseRow({ e, emoji, myNote, me, name, groupId }) {
  const paid = e.payers.find((p) => p.m === me)?.a ?? 0;
  const share = e.shares.find((s) => s.m === me)?.a ?? 0;
  const effect = paid - share;
  const adminView = me === ADMIN_MEMBER;
  const payers = e.kitty
    ? `👛 Kitty paid ${formatMoney(e.amount, e.currency)}`
    : e.payers.length === 1
      ? `${name(e.payers[0].m)} paid ${formatMoney(e.amount, e.currency)}`
      : `${e.payers.length} people paid ${formatMoney(e.amount, e.currency)}`;
  return (
    <a className="list-row" {...linkProps(`/g/${groupId}/expense/${e.id}`)}>
      <DateBox iso={e.date} />
      <span className="cat-icon" aria-hidden>
        {emoji}
      </span>
      <span className="row-main">
        <span className="row-title">{e.desc}</span>
        <span className="row-sub">
          {e.pending && <span className="pending-tag">⏳ Waiting to sync · </span>}
          {payers}
        </span>
        {e.note && isOn('expense_notes') && <span className="row-sub row-note">📝 {e.note}</span>}
        {myNote && isOn('expense_notes') && <span className="row-sub row-note">🔒 {myNote}</span>}
      </span>
      <span className="row-end">
        {adminView ? (
          <Money amount={e.amount} currency={e.currency} tone="plain" />
        ) : e.kitty ? (
          // Kitty money is everyone's: show the share, not the holder's book-keeping.
          share ? (
            <>
              <span className="small muted">your share</span>
              <Money amount={share} currency={e.currency} tone="plain" />
            </>
          ) : (
            <span className="muted small">not involved</span>
          )
        ) : effect === 0 ? (
          <span className="muted small">{paid || share ? 'settled' : 'not involved'}</span>
        ) : (
          <>
            <span className={`small ${effect > 0 ? 'pos' : 'neg'}`}>{effect > 0 ? 'you lent' : 'you borrowed'}</span>
            <Money amount={Math.abs(effect)} currency={e.currency} tone={effect > 0 ? 'pos' : 'neg'} />
          </>
        )}
      </span>
    </a>
  );
}

function PaymentRow({ p, name, obj, groupId, reload }) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const title =
    p.kind === 'kitty_in'
      ? p.from === p.to
        ? `${name(p.from)} put ${p.from === p.to && name(p.from) === 'You' ? 'your' : 'their'} share in the kitty`
        : `${name(p.from)} put money in the kitty`
      : p.kind === 'kitty_move'
        ? `Kitty handed from ${name(p.from) === 'You' ? 'you' : name(p.from)} to ${obj(p.to)}`
        : `${name(p.from)} paid ${obj(p.to)}`;
  async function remove() {
    if (p.pending) {
      discardTemp(p.id);
      toast('Removed before it was sent');
      setOpen(false);
      return;
    }
    try {
      await api('delete_payment', { groupId, id: p.id });
      toast('Payment deleted');
      reload();
      setOpen(false);
    } catch (e) {
      toast(e.message, 'err');
    }
  }
  return (
    <>
      <button className="list-row payment-row" onClick={() => setOpen(true)}>
        <DateBox iso={p.date} />
        <span className="cat-icon" aria-hidden>
          {p.kind ? '👛' : '💸'}
        </span>
        <span className="row-main">
          <span className="row-title">{title}</span>
          {(p.note || p.pending) && (
            <span className="row-sub">
              {p.pending && <span className="pending-tag">⏳ Waiting to sync{p.note ? ' · ' : ''}</span>}
              {p.note}
            </span>
          )}
        </span>
        <span className="row-end">
          <Money amount={p.amount} currency={p.currency} tone="zero" />
        </span>
      </button>
      {open && (
        <Sheet
          title="Payment"
          onClose={() => setOpen(false)}
          footer={
            <button className="btn danger" onClick={remove}>
              Delete payment
            </button>
          }
        >
          <p>
            {title}: <strong>{formatMoney(p.amount, p.currency)}</strong> on {formatDate(p.date, { dateStyle: 'medium' })}.
          </p>
          {p.kind && <p className="muted small">Kitty money counts as paid to whoever holds the kitty, so balances stay right.</p>}
          {p.note && <p className="muted">{p.note}</p>}
          <p className="muted small">Recorded by {name(p.createdBy)}.</p>
        </Sheet>
      )}
    </>
  );
}

// ---------- balances ----------

function BalancesTab({ state }) {
  const toast = useToast();
  const { name, obj, byId } = people(state);
  const [nudging, setNudging] = useState('');
  const canRemind = useSwitches()('remind');
  const remind = (t, cur) => {
    const debtor = byId.get(t.from);
    const creditor = byId.get(t.to);
    return whatsappShare(
      reminderText({
        groupName: state.group.name,
        debtor: debtor?.name ?? 'there',
        creditor: creditor?.isMe ? 'me' : (creditor?.name ?? 'the group'),
        amount: t.amount,
        currency: cur,
        upi: cur === 'INR' ? creditor?.upi : '',
        link: fullUrl(`/g/${state.group.id}?tab=balances`),
      }),
      debtor?.whatsapp,
    );
  };
  // People who can get notifications are reminded on their phone; if that doesn't work, WhatsApp.
  const nudge = async (t, cur) => {
    const key = `${t.from}-${cur}`;
    setNudging(key);
    try {
      const { sent } = await api('remind', { groupId: state.group.id, to: t.from, currency: cur, amount: t.amount });
      if (sent) toast(`Reminder sent to ${byId.get(t.from)?.name}`);
      else {
        toast(`${byId.get(t.from)?.name} can't get notifications right now, so opening WhatsApp`);
        window.open(remind(t, cur), '_blank', 'noreferrer');
      }
    } catch (e) {
      toast(e.message, 'err');
    }
    setNudging('');
  };
  const { group } = state;
  const byCur = balances(state.expenses, state.payments);
  const used = Object.keys(byCur).filter((c) => Object.values(byCur[c]).some(Boolean));
  const combined = used.length > 1 || (used.length === 1 && used[0] !== group.currency) ? combine(byCur, group.currency, group.rates) : null;
  const options = [...used.map((c) => ({ value: c, label: c }))];
  if (used.length > 1) options.unshift({ value: 'all', label: `All in ${group.currency}` });
  const [view, setView] = useState(options[0]?.value);
  const current = options.some((o) => o.value === view) ? view : options[0]?.value;

  if (!used.length) {
    return (
      <div className="empty">
        <span className="empty-emoji" aria-hidden>
          🤝
        </span>
        <p>
          <strong>Everyone is settled up.</strong>
        </p>
      </div>
    );
  }

  const cur = current === 'all' ? group.currency : current;
  const net = current === 'all' ? combined : byCur[current];
  const plan = net ? settlePlan(net) : [];
  const rows = state.members.filter((m) => net?.[m.id] || !m.removed).sort((a, b) => (net?.[b.id] ?? 0) - (net?.[a.id] ?? 0));

  return (
    <>
      {options.length > 1 && (
        <div className="cur-switch">
          <Segmented label="Currency" value={current} options={options} onChange={setView} />
        </div>
      )}
      {current === 'all' && !combined && (
        <p className="note">
          To combine currencies, set exchange rates in group settings (⋯ at the top). Until then, settle each currency separately.
        </p>
      )}

      {net && (
        <>
          {current === 'all' && (
            <p className="note">
              Converted with your group's rates:{' '}
              {Object.entries(group.rates)
                .filter(([c]) => used.includes(c))
                .map(([c, r]) => `1 ${c} = ${r} ${group.currency}`)
                .join(', ')}
            </p>
          )}
          <h3 className="sub-head">Suggested payments</h3>
          {canRemind && plan.some((t) => !byId.get(t.from)?.isMe) && (
            <p className="muted small remind-tip">
              🔔 sends a friendly reminder{plan.some((t) => !byId.get(t.from)?.isMe && byId.get(t.from)?.canNudge) ? ' (as a notification on their phone, or on WhatsApp)' : ' on WhatsApp'}.
            </p>
          )}
          {plan.length ? (
            <ul className="list">
              {plan.map((t) => (
                <li key={`${t.from}-${t.to}`} className="list-row plan-row">
                  <Avatar name={byId.get(t.from)?.name ?? '?'} size={32} />
                  <span className="row-main">
                    <span className="row-title">
                      {name(t.from)} {byId.get(t.from)?.isMe ? 'pay' : 'pays'} {obj(t.to)}
                    </span>
                    <Money amount={t.amount} currency={cur} tone="plain" />
                  </span>
                  {canRemind && !byId.get(t.from)?.isMe &&
                    (byId.get(t.from)?.canNudge ? (
                      <button
                        className="btn small icon-only"
                        disabled={nudging === `${t.from}-${cur}`}
                        aria-label={`Remind ${byId.get(t.from)?.name} with a notification`}
                        title="Send a reminder to their phone"
                        onClick={() => nudge(t, cur)}
                      >
                        🔔
                      </button>
                    ) : (
                      <a
                        className="btn small icon-only"
                        href={remind(t, cur)}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Remind ${byId.get(t.from)?.name} on WhatsApp`}
                        title="Remind on WhatsApp"
                      >
                        🔔
                      </a>
                    ))}
                  <a
                    className="btn small primary"
                    {...linkProps(`/g/${group.id}/pay?from=${t.from}&to=${t.to}&amount=${t.amount}&currency=${cur}`)}
                  >
                    Settle
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Nothing to settle in {cur}.</p>
          )}

          <h3 className="sub-head">Balances</h3>
          <ul className="list">
            {rows.map((m) => {
              const v = net[m.id] ?? 0;
              return (
                <li key={m.id} className="list-row">
                  <Avatar name={m.name} size={32} />
                  <span className="row-main">
                    <span className="row-title">{m.isMe ? `${m.name} (you)` : m.name}</span>
                    <span className={`row-sub ${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}`}>
                      {v > 0 ? 'gets back' : v < 0 ? 'owes' : 'settled up'}
                    </span>
                  </span>
                  <span className="row-end">
                    <Money amount={v} currency={cur} signed />
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

// ---------- people ----------

function PeopleTab({ state, reload }) {
  const toast = useToast();
  const { group } = state;
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const link = fullUrl(`/join/${group.inviteToken}`);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      toast('Invite link copied');
    } catch {
      window.prompt('Copy this invite link', link);
    }
  }
  async function share() {
    try {
      await navigator.share({ title: `Join ${group.name} on SplitEasy`, url: link });
    } catch {
      // user cancelled
    }
  }

  const members = state.members.filter((m) => !m.removed);
  return (
    <>
      <section className="invite-card">
        <h3>Invite people</h3>
        <p className="muted small">
          Anyone with this link can sign in and join. If you added them by name, they can pick their name to take over its history.
        </p>
        <div className="invite-link">
          <code>{link}</code>
        </div>
        <div className="row-buttons">
          <button className="btn small" onClick={copy}>
            Copy link
          </button>
          {typeof navigator.share === 'function' && (
            <button className="btn small" onClick={share}>
              Share…
            </button>
          )}
          <a
            className="btn small"
            target="_blank"
            rel="noreferrer"
            href={`https://wa.me/?text=${encodeURIComponent(`Join "${group.name}" on SplitEasy to track our shared expenses: ${link}`)}`}
          >
            WhatsApp
          </a>
        </div>
      </section>

      <div className="section-head">
        <h3 className="sub-head">{members.length} people</h3>
        <button className="btn small primary" onClick={() => setAdding(true)}>
          + Add person
        </button>
      </div>
      <ul className="list">
        {members.map((m) => (
          <li key={m.id}>
            <button className="list-row" onClick={() => setEditing(m)}>
              <Avatar name={m.name} size={36} />
              <span className="row-main">
                <span className="row-title">
                  {m.name}
                  {m.isMe && ' (you)'}
                </span>
                <span className="row-sub">
                  {m.linked ? 'Has an account' : 'Added by name'}
                  {m.upi ? ` · UPI ${m.upi}` : ''}
                </span>
              </span>
              <span className="chev" aria-hidden>
                ›
              </span>
            </button>
          </li>
        ))}
      </ul>

      {adding && <MemberSheet groupId={group.id} onClose={() => setAdding(false)} onDone={reload} />}
      {editing && <MemberSheet groupId={group.id} member={editing} isOwner={group.isOwner} onClose={() => setEditing(null)} onDone={reload} />}
    </>
  );
}

function MemberSheet({ groupId, member, onClose, onDone }) {
  const toast = useToast();
  const [name, setName] = useState(member?.name ?? '');
  const [upi, setUpi] = useState(member?.upi ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const readOnly = member?.linked;

  async function run(fn, msg) {
    setBusy(true);
    setError('');
    try {
      await fn();
      toast(msg);
      onDone();
      onClose();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  const save = (e) => {
    e.preventDefault();
    run(
      () =>
        member
          ? api('update_member', { groupId, memberId: member.id, name, upi })
          : api('add_member', { groupId, name, upi }),
      member ? 'Saved' : `${name.trim()} added`,
    );
  };
  const remove = () =>
    window.confirm(`Remove ${member.name} from this group?`) &&
    run(() => api('remove_member', { groupId, memberId: member.id }), `${member.name} removed`);

  return (
    <Sheet title={member ? member.name : 'Add a person'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {readOnly ? (
          <p className="muted">
            {member.isMe ? 'This is you. Change your name and UPI ID on your account page.' : `${member.name} has an account and manages their own name and UPI ID.`}
          </p>
        ) : (
          <>
            <label className="field">
              <span>Name</span>
              <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>UPI ID (optional)</span>
              <input inputMode="email" autoCapitalize="none" placeholder="name@okaxis" value={upi} onChange={(e) => setUpi(e.target.value)} />
              <small className="muted">Lets others pay them with GPay, PhonePe or CRED when settling up.</small>
            </label>
          </>
        )}
        <ErrorText error={error} />
        {!readOnly && (
          <button className="btn primary" disabled={busy}>
            {member ? 'Save' : 'Add person'}
          </button>
        )}
        {member && !member.isMe && (
          <button type="button" className="btn danger" disabled={busy} onClick={remove}>
            Remove from group
          </button>
        )}
      </form>
    </Sheet>
  );
}

// ---------- activity ----------

export function describeActivity(a, name, obj) {
  const who = name(a.by);
  const money = a.amount !== undefined ? formatMoney(a.amount, a.currency) : '';
  switch (a.type) {
    case 'group_create':
      return `${who} created the group “${a.name}”`;
    case 'group_update':
      return `${who} updated the group settings`;
    case 'invite_reset':
      return `${who} made a new invite link`;
    case 'member_add':
      return `${who} added ${a.name}`;
    case 'member_remove':
      return `${who} removed ${a.name}`;
    case 'member_join':
      return `${a.name} joined the group`;
    case 'account_deleted':
      return `${a.name} deleted their SplitEasy account and is now listed by name only`;
    case 'expense_add':
      return `${who} added “${a.desc}” (${money}${a.rest ? `, ${formatMoney(a.rest, a.currency)} to pay later` : ''})`;
    case 'category_add':
      return `${who} added the category ${a.emoji} ${a.name}`;
    case 'category_edit':
      return a.was === a.name ? `${who} changed the category ${a.emoji} ${a.name}` : `${who} renamed the category “${a.was}” to ${a.emoji} ${a.name}`;
    case 'category_delete':
      return `${who} deleted the category ${a.emoji} ${a.name}`;
    case 'later_edit':
      return `${who} changed “${a.desc}” in Pay later (full price ${money})`;
    case 'later_delete':
      return `${who} marked “${a.desc}” as nothing more to pay (${money} was left)`;
    case 'expense_edit':
      return `${who} edited “${a.desc}” (${money})`;
    case 'expense_delete':
      return `${who} deleted “${a.desc}” (${money})`;
    case 'payment_add':
      if (a.kind === 'kitty_in') return a.by === a.from ? `${who} put ${money} in the kitty` : `${who} recorded: ${name(a.from)} put ${money} in the kitty`;
      return `${who} recorded: ${name(a.from)} paid ${obj(a.to)} ${money}`;
    case 'kitty_holder':
      return a.from === null || a.from === undefined
        ? `${who} started a kitty held by ${obj(a.holder)}`
        : `${who} handed the kitty to ${obj(a.holder)}${a.amount ? ` (${money} in it)` : ''}`;
    case 'trip_tools': {
      const label = (ids) => ids.map((t) => TOOLS.find((x) => x.id === t)?.label.toLowerCase() ?? t).join(', ');
      if (a.on?.length && !a.off?.length) return `${who} turned on ${label(a.on)}`;
      if (a.off?.length && !a.on?.length) return `${who} turned off ${label(a.off)}`;
      if (a.on?.length) return `${who} turned on ${label(a.on)} and turned off ${label(a.off)}`;
      return `${who} updated the trip dates or budget`;
    }
    case 'trip_close':
      return `${who} closed the trip`;
    case 'trip_reopen':
      return `${who} reopened the trip`;
    case 'doc_add':
      return `${who} added “${a.title}” to tickets & docs`;
    case 'doc_edit':
      return `${who} changed “${a.title}” in tickets & docs`;
    case 'doc_delete':
      return `${who} deleted “${a.title}” from tickets & docs`;
    case 'docs_delete':
      return `${who} deleted ${a.count} shared ${a.count === 1 ? 'ticket' : 'tickets'} while closing the trip`;
    case 'food_add':
      return `${who} added “${a.dish}” to must-try food`;
    case 'food_delete':
      return `${who} removed “${a.dish}” from must-try food`;
    case 'plan_add':
      return `${who} added “${a.title}” to the plan`;
    case 'plan_edit':
      return `${who} changed “${a.title}” in the plan`;
    case 'plan_delete':
      return `${who} removed “${a.title}” from the plan`;
    case 'poll_add':
      return `${who} started a poll: “${a.question}”`;
    case 'poll_close':
      return `${who} closed the poll “${a.question}”`;
    case 'poll_reopen':
      return `${who} reopened the poll “${a.question}”`;
    case 'poll_delete':
      return `${who} deleted the poll “${a.question}”`;
    case 'note_add':
      return `${who} added a note`;
    case 'note_edit':
      return `${who} edited a note`;
    case 'note_delete':
      return `${who} deleted a note`;
    case 'note_pin':
      return `${who} pinned a note`;
    case 'note_unpin':
      return `${who} unpinned a note`;
    case 'contact_add':
      return `${who} added ${a.name} to contacts`;
    case 'contact_edit':
      return `${who} edited the contact ${a.name}`;
    case 'contact_delete':
      return `${who} removed ${a.name} from contacts`;
    case 'payment_delete':
      if (a.kind === 'kitty_in') return `${who} deleted ${name(a.from) === 'You' ? 'your' : `${name(a.from)}'s`} ${money} kitty top-up`;
      return `${who} deleted a payment: ${name(a.from)} → ${obj(a.to)} ${money}`;
    default:
      return `${who} made a change`;
  }
}

function ActivityTab({ state }) {
  const { name, obj } = people(state);
  return (
    <ul className="list activity">
      {state.activity.map((a) => (
        <li key={a.id} className="list-row">
          <span className="row-main">
            <span className="row-title normal">{describeActivity(a, name, obj)}</span>
            <span className="row-sub">
              {new Date(a.at * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

// ---------- settings ----------

/** Closing a trip: what's still open, and whether to keep or delete the shared tickets. */
function CloseTripSheet({ state, reload, onClose, onSummary }) {
  const toast = useToast();
  const [drop, setDrop] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { group } = state;
  const unsettled = Object.values(balances(state.expenses, state.payments)).some((net) => Object.values(net).some(Boolean));
  const owed = laterItems(state).length;
  const shared = hasTool(state, 'docs') && isOn('doc_done') ? (state.docs ?? []).filter((d) => !d.private) : [];
  const docs = shared.filter((d) => canChange(state, d));
  const n = (count) => `${count} shared ${count === 1 ? 'ticket' : 'tickets'}`;

  async function close(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api('close_group', { id: group.id, closed: true, deleteDocs: drop ? docs.map((d) => d.id) : [] });
      toast(res.docsDeleted ? `Trip closed, ${n(res.docsDeleted)} deleted` : 'Trip closed');
      reload();
      if (isOn('summary')) onSummary();
      else onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Sheet title="Close this trip?" onClose={onClose}>
      <form className="stack" onSubmit={close}>
        <p>It moves to “Closed trips”. Everything stays readable, and you can reopen it any time.</p>
        {owed > 0 && <p className="note warn">⏳ {owed === 1 ? 'Something is' : `${owed} things are`} still in Pay later.</p>}
        {unsettled && <p className="note warn">⚖️ Some balances are not settled yet.</p>}
        {docs.length > 0 && (
          <fieldset className="field close-docs">
            <legend>🎫 {n(docs.length)}</legend>
            <label>
              <input type="radio" name="docs" checked={!drop} onChange={() => setDrop(false)} />
              <span>Keep {docs.length === 1 ? 'it' : 'them'}</span>
            </label>
            <label>
              <input type="radio" name="docs" checked={drop} onChange={() => setDrop(true)} />
              <span>Delete {docs.length === 1 ? 'it' : 'them'} for everyone</span>
            </label>
            <small className="muted">
              {drop && <strong className="neg">Deleted tickets can't be brought back, even if you reopen the trip. </strong>}
              “Only me” tickets are always kept.
              {shared.length > docs.length && ` ${shared.length - docs.length} added by others will stay: only they or the group's creator can delete those.`}
            </small>
          </fieldset>
        )}
        <ErrorText error={error} />
        <div className="form-actions">
          <button className={`btn ${drop ? 'danger' : 'primary'}`} disabled={busy}>
            {drop ? 'Close and delete' : '🏁 Close trip'}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function SettingsSheet({ state, reload, onClose, onCategories, onTools, onSummary, onCloseTrip }) {
  const toast = useToast();
  const { group } = state;
  const [name, setName] = useState(group.name);
  const [emoji, setEmoji] = useState(group.emoji);
  const [currency, setCurrency] = useState(group.currency);
  const foreign = [...new Set([...state.expenses.map((e) => e.currency), ...state.payments.map((p) => p.currency), ...Object.keys(group.rates)])].filter(
    (c) => c !== currency,
  );
  const [rates, setRates] = useState({ ...group.rates });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('update_group', { id: group.id, name, emoji, currency, rates });
      toast('Group updated');
      reload();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  async function resetInvite() {
    if (!window.confirm('Make a new invite link? The old link will stop working.')) return;
    try {
      await api('reset_invite', { id: group.id });
      toast('New invite link created');
      reload();
    } catch (err) {
      setError(err.message);
    }
  }

  async function toggleMute() {
    try {
      await api('mute_group', { groupId: group.id, muted: !group.muted });
      toast(group.muted ? 'Notifications for this group are back on' : "Muted. You won't get notifications from this group.");
      reload();
    } catch (err) {
      setError(err.message);
    }
  }

  async function remove() {
    if (window.prompt(`This deletes "${group.name}" and all its expenses for everyone. Type DELETE to confirm.`) !== 'DELETE') return;
    try {
      await api('delete_group', { id: group.id });
      toast('Group deleted');
      navigate('/', { replace: true });
    } catch (err) {
      setError(err.message);
    }
  }

  function exportCsv() {
    const safe = group.name.replace(/[^\w\- ]+/g, '').trim() || 'group';
    downloadCsv(`${safe} - SplitEasy.csv`, groupCsv(state));
  }

  return (
    <Sheet title="Group settings" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field">
          <span>Name</span>
          <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <fieldset className="field">
          <legend>Icon</legend>
          <div className="emoji-grid">
            {GROUP_EMOJIS.map((e) => (
              <button type="button" key={e} className={`emoji-btn ${emoji === e ? 'on' : ''}`} aria-pressed={emoji === e} onClick={() => setEmoji(e)}>
                {e}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="field">
          <span>Main currency</span>
          <CurrencySelect value={currency} onChange={setCurrency} />
        </label>
        {foreign.length > 0 && (
          <fieldset className="field">
            <legend>Exchange rates (optional)</legend>
            <small className="muted">Set these to see everything combined in {currency} on the Balances tab.</small>
            {foreign.map((c) => (
              <label key={c} className="rate-row">
                <span>1 {c} =</span>
                <input
                  inputMode="decimal"
                  placeholder="rate"
                  value={rates[c] ?? ''}
                  onChange={(e) => setRates({ ...rates, [c]: e.target.value.trim() })}
                />
                <span>{currency}</span>
              </label>
            ))}
          </fieldset>
        )}
        <ErrorText error={error} />
        <button className="btn primary" disabled={busy}>
          Save changes
        </button>
      </form>

      <hr />
      <div className="stack">
        <button className="btn" onClick={onTools}>
          🧳 Trip tools{group.features?.length ? ` · ${group.features.length} on` : ''}
        </button>
        {isOn('categories') && (
          <button className="btn" onClick={onCategories}>
            🏷️ Categories{state.categories?.length ? ` · ${state.categories.length} of your own` : ''}
          </button>
        )}
        {state.meId !== ADMIN_MEMBER && (
          <button className="btn" onClick={toggleMute}>
            {group.muted ? '🔔 Unmute this group' : '🔕 Mute this group'}
          </button>
        )}
        {state.expenses.length > 0 && isOn('summary') && (
          <button className="btn" onClick={onSummary}>
            🖼️ Share trip summary
          </button>
        )}
        {!group.closedAt && isOn('close') && (
          <button className="btn" onClick={onCloseTrip}>
            🏁 Close trip
          </button>
        )}
        <button className="btn" onClick={exportCsv}>
          Export to CSV
        </button>
        <button className="btn" onClick={resetInvite}>
          Make a new invite link
        </button>
        {group.isOwner && (
          <button className="btn danger" onClick={remove}>
            Delete group
          </button>
        )}
      </div>
    </Sheet>
  );
}
