import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { linkProps, navigate } from '../lib/router';
import { formatMoney } from '../lib/money';
import { Avatar, ErrorText, Segmented, Spinner, TopBar } from '../components/ui.jsx';

// System admin dashboard. Only reachable when the server says user.isAdmin, and every admin_* action
// is checked again on the server.

const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'groups', label: 'Groups' },
  { value: 'people', label: 'People' },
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
        {tab === 'groups' ? <GroupsList /> : tab === 'people' ? <PeopleList /> : <Overview />}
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
