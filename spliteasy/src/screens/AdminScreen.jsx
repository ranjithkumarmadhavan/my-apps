import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { linkProps, navigate } from '../lib/router';
import { formatMoney } from '../lib/money';
import { SWITCHES, setSwitchesOff } from '../lib/switches';
import { Avatar, ErrorText, Segmented, Sheet, Spinner, TopBar, useToast } from '../components/ui.jsx';

// System admin dashboard. Only reachable when the server says user.isAdmin, and every admin_* action
// is checked again on the server.

const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'groups', label: 'Groups' },
  { value: 'people', label: 'People' },
  { value: 'ideas', label: 'Ideas' },
  { value: 'features', label: 'Features' },
];

/** "My groups | Dashboard" switch at the top of the admin's home page. */
export function HomeTabs({ value }) {
  return (
    <div className="home-tabs">
      <Segmented
        label="Home sections"
        value={value}
        options={[
          { value: 'groups', label: 'My groups' },
          { value: 'admin', label: 'Dashboard' },
        ]}
        onChange={(v) => navigate(v === 'admin' ? '/admin' : '/')}
      />
    </div>
  );
}

export default function AdminScreen({ tab, user }) {
  return (
    <>
      <TopBar
        right={
          <a className="avatar-link" aria-label="Your account" {...linkProps('/account')}>
            <Avatar name={user.name} size={34} />
          </a>
        }
      />
      <main className="wrap page">
        <HomeTabs value="admin" />
        <h1 className="page-title">Dashboard</h1>
        <Segmented label="Dashboard sections" value={tab} options={TABS} onChange={(t) => navigate(`/admin?tab=${t}`, { replace: true })} />
        {tab === 'groups' ? (
          <GroupsList />
        ) : tab === 'people' ? (
          <PeopleList />
        ) : tab === 'ideas' ? (
          <IdeasBoard />
        ) : tab === 'features' ? (
          <FeatureSwitches />
        ) : (
          <Overview />
        )}
      </main>
    </>
  );
}

function ago(at) {
  if (!at) return 'not recorded yet';
  const mins = Math.floor((Date.now() / 1000 - at) / 60);
  if (mins < 5) return 'active now';
  if (mins < 60) return `active ${mins} min ago`;
  return `active ${new Date(at * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`;
}

function Overview() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const load = () =>
      api('admin_overview')
        .then((d) => (setData(d), setError('')))
        .catch((e) => setError(e.message));
    load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 30000);
    return () => clearInterval(t);
  }, []);

  if (!data) return error ? <ErrorText error={error} /> : <Spinner />;
  return (
    <>
      <div className="stat-grid">
        <a className="stat-card" {...linkProps('/admin?tab=people')}>
          <span className="muted">Accounts</span>
          <strong>{data.accounts}</strong>
          <span className="muted small">{data.newThisWeek} new this week</span>
        </a>
        <a className="stat-card" {...linkProps('/admin?tab=people')}>
          <span className="muted">Signed in</span>
          <strong>{data.signedIn}</strong>
          <span className="muted small">on at least one device</span>
        </a>
        <a className="stat-card" {...linkProps('/admin?tab=groups')}>
          <span className="muted">Groups</span>
          <strong>{data.groups}</strong>
          <span className="muted small">tap to see them all</span>
        </a>
        <div className="stat-card">
          <span className="muted">Expenses</span>
          <strong>{data.expenses}</strong>
          <span className="muted small">across all groups</span>
        </div>
      </div>
      <h2 className="sub-head">Active people</h2>
      <ul className="list">
        {[
          ['Right now (last 5 minutes)', data.activeNow],
          ['Last 24 hours', data.activeDay],
          ['Last 7 days', data.activeWeek],
        ].map(([label, n]) => (
          <li key={label} className="list-row">
            <span className="row-main">{label}</span>
            <strong>{n}</strong>
          </li>
        ))}
      </ul>
      <ErrorText error={error} />
    </>
  );
}

/** Search box + results for an admin_* list action. */
function useSearch(action) {
  const [q, setQ] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stale = false;
    const t = setTimeout(
      () =>
        api(action, { q })
          .then((d) => !stale && (setData(d), setError('')))
          .catch((e) => !stale && setError(e.message)),
      q ? 250 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [action, q]);
  return { q, setQ, data, error };
}

