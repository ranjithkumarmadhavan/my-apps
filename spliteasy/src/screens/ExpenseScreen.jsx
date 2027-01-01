import { useEffect, useMemo, useRef, useState } from 'react';
import { send } from '../lib/outbox';
import { isOn } from '../lib/switches';
import { hasTool, laterItems, lastExpense, quickPicks, restExpense } from '../lib/trip';
import { navigate } from '../lib/router';
import { allocate, formatMoney, toMajorString, toMinor } from '../lib/money';
import { ADMIN_MEMBER, people, useGroup } from '../lib/useGroup';
import { CATEGORY_LIST, categoriesOf, guessCategory } from '../lib/categories';
import { Avatar, ErrorText, Segmented, Spinner, TopBar, todayISO, useToast } from '../components/ui.jsx';
import CategorySheet from '../components/CategorySheet.jsx';
import CurrencySelect from '../components/CurrencySelect.jsx';

const SPLIT_OPTIONS = [
  { value: 'equal', label: 'Equally' },
  { value: 'exact', label: 'Amounts' },
  { value: 'shares', label: 'Shares' },
  { value: 'percent', label: '%' },
];

const parseBasisPoints = (t) => {
  const s = String(t ?? '').trim();
  if (s === '') return 0;
  if (!/^\d{1,3}(\.\d{0,2})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
};
const parseShares = (t) => {
  const s = String(t ?? '').trim();
  if (s === '') return 0;
  return /^\d{1,4}$/.test(s) ? Number(s) : null;
};

// The split of an expense as form inputs (for editing it, or copying it into a new one).
const inputsFrom = (e) => {
  if (!e || e.splitType === 'equal') return {};
  return Object.fromEntries(
    e.shares.map((s) => [
      s.m,
      e.splitType === 'exact' ? toMajorString(s.w, e.currency) : e.splitType === 'percent' ? String(s.w / 100) : String(s.w),
    ]),
  );
};

export default function ExpenseScreen({ groupId, expenseId, privateId, query }) {
  const { state, error: loadError, reload } = useGroup(groupId);
  const back = `/g/${groupId}`;

  if (!state) {
    return (
      <>
        <TopBar back={back} title={expenseId || privateId ? 'Edit expense' : 'Add expense'} />
        <main className="wrap page">{loadError ? <ErrorText error={loadError} /> : <Spinner />}</main>
      </>
    );
  }
  const existing = expenseId ? state.expenses.find((e) => e.id === expenseId) : null;
  const priv = privateId ? state.mine?.expenses.find((e) => e.id === privateId) : null;
  if ((expenseId && !existing) || (privateId && !priv)) {
    return (
      <>
        <TopBar back={back} title="Expense" />
        <main className="wrap page">
          <p className="error">This expense no longer exists. Someone may have deleted it.</p>
        </main>
      </>
    );
  }
  // Keyed so the form re-initialises if the expense changes under us after a save elsewhere.
  const rest = !existing && query?.get('later') ? laterItems(state).find((l) => l.id === Number(query.get('later'))) : null;
  // Duplicate: a new expense filled in from one already there, saved only when the form is.
  const copyId = !existing && !priv && Number(query?.get('copy'));
  const copyPrivId = !existing && !priv && Number(query?.get('copyPrivate'));
  const copyPriv = copyPrivId ? state.mine?.expenses.find((e) => e.id === copyPrivId) : null;
  const copied = copyId ? state.expenses.find((e) => e.id === copyId) : null;
  const template = rest ? restExpense(rest) : copied ? copied : !existing && query?.get('from') ? state.expenses.find((e) => e.id === Number(query.get('from'))) : null;
  return (
    <ExpenseForm
      key={existing ? `${existing.id}` : priv ? `p${priv.id}` : 'new'}
      state={state}
      reload={reload}
      copied={copied}
      copyPriv={copyPriv}
      existing={existing}
      template={template}
      priv={priv}
      rest={rest}
      startKitty={query?.get('kitty') === '1'}
      back={back}
    />
  );
}

function SwitchRow({ title, sub, checked, onChange, disabled }) {
  return (
    <label className="switch-row">
      <span className="row-main">
        <span className="row-title">{title}</span>
        {sub && <span className="row-sub">{sub}</span>}
      </span>
      <input type="checkbox" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

const MY_BUDGET_NOTE = "Nobody else can see this, and it doesn't touch the group's balances or totals. It counts in your personal budget.";

function ExpenseForm({ state, reload, existing: live, copied, copyPriv, template, priv, rest, startKitty, back }) {
  const toast = useToast();
  const { group, meId } = state;
  // The version this form started from: if the live one moves on, someone else saved it meanwhile.
  const [existing] = useState(live);
  const involved = new Set(existing ? [...existing.payers.map((p) => p.m), ...existing.shares.map((s) => s.m)] : []);
  const members = state.members.filter((m) => !m.removed || involved.has(m.id));
  const activeIds = new Set(members.filter((m) => !m.removed).map((m) => m.id));
  const src = existing ?? template; // a new expense can start as a copy of an earlier one (quick add)
  const start = src ?? priv ?? copyPriv;
  const [onlyMe, setOnlyMe] = useState(!!priv || (!!copyPriv && isOn('private'))); // nobody else ever sees it, and it stays out of balances
  const canBePrivate = !existing && !priv && !rest && meId !== ADMIN_MEMBER && isOn('private');

  // The kitty pays when it's on and has a holder; an old kitty expense stays with whoever paid it then.
  const kittyOn = hasTool(state, 'kitty') && group.kittyHolder !== null;
  const kittyPayer = existing?.kitty ? existing.payers[0].m : group.kittyHolder;

  // A duplicate keeps who paid, unless that was the kitty or someone who has left.
  const paySrc = existing ?? (copied && !copied.kitty && copied.payers.every((p) => activeIds.has(p.m)) ? copied : null);

  const [desc, setDesc] = useState(start?.desc ?? '');
  const [currency, setCurrency] = useState(start?.currency ?? group.currency);
  const [amountText, setAmountText] = useState(start ? toMajorString(start.amount, start.currency) : '');
  const [date, setDate] = useState((existing ?? priv)?.date ?? todayISO());
  const [category, setCategory] = useState(start?.category ?? '');
  const [catAuto, setCatAuto] = useState(!start?.category); // suggest from the description until picked by hand
  const [payMode, setPayMode] = useState(
    existing?.kitty || ((startKitty || template?.kitty) && kittyOn) ? 'kitty' : paySrc && paySrc.payers.length > 1 ? 'multi' : 'single',
  );
  const multiPay = payMode === 'multi';
  const [payer, setPayer] = useState(paySrc?.payers[0]?.m ?? (meId || members[0]?.id));
  const [paid, setPaid] = useState(() =>
    Object.fromEntries((paySrc?.payers ?? []).map((p) => [p.m, toMajorString(p.a, paySrc.currency)])),
  );
  const [splitType, setSplitType] = useState(src?.splitType ?? 'equal');
  const [selected, setSelected] = useState(
    () => new Set(src ? src.shares.filter((s) => s.w > 0 && (existing || activeIds.has(s.m))).map((s) => s.m) : [...activeIds]),
  );
  const [inputs, setInputs] = useState(() => inputsFrom(src));
  // Part paid now, the rest later: "Amount" is then what's paid now.
  const [payLater, setPayLater] = useState(false);
  const [fullText, setFullText] = useState('');
  const [due, setDue] = useState('');
  const linked = existing?.laterId ? laterItems(state).find((l) => l.id === existing.laterId) : null;
  const canPayLater = !onlyMe && !rest && !existing?.laterId && isOn('later');
  const laterOn = canPayLater && payLater;
  const full = laterOn ? toMinor(fullText, currency) : null;
  function togglePayLater(on) {
    setPayLater(on);
    if (existing) return; // the amount already is what was paid
    if (on) (setFullText(amountText), setAmountText(''));
    else if (fullText) setAmountText(fullText);
  }
  const [inBudget, setInBudget] = useState(src?.inBudget !== false);
  const hasBudget = hasTool(state, 'budget') && (group.budget?.total > 0 || Object.keys(group.budget?.cats ?? {}).length > 0);
  const catLeftOut = !!category && !!group.budget?.skip?.includes(category);
  // Notes: one the group sees, one only you see. A private expense has just the one.
  const notesOn = isOn('expense_notes');
  const noteSrc = existing ?? copied ?? priv ?? copyPriv;
  const myNoteWas = state.mine?.notes?.[(existing ?? copied)?.id] ?? '';
  const [note, setNote] = useState(noteSrc?.note ?? '');
  const [myNote, setMyNote] = useState(myNoteWas);
  const [openNotes, setOpenNotes] = useState({ note: !!note, mine: !!myNote });
  const [catSheet, setCatSheet] = useState(false);
  const ownCats = categoriesOf(state).filter((c) => c.own && (isOn('categories') || c.id === category));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);

  // Someone else saved this expense while we had it open. (One still waiting to sync moves on by itself.)
  const version = existing?.pending ? (live?.version ?? existing.version) : existing?.version;
  useEffect(() => {
    if (existing && live && live.version !== version) setConflict(true);
  }, [live, existing, version]);

  // Everything but the private note, to tell whether the shared part was changed.
  const shared = JSON.stringify([desc, currency, amountText, date, category, splitType, payMode, payer, paid, [...selected].sort(), inputs, payLater, fullText, due, inBudget, note]);
  const sharedWas = useRef(shared).current;

  const total = toMinor(amountText, currency);

  const payers = useMemo(() => {
    if (payMode === 'kitty') return total ? [{ m: kittyPayer, a: total }] : [];
    if (!multiPay) return total ? [{ m: payer, a: total }] : [];
    return members
      .map((m) => ({ m: m.id, a: paid[m.id] ? toMinor(paid[m.id], currency) : 0 }))
      .filter((p) => p.a !== 0);
  }, [payMode, kittyPayer, multiPay, payer, paid, total, members, currency]);
  const paidSum = payers.reduce((s, p) => s + (p.a ?? NaN), 0);

  // Split rows + a preview of each person's share (or the reason it can't be computed yet).
  const { split, preview, splitError, splitHint } = useMemo(() => {
    let rows;
    if (splitType === 'equal') rows = members.filter((m) => selected.has(m.id)).map((m) => ({ m: m.id, w: 1 }));
    else {
      rows = members.map((m) => {
        const t = inputs[m.id];
        const w = splitType === 'exact' ? (t ? toMinor(t, currency) : 0) : splitType === 'percent' ? parseBasisPoints(t) : parseShares(t);
        return { m: m.id, w };
      });
      if (rows.some((r) => r.w === null)) return { split: rows, preview: {}, splitError: 'Check the numbers in the split' };
      rows = rows.filter((r) => r.w > 0);
    }
    let hint = '';
    const sum = rows.reduce((s, r) => s + r.w, 0);
    if (splitType === 'exact' && total) {
      const left = total - sum;
      if (left) hint = left > 0 ? `${formatMoney(left, currency)} left to assign` : `${formatMoney(-left, currency)} too much`;
    }
    if (splitType === 'percent' && sum !== 10000) hint = `${(sum / 100).toFixed(2).replace(/\.00$/, '')}% of 100% assigned`;
    if (!total) return { split: rows, preview: {}, splitHint: hint };
    try {
      const shares = allocate(total, splitType, rows, existing ? existing.seq : group.seq);
      return { split: rows, preview: Object.fromEntries(shares.map((s) => [s.m, s.a])), splitHint: hint };
    } catch (e) {
      return { split: rows, preview: {}, splitError: hint ? '' : e.message, splitHint: hint };
    }
  }, [splitType, members, selected, inputs, currency, total, existing, group.seq]);

  // Copy how an earlier expense was split (people who have left the group are skipped).
  function copySplit(e) {
    setSplitType(e.splitType);
    setSelected(new Set(e.shares.filter((s) => s.w > 0 && activeIds.has(s.m)).map((s) => s.m)));
    setInputs(Object.fromEntries(Object.entries(inputsFrom(e)).filter(([m]) => activeIds.has(Number(m)))));
  }
  function fillFrom(e) {
    setDesc(e.desc);
    setCurrency(e.currency);
    setAmountText(toMajorString(e.amount, e.currency));
    setCategory(e.category);
    setCatAuto(!e.category);
    if (e.kitty && kittyOn) setPayMode('kitty');
    copySplit(e);
  }
  const picks = !existing && !onlyMe && !priv && !rest && hasTool(state, 'quick') ? quickPicks(state, todayISO()) : [];
  // Offer the last expense's split only when it isn't just "everyone equally" (the default anyway).
  const lastAny = !existing && !rest ? lastExpense(state) : null;
  const lastIsDefault =
    lastAny?.splitType === 'equal' && lastAny.shares.filter((s) => s.w > 0 && activeIds.has(s.m)).length === activeIds.size;
  const last = lastAny && !lastIsDefault ? lastAny : null;
  const kittyWrongCurrency = payMode === 'kitty' && currency !== group.currency;

  const toggle = (id) => {
    const s = new Set(selected);
    s.has(id) ? s.delete(id) : s.add(id);
    setSelected(s);
  };

  async function save(e) {
    e.preventDefault();
    setError('');
    if (existing && !existing.pending && notesOn && shared === sharedWas && myNote.trim() !== myNoteWas) return saveMyNote();
    if (!total) return setError('Please enter a valid amount');
    if (onlyMe) return savePrivate();
    if (laterOn && !full) return setError('Please enter the full price');
    if (laterOn && full <= total) return setError("The full price must be more than what's paid now");
    if (multiPay && paidSum !== total) return setError('What each person paid must add up to the total');
    if (kittyWrongCurrency) return setError(`The kitty is kept in ${group.currency}. Switch the currency or pick who paid.`);
    setBusy(true);
    try {
      const res = await send('save_expense', {
        groupId: group.id,
        id: existing?.id,
        version,
        desc,
        currency,
        amount: total,
        date,
        category,
        splitType,
        kitty: payMode === 'kitty',
        inBudget,
        ...(notesOn ? { note, ...(meId !== ADMIN_MEMBER ? { myNote } : {}) } : {}),
        ...(rest ? { laterId: rest.id } : {}),
        ...(laterOn ? { later: { total: full, due } } : {}),
        payers,
        split,
      });
      toast(res.queued ? "Saved on this phone. It'll sync when you're back online." : existing ? 'Expense updated' : 'Expense added');
      navigate(back, { replace: true });
    } catch (err) {
      setError(err.message);
      if (err.status === 409) setConflict(true);
      setBusy(false);
    }
  }

  // Only the private note changed: the expense itself stays as it is, and nobody else notices.
  async function saveMyNote() {
    setBusy(true);
    try {
      const res = await send('save_my_note', { groupId: group.id, id: existing.id, note: myNote });
      toast(res.queued ? "Saved on this phone. It'll sync when you're back online." : 'Private note saved');
      navigate(back, { replace: true });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  function duplicate() {
    if ((shared !== sharedWas || myNote !== myNoteWas) && !window.confirm("Your changes here aren't saved. Duplicate the expense as it was before them?")) return;
    navigate(`${back}/expense/new?${priv ? `copyPrivate=${priv.id}` : `copy=${existing.id}`}`, { replace: true });
  }

  async function savePrivate() {
    setBusy(true);
    try {
      const res = await send('save_private', { groupId: group.id, id: priv?.id, desc, currency, amount: total, date, category, ...(notesOn ? { note } : {}) });
      toast(res.queued ? "Saved on this phone. It'll sync when you're back online." : priv ? 'Expense updated' : 'Saved. Only you can see it.');
      navigate(back, { replace: true });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  async function removePrivate() {
    if (!window.confirm(`Delete “${priv.desc}”?`)) return;
    setBusy(true);
    try {
      await send('delete_private', { groupId: group.id, id: priv.id });
      toast('Expense deleted');
      navigate(back, { replace: true });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  async function remove() {
    const onlyPayment = linked && !state.expenses.some((e) => e.laterId === linked.id && e.id !== existing.id);
    if (!window.confirm(`Delete “${existing.desc}”?${onlyPayment ? ` The ${formatMoney(linked.left, linked.currency)} still to pay is removed from Pay later too.` : ''}`)) return;
    setBusy(true);
    try {
      const res = await send('delete_expense', { groupId: group.id, id: existing.id, version });
      toast(res.queued ? "Deleted on this phone. It'll sync when you're back online." : 'Expense deleted');
      navigate(back, { replace: true });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  const nameOf = (m) => (m.isMe ? 'You' : m.name);

  return (
    <>
      <TopBar back={back} title={existing || priv ? 'Edit expense' : rest ? 'Pay the rest' : copied || copyPriv ? 'Duplicate expense' : 'Add expense'} />
      <main className="wrap page narrow">
        {conflict && (
          <div className="note warn" role="alert">
            Someone else changed this expense.{' '}
            <button className="link-btn" onClick={() => window.location.reload()}>
              Reload to see the latest
            </button>
          </div>
        )}
        {(existing ?? priv)?.pending && (
          <p className="note">
            <span aria-hidden>⏳</span> Waiting to sync. Changes you make here are kept on this phone until you're back online.
          </p>
        )}
        {(copied || copyPriv) && (
          <p className="note">
            <span aria-hidden>📋</span> A copy of <strong>{(copied ?? copyPriv).desc}</strong>, dated today. Change what you need, then save it.
          </p>
        )}
        {rest && (
          <p className="note">
            <span aria-hidden>⏳</span> Paying the rest of <strong>{rest.title}</strong>: {formatMoney(rest.left, rest.currency)} left of{' '}
            {formatMoney(rest.total, rest.currency)}. Paying only part of it now? Lower the amount.
          </p>
        )}
        {linked && (
          <p className="note">
            <span aria-hidden>⏳</span> Part of <strong>{linked.title}</strong> in Pay later: {formatMoney(linked.left, linked.currency)} still to pay.
          </p>
        )}
        {priv && (
          <p className="note">
            <span aria-hidden>🔒</span> Only you can see this. It isn't part of the group's balances or totals.
          </p>
        )}
        {canBePrivate && (
          <div className="audience">
            <Segmented
              label="Who sees this expense"
              value={onlyMe ? 'me' : 'group'}
              onChange={(v) => setOnlyMe(v === 'me')}
              options={[
                { value: 'group', label: '👥 Group' },
                { value: 'me', label: '🔒 Only me' },
              ]}
            />
            {onlyMe && <p className="muted small">{MY_BUDGET_NOTE}</p>}
          </div>
        )}
        {picks.length > 0 && (
          <div className="quick-picks" aria-label="Quick add">
            <span className="muted small">⚡ Quick add</span>
            <div className="chip-row">
              {picks.map((e) => (
                <button type="button" key={e.id} className="chip" onClick={() => fillFrom(e)}>
                  {e.desc} · {formatMoney(e.amount, e.currency)}
                </button>
              ))}
            </div>
          </div>
        )}
        <form className="stack" onSubmit={save}>
          <label className="field">
            <span>Description</span>
            <input required maxLength={80} placeholder="e.g. Dinner at Thalassa" value={desc} onChange={(e) => (setDesc(e.target.value), catAuto && setCategory(guessCategory(e.target.value, ownCats)))} />
          </label>

          {laterOn && (
            <label className="field">
              <span>Full price ({currency})</span>
              <input inputMode="decimal" required placeholder="0.00" value={fullText} onChange={(e) => setFullText(e.target.value)} aria-invalid={fullText !== '' && !full} />
            </label>
          )}

          <div className="field">
            <label htmlFor="amount">{laterOn ? 'Paid now' : 'Amount'}</label>
            <div className="amount-row">
              <CurrencySelect compact value={currency} onChange={setCurrency} />
              <input
                id="amount"
                className="amount-input"
                required
                inputMode="decimal"
                placeholder="0.00"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                aria-invalid={amountText !== '' && !total}
              />
            </div>
          </div>

          {canPayLater && (
            <div className="field box later-box">
              <SwitchRow title="⏳ Part paid now, rest later" sub="For an advance or a deposit" checked={payLater} onChange={togglePayLater} />
              {laterOn && (
                <>
                  <label className="field">
                    <span>
                      Rest is due on <span className="muted">(optional)</span>
                    </span>
                    <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
                  </label>
                  <p className="hint muted">
                    {full && total && full > total
                      ? `${formatMoney(full - total, currency)} goes into Pay later. Balances count only the ${formatMoney(total, currency)} paid now.`
                      : 'Enter the full price, then how much is paid now.'}
                  </p>
                </>
              )}
            </div>
          )}

          <div className="two-col">
            <label className="field">
              <span>Date</span>
              <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="field">
              <span>
                Category{catAuto && category && <small className="muted"> · suggested</small>}
              </span>
              <select
                value={category}
                onChange={(e) => {
                  if (e.target.value === '+') return setCatSheet(true);
                  setCategory(e.target.value);
                  setCatAuto(false);
                }}
              >
                <option value="">None</option>
                {[...CATEGORY_LIST, ...ownCats].map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.emoji} {c.label}
                  </option>
                ))}
                {isOn('categories') && <option value="+">{ownCats.length ? '＋ New or edit categories…' : '＋ New category…'}</option>}
              </select>
            </label>
          </div>

          {notesOn && (
            <div className="expense-notes">
              {openNotes.note ? (
                <label className="field">
                  <span>📝 Note {!onlyMe && <span className="muted">(everyone in the group sees it)</span>}</span>
                  <textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
              ) : (
                <button type="button" className="link-btn" onClick={() => setOpenNotes((o) => ({ ...o, note: true }))}>
                  📝 Add a note
                </button>
              )}
              {!onlyMe &&
                meId !== ADMIN_MEMBER &&
                (openNotes.mine ? (
                  <label className="field">
                    <span>🔒 Private note <span className="muted">(only you see it)</span></span>
                    <textarea rows={2} maxLength={500} value={myNote} onChange={(e) => setMyNote(e.target.value)} />
                  </label>
                ) : (
                  <button type="button" className="link-btn" onClick={() => setOpenNotes((o) => ({ ...o, mine: true }))}>
                    🔒 Add a private note
                  </button>
                ))}
            </div>
          )}

          {hasBudget && !onlyMe && (
            <div className="field box">
              <SwitchRow
                title="🎯 Count in the group budget"
                sub={catLeftOut ? 'This category is left out of the budget (Trip tools)' : inBudget ? '' : "Still split as usual, just not counted against the budget"}
                checked={inBudget && !catLeftOut}
                disabled={catLeftOut}
                onChange={setInBudget}
              />
            </div>
          )}

          {/* ---- who paid ---- */}
          {!onlyMe && (<>
          <fieldset className="field box">
            <legend>Paid by</legend>
            <Segmented
              label="Who paid"
              value={payMode}
              onChange={(v) => {
                if (v === 'multi' && !Object.values(paid).some(Boolean) && amountText) setPaid({ [payer]: amountText });
                setPayMode(v);
              }}
              options={[
                { value: 'single', label: 'One person' },
                { value: 'multi', label: 'Several' },
                ...(kittyOn || existing?.kitty ? [{ value: 'kitty', label: '👛 Kitty' }] : []),
              ]}
            />
            {payMode === 'kitty' ? (
              <p className={`hint ${kittyWrongCurrency ? 'neg' : 'muted'}`}>
                {kittyWrongCurrency
                  ? `The kitty is kept in ${group.currency}. Switch the currency above to pay from it.`
                  : `Paid from the kitty${kittyPayer === meId ? ' you hold' : ` held by ${members.find((m) => m.id === kittyPayer)?.name ?? 'someone'}`}.`}
              </p>
            ) : !multiPay ? (
              <select aria-label="Who paid" value={payer} onChange={(e) => setPayer(Number(e.target.value))}>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {nameOf(m)}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <ul className="person-list">
                  {members.map((m) => (
                    <li key={m.id} className="person-row">
                      <Avatar name={m.name} size={28} />
                      <span className="person-name">{nameOf(m)}</span>
                      <input
                        className="small-input"
                        inputMode="decimal"
                        placeholder="0"
                        aria-label={`${m.name} paid`}
                        value={paid[m.id] ?? ''}
                        onChange={(e) => setPaid({ ...paid, [m.id]: e.target.value })}
                      />
                    </li>
                  ))}
                </ul>
                {total > 0 && (
                  <p className={`hint ${paidSum === total ? 'pos' : 'neg'}`}>
                    {Number.isNaN(paidSum)
                      ? 'Check the amounts'
                      : paidSum === total
                        ? 'Adds up ✓'
                        : paidSum < total
                          ? `${formatMoney(total - paidSum, currency)} left to assign`
                          : `${formatMoney(paidSum - total, currency)} too much`}
                  </p>
                )}
              </>
            )}
          </fieldset>

          {/* ---- split ---- */}
          <fieldset className="field box">
            <legend>{laterOn ? 'Split what\'s paid now' : 'Split'}</legend>
            <Segmented label="Split type" value={splitType} options={SPLIT_OPTIONS} onChange={setSplitType} />
            {last && isOn('split_last') && (
              <button type="button" className="link-btn same-split" onClick={() => copySplit(last)}>
                ↺ Split like last time <span className="muted">({last.desc})</span>
              </button>
            )}
            <ul className="person-list">
              {members.map((m) => (
                <li key={m.id} className="person-row">
                  {splitType === 'equal' ? (
                    <label className="check-row">
                      <input type="checkbox" checked={selected.has(m.id)} onChange={() => toggle(m.id)} />
                      <Avatar name={m.name} size={28} />
                      <span className="person-name">{nameOf(m)}</span>
                    </label>
                  ) : (
                    <>
                      <Avatar name={m.name} size={28} />
                      <span className="person-name">{nameOf(m)}</span>
                      <span className="input-suffix">
                        <input
                          className="small-input"
                          inputMode={splitType === 'shares' ? 'numeric' : 'decimal'}
                          placeholder="0"
                          aria-label={`${m.name} ${splitType === 'percent' ? 'percent' : splitType}`}
                          value={inputs[m.id] ?? ''}
                          onChange={(e) => setInputs({ ...inputs, [m.id]: e.target.value })}
                        />
                        {splitType === 'percent' && <span>%</span>}
                        {splitType === 'shares' && <span>×</span>}
                      </span>
                    </>
                  )}
                  <span className="share-preview">{preview[m.id] ? formatMoney(preview[m.id], currency) : ''}</span>
                </li>
              ))}
            </ul>
            {splitType === 'equal' && (
              <div className="row-buttons">
                <button type="button" className="link-btn" onClick={() => setSelected(new Set(members.filter((m) => !m.removed).map((m) => m.id)))}>
                  Everyone
                </button>
                <button type="button" className="link-btn" onClick={() => setSelected(new Set())}>
                  Nobody
                </button>
              </div>
            )}
            {splitType === 'shares' && <p className="hint muted">e.g. 2 for a couple, 1 for each single person.</p>}
            {(splitHint || splitError) && <p className="hint neg">{splitHint || splitError}</p>}
          </fieldset>
          </>)}

          <ErrorText error={error} />
          <div className="form-actions">
            <button className="btn primary" disabled={busy || conflict || (kittyWrongCurrency && !onlyMe)}>
              {busy ? 'Saving…' : existing || priv ? 'Save changes' : 'Add expense'}
            </button>
            {(existing || priv) && (
              <button type="button" className="btn danger" disabled={busy} onClick={priv ? removePrivate : remove}>
                Delete
              </button>
            )}
          </div>
          {(existing || priv) && !group.closedAt && isOn('duplicate') && (
            <button type="button" className="btn" disabled={busy} onClick={duplicate}>
              📋 Duplicate
            </button>
          )}
          {existing && (
            <p className="muted small">
              Added by {people(state).name(existing.createdBy)}
              {existing.updatedAt !== existing.createdAt && ` · last edited by ${people(state).name(existing.updatedBy)}`}
            </p>
          )}
        </form>
      </main>
      {catSheet && (
        <CategorySheet
          state={state}
          reload={reload}
          onClose={() => setCatSheet(false)}
          onPick={(id) => (setCategory(id), setCatAuto(false), setCatSheet(false))}
        />
      )}
    </>
  );
}
