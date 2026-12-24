// Loads a group's full state and keeps it fresh: polls every few seconds while the tab is
// visible, but the server only sends data when the group's version has changed.
// The last loaded state is kept on the device, so the group shows instantly and stays readable
// offline (`offline` + `syncedAt` tell the screen it's looking at the saved copy).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { cacheGet, cacheSet } from './offlineCache';
import { applyOutbox, flush, pendingCount, useOutbox } from './outbox';
import { setSwitchesOff } from './switches';

const POLL_MS = 4000;
export const ADMIN_MEMBER = 0; // "by" id of changes made by the system admin, who is never a member

export function useGroup(id) {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [syncedAt, setSyncedAt] = useState(null);
  const version = useRef(null);
  const latest = useRef(null); // newest state, for re-saving after "unchanged" replies
  const fresh = useRef(false); // true once the server has answered, so the cache can't overwrite it
  const key = `group:${id}`;

  const load = useCallback(
    async (force = false) => {
      try {
        if (pendingCount()) await flush(); // send changes made offline before asking for the latest
        const d = await api('group', force || version.current === null ? { id } : { id, since: version.current });
        fresh.current = true;
        // The admin switched a feature on or off: fetch the whole group again (its tool list changes).
        if (d.unchanged && setSwitchesOff(d.appOff)) return load(true);
        if (!d.unchanged) {
          version.current = d.group.version;
          latest.current = d;
          setSwitchesOff(d.appOff);
          setState(d);
        }
        // The admin's look into someone else's group (meId 0) isn't kept on the device.
        if (latest.current && latest.current.meId !== ADMIN_MEMBER) cacheSet(key, latest.current);
        setSyncedAt(Date.now());
        setOffline(false);
        setError('');
      } catch (e) {
        if (e.status === 0) setOffline(true); // keep showing whatever we have
        else setError(e.message);
      }
    },
    [id, key],
  );

  useEffect(() => {
    version.current = null;
    latest.current = null;
    fresh.current = false;
    setState(null);
    setOffline(false);
    setSyncedAt(null);
    cacheGet(key).then((c) => {
      if (!c || fresh.current) return;
      latest.current = c.value;
      version.current = c.value.group.version;
      setState(c.value);
      setSyncedAt(c.savedAt);
    });
    load(true);
    const t = setInterval(() => document.visibilityState === 'visible' && load(), POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    const onSynced = () => load(true);
    window.addEventListener('spliteasy:synced', onSynced);
    return () => {
      window.removeEventListener('spliteasy:synced', onSynced);
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [load, key]);

  // Changes still waiting to be sent are shown as if saved, marked `pending`.
  const queue = useOutbox(id);
  const merged = useMemo(() => applyOutbox(state, queue), [state, queue]);
  return { state: merged, error, offline, syncedAt, queue, reload: () => load(true) };
}

/** Lookup helpers over a group state. */
export function people(state) {
  const byId = new Map(state.members.map((m) => [m.id, m]));
  const name = (id) => {
    if (id === ADMIN_MEMBER) return 'System admin';
    const m = byId.get(id);
    if (!m) return 'Someone';
    return m.isMe ? 'You' : m.name;
  };
  // Object form: "Arun paid you" rather than "Arun paid You".
  const obj = (id) => (byId.get(id)?.isMe ? 'you' : name(id));
  return { byId, name, obj, active: state.members.filter((m) => !m.removed) };
}
