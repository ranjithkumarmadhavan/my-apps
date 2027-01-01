// "Trip" tab: day plan, tickets & docs, must-try food, checklist and polls, each shown only when the group has turned it on.
import { useState } from 'react';
import SwipeRow from '../components/SwipeRow.jsx';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { people } from '../lib/useGroup';
import { telHref } from '../lib/phone';
import { ADMIN_MEMBER } from '../lib/useGroup';
import { TOOLS, TRIP_TAB_TOOLS, addDays, hasTool, mapsLink, tripDay } from '../lib/trip';
import { Avatar, ErrorText, Segmented, Sheet, formatDate, todayISO, useToast } from '../components/ui.jsx';
import { deleteItemSoon, useNotDeleted } from '../lib/undoDelete';
import { isOn } from '../lib/switches';
import FoodView from './FoodView.jsx';
import DocsView, { PlanDocChips } from './DocsView.jsx';

export const tripViews = (state) => TRIP_TAB_TOOLS.filter((t) => hasTool(state, t));

export default function TripTab({ state: live, view, reload, adding, onAddDone }) {
  const checklist = useNotDeleted(live.checklist);
  const state = checklist === live.checklist ? live : { ...live, checklist };
  const views = tripViews(state);
  const current = views.includes(view) ? view : views[0];
  if (!current) {
    return (
      <div className="empty">
        <span className="empty-emoji" aria-hidden>
          🧳
        </span>
        <p>Turn on the day plan, tickets & docs, must-try food, checklist or polls in Trip tools (⋯ at the top).</p>
      </div>
    );
  }
  const counts = {
    plan: state.plan?.length ? ` · ${state.plan.length}` : '',
    docs: state.docs?.length ? ` · ${state.docs.length}` : '',
    food: state.food?.length ? ` · ${state.food.filter((f) => f.done).length}/${state.food.length}` : '',
    checklist: state.checklist?.length ? ` · ${state.checklist.filter((c) => c.done).length}/${state.checklist.length}` : '',
    polls: state.polls?.some((p) => !p.closed) ? ` · ${state.polls.filter((p) => !p.closed).length}` : '',
  };
  const tool = (id) => TOOLS.find((t) => t.id === id);
  return (
    <>
      {views.length > 1 && (
        <div className="sub-switch">
          <Segmented
            label="Trip section"
            value={current}
            onChange={(v) => navigate(`/g/${state.group.id}?tab=trip&view=${v}`, { replace: true })}
            options={views.map((v) => ({ value: v, label: `${views.length > 4 ? '' : `${tool(v).emoji} `}${SHORT[v]}${views.length > 3 ? '' : counts[v]}` }))}
          />
        </div>
      )}
      {current === 'plan' && <PlanView state={state} reload={reload} adding={adding} onAddDone={onAddDone} />}
      {current === 'docs' && <DocsView state={state} reload={reload} adding={adding} onAddDone={onAddDone} />}
      {current === 'food' && <FoodView state={state} reload={reload} adding={adding} onAddDone={onAddDone} />}
      {current === 'checklist' && <ChecklistView state={state} reload={reload} adding={adding} onAddDone={onAddDone} />}
      {current === 'polls' && <PollsView state={state} reload={reload} adding={adding} onAddDone={onAddDone} />}
    </>
  );
}

const SHORT = { plan: 'Plan', docs: 'Docs', food: 'Food', checklist: 'Checklist', polls: 'Polls' };

export const tripFabLabel = (state, view) => {
  const current = tripViews(state).includes(view) ? view : tripViews(state)[0];
  if (current === 'docs') return 'Add ticket';
  if (current === 'food') return 'Add dish';
  return current === 'checklist' ? 'Add item' : current === 'polls' ? 'New poll' : current === 'plan' ? 'Add to plan' : null;
};

async function run(toast, fn, done) {
  try {
    await fn();
    done?.();
  } catch (e) {
    toast(e.message, 'err');
  }
}

// ---------- plan ----------