function SearchList({ search, placeholder, rows, children }) {
  const { q, setQ, data, error } = search;
  return (
    <div className="admin-list">
      <input type="search" aria-label={placeholder} placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
      <ErrorText error={error} />
      {!data && !error && <Spinner />}
      {data && (rows.length ? <ul className="list">{children}</ul> : <p className="muted">Nothing found.</p>)}
      {data && rows.length === data.limit && <p className="muted small">Showing the latest {data.limit}. Search to find older ones.</p>}
    </div>
  );
}

function GroupsList() {
  const search = useSearch('admin_groups');
  const rows = search.data?.groups ?? [];
  return (
    <SearchList search={search} placeholder="Search by group or creator" rows={rows}>
      {rows.map((g) => (
        <li key={g.id}>
          <a className="list-row" {...linkProps(`/g/${g.id}`)}>
            <span className="group-emoji" aria-hidden>
              {g.emoji}
            </span>
            <span className="row-main">
              <span className="row-title">{g.name}</span>
              <span className="row-sub">by {g.owner || 'unknown'}</span>
              <span className="row-sub">
                {g.members} {g.members === 1 ? 'person' : 'people'} · {g.expenses} {g.expenses === 1 ? 'expense' : 'expenses'}
              </span>
            </span>
            <span className="row-end">
              {g.totals.length ? (
                g.totals.map((t) => (
                  <strong key={t.currency} className="money">
                    {formatMoney(t.amount, t.currency)}
                  </strong>
                ))
              ) : (
                <span className="muted small">no expenses</span>
              )}
            </span>
          </a>
        </li>
      ))}
    </SearchList>
  );
}

function PeopleList() {
  const search = useSearch('admin_users');
  const rows = search.data?.users ?? [];
  return (
    <SearchList search={search} placeholder="Search by name or email" rows={rows}>
      {rows.map((u) => (
        <li key={u.id} className="list-row">
          <Avatar name={u.name} size={36} />
          <span className="row-main">
            <span className="row-title">{u.name}</span>
            <span className="row-sub">{u.email}</span>
            <span className="row-sub">
              Joined {new Date(u.createdAt * 1000).toLocaleDateString('en-IN', { dateStyle: 'medium' })} · {u.groups}{' '}
              {u.groups === 1 ? 'group' : 'groups'}
              {u.google && ' · Google'}
            </span>
            <span className="row-sub">{ago(u.lastSeen)}</span>
          </span>
          <span className="row-end">
            <span className={`small ${u.devices ? 'pos' : 'muted'}`}>{u.devices ? 'Signed in' : 'Signed out'}</span>
          </span>
        </li>
      ))}
    </SearchList>
  );
}

// ---------- ideas board: the admin's own notes for future changes ----------

const IDEA_APPS = [
  { id: 'spliteasy', label: 'SplitEasy' },
  { id: 'site', label: 'Apps site' },
  { id: 'new', label: 'New app' },
  { id: 'other', label: 'Other' },
];
const PRIORITIES = ['Low', 'Normal', 'High'];
const STATUSES = [
  { id: 'new', label: 'New' },
  { id: 'planned', label: 'Planned' },
  { id: 'done', label: 'Done' },
];
const appLabel = (id) => IDEA_APPS.find((a) => a.id === id)?.label ?? 'Other';
const statusLabel = (id) => STATUSES.find((x) => x.id === id)?.label ?? 'New';

