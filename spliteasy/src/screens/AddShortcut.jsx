// "Add expense" app-icon shortcut (long-press the SplitEasy icon): opens the expense form of the
// group used last on this phone, or the groups list when there isn't one yet.
import { useEffect } from 'react';
import { navigate } from '../lib/router';
import { isOn } from '../lib/switches';
import { Spinner } from '../components/ui.jsx';

const KEY = 'spliteasy:last-group';

export function rememberGroup(userId, groupId) {
  try {
    localStorage.setItem(KEY, `${userId}:${groupId}`);
  } catch {
    // storage blocked: the shortcut just opens the groups list
  }
}

export default function AddShortcut({ user }) {
  useEffect(() => {
    let target = '/';
    try {
      const [uid, gid] = (localStorage.getItem(KEY) ?? '').split(':').map(Number);
      if (uid === user.id && gid > 0 && isOn('shortcut')) target = `/g/${gid}/expense/new`;
    } catch {
      // storage blocked
    }
    navigate(target, { replace: true });
  }, [user.id]);
  return <Spinner />;
}