function PlanView({ state, reload, adding, onAddDone }) {
  const [editing, setEditing] = useState(null);
  const today = todayISO();
  const { group } = state;
  const days = [];
  for (const p of state.plan) {
    if (days.at(-1)?.day !== p.day) days.push({ day: p.day, items: [] });
    days.at(-1).items.push(p);
  }
  const contact = (id) => state.contacts.find((c) => c.id === id);
  const open = editing || adding;
  return (
    <>
      {!days.length ? (
        <div className="empty">
          <span className="empty-emoji" aria-hidden>
            🗓️
          </span>
          <p>
            <strong>No plans yet.</strong>
            <br />
            Add pickups, check-ins and things to do, day by day. Places open in Google Maps.
          </p>
        </div>
      ) : (
        days.map((d) => {
          const label = tripDay(group, d.day);
          return (
            <section key={d.day} className={`plan-day ${d.day === today ? 'today' : d.day < today ? 'past' : ''}`}>
              <h3 className="month-head">
                {label && <span>{label} · </span>}
                {formatDate(d.day, { weekday: 'short', day: 'numeric', month: 'short' })}
                {d.day === today && <span className="pill">Today</span>}
              </h3>
              <ul className="list">
                {d.items.map((p) => {
                  const c = p.contactId ? contact(p.contactId) : null;
                  return (
                    <li key={p.id} className="plan-item">
                      <button className="plan-main" onClick={() => setEditing(p)}>
                        <span className="plan-time">{p.time || '—'}</span>
                        <span className="row-main">
                          <span className="row-title">{p.title}</span>
                          {p.details && <span className="row-sub pre">{p.details}</span>}
                        </span>
                      </button>
                      {(p.place || c || state.docs?.some((d) => d.planId === p.id)) && (
                        <div className="plan-links">
                          {p.place && (
                            <a className="chip" href={mapsLink(p.place)} target="_blank" rel="noreferrer">
                              📍 {p.place}
                            </a>
                          )}
                          {c && (
                            <a className="chip" href={telHref(c.phone)}>
                              📞 {c.name}
                            </a>
                          )}
                          <PlanDocChips state={state} planId={p.id} />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}
      {open && (
        <PlanSheet
          state={state}
          item={editing}
          defaultDay={days.length ? (group.tripStart && today < group.tripStart ? group.tripStart : today) : group.tripStart || today}
          reload={reload}
          onClose={() => (setEditing(null), onAddDone())}
        />
      )}
    </>
  );
}

function PlanSheet({ state, item, defaultDay, reload, onClose }) {
  const toast = useToast();
  const { group } = state;
  const [day, setDay] = useState(item?.day ?? defaultDay);
  const [time, setTime] = useState(item?.time ?? '');
  const [title, setTitle] = useState(item?.title ?? '');
  const [place, setPlace] = useState(item?.place ?? '');
  const [contactId, setContactId] = useState(item?.contactId ?? '');
  const [details, setDetails] = useState(item?.details ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function go(fn, msg) {
    setBusy(true);
    setError('');
    try {
      await fn();
      toast(msg);
      reload();
      onClose();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  const save = (e) => {
    e.preventDefault();
    go(
      () => api('save_plan', { groupId: group.id, id: item?.id, version: item?.version, day, time, title, place, details, contactId: contactId === '' ? null : Number(contactId) }),
      item ? 'Plan updated' : 'Added to the plan',
    );
  };
  const remove = () => window.confirm(`Delete “${item.title}” from the plan?`) && go(() => api('delete_plan', { groupId: group.id, id: item.id, version: item.version }), 'Deleted');

  // Quick day picks: the trip's days, else the next few days.
  const start = group.tripStart || todayISO();
  const span = group.tripStart && group.tripEnd ? Math.min(14, (Date.parse(group.tripEnd) - Date.parse(group.tripStart)) / 86400000 + 1) : 5;
  const dayChips = Array.from({ length: span }, (_, i) => addDays(start, i));

  return (
    <Sheet title={item ? 'Edit plan' : 'Add to the plan'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field">
          <span>What</span>
          <input required maxLength={100} placeholder="e.g. Airport pickup" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus={!item} />
        </label>
        <div className="chip-row" aria-label="Pick a day">
          {dayChips.map((d) => (
            <button type="button" key={d} className={`chip ${d === day ? 'on' : ''}`} onClick={() => setDay(d)}>
              {tripDay(group, d) || formatDate(d, { weekday: 'short' })} · {formatDate(d)}
            </button>
          ))}
        </div>
        <div className="two-col">
          <label className="field">
            <span>Day</span>
            <input type="date" required value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
          <label className="field">
            <span>Time (optional)</span>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
        <label className="field">
          <span>Place (optional)</span>
          <input maxLength={200} placeholder="e.g. Baga Beach, Goa" value={place} onChange={(e) => setPlace(e.target.value)} />
        </label>
        {state.contacts.length > 0 && (
          <label className="field">
            <span>Contact (optional)</span>
            <select value={contactId} onChange={(e) => setContactId(e.target.value)}>
              <option value="">None</option>
              {state.contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>Details (optional)</span>
          <textarea rows={3} maxLength={500} placeholder="Booking number, what to carry…" value={details} onChange={(e) => setDetails(e.target.value)} />
        </label>
        <ErrorText error={error} />
        <div className="form-actions">
          <button className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : item ? 'Save' : 'Add'}
          </button>
          {item && (
            <button type="button" className="btn danger" disabled={busy} onClick={remove}>
              Delete
            </button>
          )}
        </div>
      </form>
    </Sheet>
  );
}

// ---------- checklist ----------

function ChecklistView({ state, reload, adding, onAddDone }) {
  const toast = useToast();
  const { name } = people(state);
  const [who, setWho] = useState('all');
  const [editing, setEditing] = useState(null);
  const gid = state.group.id;
  const me = state.meId;
  const items = state.checklist.filter((c) => who === 'all' || c.assignee === me);
  const done = state.checklist.filter((c) => c.done).length;
  const remove = (c) => deleteItemSoon(gid, c, { toast, reload });
  const toggle = (c) => run(toast, () => api('toggle_item', { groupId: gid, id: c.id, done: !c.done }), reload);

  const section = (kind, title) => {
    const list = items.filter((c) => c.kind === kind).sort((a, b) => a.done - b.done || a.id - b.id);
    if (!list.length) return null;
    return (
      <section>
        <h3 className="sub-head">{title}</h3>
        <ul className="list check-list">
          {list.map((c) => (
            <SwipeRow key={c.id} className={c.done ? 'done' : ''} enabled={isOn('swipe')} onDelete={() => remove(c)}>
              <label className="check-item">
                <input type="checkbox" checked={c.done} onChange={() => toggle(c)} />
                <span className="row-main">
                  <span className="row-title">{c.text}</span>
                  {(c.assignee || c.done) && (
                    <span className="row-sub">
                      {c.assignee ? `For ${name(c.assignee) === 'You' ? 'you' : name(c.assignee)}` : ''}
                      {c.assignee && c.done && c.doneBy ? ' · ' : ''}
                      {c.done && c.doneBy ? `ticked by ${name(c.doneBy) === 'You' ? 'you' : name(c.doneBy)}` : ''}
                    </span>
                  )}
                </span>
              </label>
              <button className="icon-btn small-icon" aria-label={`Edit ${c.text}`} onClick={() => setEditing(c)}>
                ✎
              </button>
            </SwipeRow>
          ))}
        </ul>
      </section>
    );
  };

  return (
    <>
      <QuickItem state={state} reload={reload} />
      {state.checklist.length > 0 && (
        <>
          <div className="check-progress">
            <span className="small">
              <strong>{done}</strong> of {state.checklist.length} done
            </span>
            <div className="progress">
              <span className="tone-good" style={{ width: `${(done / state.checklist.length) * 100}%` }} />
            </div>
          </div>
          {me !== ADMIN_MEMBER && (
            <Segmented
              label="Whose items"
              value={who}
              onChange={setWho}
              options={[
                { value: 'all', label: 'Everything' },
                { value: 'mine', label: 'Mine' },
              ]}
            />
          )}
        </>
      )}
      {section('pack', '🎒 To pack')}
      {section('todo', '📝 To do')}
      {items.length > 0 && isOn('swipe') && <p className="muted small swipe-hint">Swipe an item left to delete it.</p>}
      {!items.length && (
        <p className="muted center">
          {state.checklist.length ? 'Nothing assigned to you.' : 'Add what to pack and what needs doing. Anyone in the group can tick things off.'}
        </p>
      )}
      {(editing || adding) && <ItemSheet state={state} item={editing} reload={reload} onClose={() => (setEditing(null), onAddDone())} />}
    </>
  );
}

function QuickItem({ state, reload }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [kind, setKind] = useState('pack');
  const [busy, setBusy] = useState(false);
  async function add(e) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    await run(toast, () => api('save_item', { groupId: state.group.id, text, kind }), () => {
      setText('');
      reload();
    });
    setBusy(false);
  }
  return (
    <form className="quick-item" onSubmit={add}>
      <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="pack">🎒 Pack</option>
        <option value="todo">📝 To do</option>
      </select>
      <input maxLength={120} placeholder={kind === 'pack' ? 'e.g. Sunscreen' : 'e.g. Book the cab'} value={text} onChange={(e) => setText(e.target.value)} aria-label="New item" />
      <button className="btn primary" disabled={busy || !text.trim()}>
        Add
      </button>
    </form>
  );
}

function ItemSheet({ state, item, reload, onClose }) {
  const toast = useToast();
  const { active } = people(state);
  const [text, setText] = useState(item?.text ?? '');
  const [kind, setKind] = useState(item?.kind ?? 'pack');
  const [assignee, setAssignee] = useState(item?.assignee ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function go(fn, msg) {
    setBusy(true);
    try {
      await fn();
      toast(msg);
      reload();
      onClose();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  const save = (e) => {
    e.preventDefault();
    go(() => api('save_item', { groupId: state.group.id, id: item?.id, text, kind, assignee: assignee === '' ? null : Number(assignee) }), item ? 'Saved' : 'Added');
  };
  return (
    <Sheet title={item ? 'Edit item' : 'Add to the checklist'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <Segmented
          label="Kind"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'pack', label: '🎒 To pack' },
            { value: 'todo', label: '📝 To do' },
          ]}
        />
        <label className="field">
          <span>Item</span>
          <input required maxLength={120} value={text} onChange={(e) => setText(e.target.value)} autoFocus={!item} />
        </label>
        <label className="field">
          <span>Who's on it? (optional)</span>
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Anyone</option>
            {active.map((m) => (
              <option key={m.id} value={m.id}>
                {m.isMe ? `${m.name} (you)` : m.name}
              </option>
            ))}
          </select>
        </label>
        <ErrorText error={error} />
        <div className="form-actions">
          <button className="btn primary" disabled={busy}>
            {item ? 'Save' : 'Add'}
          </button>
          {item && (
            <button type="button" className="btn danger" disabled={busy} onClick={() => (deleteItemSoon(state.group.id, item, { toast, reload }), onClose())}>
              Delete
            </button>
          )}
        </div>
      </form>
    </Sheet>
  );
}

// ---------- polls ----------

function PollsView({ state, reload, adding, onAddDone }) {
  return (
    <>
      {!state.polls.length ? (
        <div className="empty">
          <span className="empty-emoji" aria-hidden>
            📊
          </span>
          <p>
            <strong>No polls yet.</strong>
            <br />
            Ask the group: where to eat, which beach, what time to leave.
          </p>
        </div>
      ) : (
        <div className="polls">
          {state.polls.map((p) => (
            <PollCard key={p.id} state={state} poll={p} reload={reload} />
          ))}
        </div>
      )}
      {adding && <PollSheet state={state} reload={reload} onClose={onAddDone} />}
    </>
  );
}

function PollCard({ state, poll, reload }) {
  const toast = useToast();
  const { name } = people(state);
  const me = state.meId;
  const gid = state.group.id;
  const voters = new Set(poll.votes.flat());
  const most = Math.max(0, ...poll.votes.map((v) => v.length));
  const mine = poll.votes.map((v, i) => (v.includes(me) ? i : -1)).filter((i) => i >= 0);
  const canManage = poll.by === me || state.group.isOwner || me === ADMIN_MEMBER;
  const canVote = !poll.closed && me !== ADMIN_MEMBER;

  const vote = (i) => {
    let choices;
    if (poll.multi) choices = mine.includes(i) ? mine.filter((c) => c !== i) : [...mine, i];
    else choices = mine.includes(i) ? [] : [i];
    run(toast, () => api('vote_poll', { groupId: gid, id: poll.id, choices }), reload);
  };
  const close = () => run(toast, () => api('close_poll', { groupId: gid, id: poll.id, closed: !poll.closed }), reload);
  const remove = () => window.confirm('Delete this poll?') && run(toast, () => api('delete_poll', { groupId: gid, id: poll.id }), reload);

  return (
    <section className={`poll-card ${poll.closed ? 'closed' : ''}`}>
      <h3>{poll.question}</h3>
      <p className="muted small">
        {name(poll.by)} asked · {voters.size} {voters.size === 1 ? 'vote' : 'votes'}
        {poll.multi ? ' · pick any' : ''}
        {poll.closed ? ' · closed' : ''}
      </p>
      <ul className="poll-options">
        {poll.options.map((o, i) => {
          const n = poll.votes[i].length;
          const pct = voters.size ? Math.round((n / voters.size) * 100) : 0;
          const lead = n > 0 && n === most;
          return (
            <li key={i}>
              <button
                className={`poll-option ${mine.includes(i) ? 'mine' : ''} ${lead && poll.closed ? 'won' : ''}`}
                disabled={!canVote}
                aria-pressed={mine.includes(i)}
                onClick={() => vote(i)}
              >
                <span className="poll-bar" style={{ width: `${pct}%` }} aria-hidden />
                <span className="poll-label">
                  {mine.includes(i) ? '✓ ' : ''}
                  {o}
                  {lead && poll.closed ? ' 🏆' : ''}
                </span>
                <span className="poll-count">{n ? `${n} · ${pct}%` : ''}</span>
              </button>
              {n > 0 && <span className="poll-voters small muted">{poll.votes[i].map((m) => (name(m) === 'You' ? 'you' : name(m))).join(', ')}</span>}
            </li>
          );
        })}
      </ul>
      {canManage && (
        <div className="row-buttons">
          <button className="link-btn" onClick={close}>
            {poll.closed ? 'Reopen' : 'Close poll'}
          </button>
          <button className="link-btn danger-text" onClick={remove}>
            Delete
          </button>
        </div>
      )}
    </section>
  );
}

function PollSheet({ state, reload, onClose }) {
  const toast = useToast();
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('create_poll', { groupId: state.group.id, question, options, multi });
      toast('Poll created');
      reload();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Sheet title="New poll" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field">
          <span>Question</span>
          <input required maxLength={120} placeholder="e.g. Dinner tonight?" value={question} onChange={(e) => setQuestion(e.target.value)} autoFocus />
        </label>
        <fieldset className="field">
          <legend>Options</legend>
          {options.map((o, i) => (
            <div key={i} className="inline-add">
              <input maxLength={60} placeholder={`Option ${i + 1}`} value={o} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} aria-label={`Option ${i + 1}`} />
              {options.length > 2 && (
                <button type="button" className="chip-x" aria-label={`Remove option ${i + 1}`} onClick={() => setOptions(options.filter((_, j) => j !== i))}>
                  ×
                </button>
              )}
            </div>
          ))}
          {options.length < 6 && (
            <button type="button" className="link-btn" onClick={() => setOptions([...options, ''])}>
              + Add option
            </button>
          )}
        </fieldset>
        <label className="check-row">
          <input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} />
          <span>People can pick more than one</span>
        </label>
        <ErrorText error={error} />
        <button className="btn primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create poll'}
        </button>
      </form>
    </Sheet>
  );
}