function Chips({ label, options, value, onChange }) {
  return (
    <div className="tag-row" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={`chip ${value === o.id ? 'on' : ''}`} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Open ideas as a list to paste into a chat with Claude. */
function ideasForClaude(ideas) {
  const day = new Date().toLocaleDateString('en-IN', { dateStyle: 'medium' });
  const lines = [`Ideas for my apps (from the SplitEasy admin dashboard, ${day}):`];
  for (const app of IDEA_APPS) {
    const list = ideas.filter((i) => i.app === app.id);
    if (!list.length) continue;
    lines.push('', `## ${app.label}`);
    list.forEach((i, n) => lines.push(`${n + 1}. [${PRIORITIES[i.priority]} priority, ${statusLabel(i.status).toLowerCase()}] ${i.body.replace(/\n+/g, ' / ')}`));
  }
  return lines.join('\n');
}

function IdeasBoard() {
  const toast = useToast();
  const [ideas, setIdeas] = useState(null);
  const [error, setError] = useState('');
  const [show, setShow] = useState('open');
  const [draft, setDraft] = useState({ body: '', app: 'spliteasy', priority: 1 });
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [copyText, setCopyText] = useState(null);

  const load = () =>
    api('admin_ideas')
      .then((d) => (setIdeas(d.ideas), setError('')))
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  async function save(idea, msg) {
    try {
      await api('admin_save_idea', idea);
      if (msg) toast(msg);
      await load();
      return true;
    } catch (e) {
      toast(e.message, 'err');
      return false;
    }
  }

  async function add(e) {
    e.preventDefault();
    setBusy(true);
    if (await save(draft, 'Idea saved')) setDraft({ ...draft, body: '' });
    setBusy(false);
  }

  if (!ideas) return error ? <ErrorText error={error} /> : <Spinner />;
  const rank = (a, b) => b.priority - a.priority || (a.status === 'planned' ? -1 : 0) - (b.status === 'planned' ? -1 : 0) || b.id - a.id;
  const open = ideas.filter((i) => i.status !== 'done').sort(rank);
  const done = ideas.filter((i) => i.status === 'done').sort((a, b) => b.updatedAt - a.updatedAt);
  const list = show === 'done' ? done : open;

  async function copyAll() {
    const text = ideasForClaude(open);
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${open.length} ${open.length === 1 ? 'idea' : 'ideas'}. Paste them into Claude.`);
    } catch {
      setCopyText(text);
    }
  }

  return (
    <div className="ideas">
      <form className="idea-add" onSubmit={add}>
        <textarea
          rows={2}
          maxLength={2000}
          placeholder="Got an idea? Jot it down…"
          aria-label="New idea"
          value={draft.body}
          onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && add(e)}
        />
        <div className="idea-add-row">
          <Chips label="App" options={IDEA_APPS} value={draft.app} onChange={(app) => setDraft({ ...draft, app })} />
          <Chips
            label="Priority"
            options={PRIORITIES.map((label, id) => ({ id, label }))}
            value={draft.priority}
            onChange={(priority) => setDraft({ ...draft, priority })}
          />
        </div>
        <button className="btn primary" disabled={busy || !draft.body.trim()}>
          Add idea
        </button>
      </form>

      <div className="ideas-head">
        <Segmented
          label="Which ideas"
          value={show}
          onChange={setShow}
          options={[
            { value: 'open', label: `Open · ${open.length}` },
            { value: 'done', label: `Done · ${done.length}` },
          ]}
        />
        <button type="button" className="btn small" onClick={copyAll} disabled={!open.length}>
          📋 Copy for Claude
        </button>
      </div>

      {!list.length ? (
        <p className="muted">{show === 'done' ? 'Nothing finished yet.' : 'No open ideas. Add one above.'}</p>
      ) : (
        <ul className="notes">
          {list.map((i) => (
            <li key={i.id} className={`note-card idea p${i.priority} ${i.status}`}>
              <p className="note-body">{i.body}</p>
              <div className="note-foot">
                <span className="idea-meta">
                  <span className="pill">{appLabel(i.app)}</span>
                  {i.priority !== 1 && <span className={`pill prio-${i.priority}`}>{PRIORITIES[i.priority]}</span>}
                  {i.status === 'planned' && <span className="pill planned">Planned</span>}
                  <span className="muted small">{new Date(i.createdAt * 1000).toLocaleDateString('en-IN', { dateStyle: 'medium' })}</span>
                </span>
                <span className="note-actions">
                  {i.status === 'new' && (
                    <button type="button" className="link-btn" onClick={() => save({ ...i, status: 'planned' })}>
                      Plan
                    </button>
                  )}
                  <button type="button" className="link-btn" onClick={() => save({ ...i, status: i.status === 'done' ? 'new' : 'done' }, i.status === 'done' ? 'Reopened' : 'Marked done')}>
                    {i.status === 'done' ? 'Reopen' : 'Done'}
                  </button>
                  <button type="button" className="link-btn" onClick={() => setEditing(i)}>
                    Edit
                  </button>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}

      {editing && <IdeaSheet idea={editing} save={save} reload={load} onClose={() => setEditing(null)} />}
      {copyText && (
        <Sheet title="Copy for Claude" onClose={() => setCopyText(null)}>
          <p className="muted small">Select all of this and copy it.</p>
          <textarea readOnly rows={12} value={copyText} onFocus={(e) => e.target.select()} autoFocus />
        </Sheet>
      )}
    </div>
  );
}

function IdeaSheet({ idea, save, reload, onClose }) {
  const toast = useToast();
  const [f, setF] = useState(idea);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title="Edit idea" onClose={onClose}>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          if (await save(f, 'Idea saved')) onClose();
          else setBusy(false);
        }}
      >
        <label className="field">
          <span>Idea</span>
          <textarea required rows={5} maxLength={2000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
        </label>
        <div className="field">
          <span>App</span>
          <Chips label="App" options={IDEA_APPS} value={f.app} onChange={(app) => setF({ ...f, app })} />
        </div>
        <div className="field">
          <span>Priority</span>
          <Chips label="Priority" options={PRIORITIES.map((label, id) => ({ id, label }))} value={f.priority} onChange={(priority) => setF({ ...f, priority })} />
        </div>
        <div className="field">
          <span>Status</span>
          <Chips label="Status" options={STATUSES} value={f.status} onChange={(status) => setF({ ...f, status })} />
        </div>
        <button className="btn primary" disabled={busy || !f.body.trim()}>
          Save
        </button>
        <button
          type="button"
          className="btn danger"
          disabled={busy}
          onClick={async () => {
            if (!window.confirm('Delete this idea?')) return;
            try {
              await api('admin_delete_idea', { id: idea.id });
              toast('Idea deleted');
              reload();
              onClose();
            } catch (e) {
              toast(e.message, 'err');
            }
          }}
        >
          Delete idea
        </button>
      </form>
    </Sheet>
  );
}

/** Switch features off (and back on) for every user. Nothing is deleted while a feature is off. */
function FeatureSwitches() {
  const toast = useToast();
  const [off, setOff] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => {
    api('admin_switches')
      .then((d) => setOff(d.off))
      .catch((e) => setError(e.message));
  }, []);

  async function flip(f) {
    const turnOn = off.includes(f.id);
    if (!turnOn && !window.confirm(`Turn off "${f.label}" for everyone? It disappears from the app for all users until you turn it back on. Nothing is deleted.`)) return;
    setBusy(f.id);
    try {
      const d = await api('admin_set_switch', { name: f.id, on: turnOn });
      setOff(d.off);
      setSwitchesOff(d.off);
      toast(`${f.label} is ${turnOn ? 'on' : 'off'} for everyone`);
    } catch (e) {
      toast(e.message, 'err');
    }
    setBusy('');
  }

  if (error) return <ErrorText error={error} />;
  if (!off) return <Spinner />;
  const groups = [...new Set(SWITCHES.map((f) => f.group))];
  return (
    <div className="stack">
      <p className="muted small">
        Turn a feature off to hide it for every user, including you. Its data is kept, and turning it back on brings it back
        as it was (for trip tools, each group's own choice too). {off.length ? `${off.length} off right now.` : 'Everything is on.'}
      </p>
      {groups.map((g) => (
        <section key={g} className="stack">
          <h3 className="sub-head">{g}</h3>
          <ul className="tool-list">
            {SWITCHES.filter((f) => f.group === g).map((f) => (
              <li key={f.id}>
                <label className="tool-row">
                  <span className="tool-emoji" aria-hidden>
                    {f.emoji}
                  </span>
                  <span className="row-main">
                    <span className="row-title">{f.label}</span>
                    <span className="row-sub">{off.includes(f.id) ? 'Off for everyone' : f.blurb || 'On'}</span>
                  </span>
                  <input type="checkbox" className="switch" checked={!off.includes(f.id)} disabled={busy === f.id} onChange={() => flip(f)} />
                </label>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
