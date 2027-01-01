// Deleting with a few seconds to undo. The item is hidden at once, but the server is only told when the
// time is up (or the app goes to the background), so an undo brings back exactly what was there.
import { useEffect, useState } from 'react';
import { api } from './api';

const WAIT = 5000;
const hidden = new Set(); // ids are never reused, so deleted ones can stay in here
let batch = null; // { items, timer, toast, reload, close }

const changed = () => window.dispatchEvent(new Event('spliteasy:undo-delete'));

/** Hides a checklist item and deletes it after WAIT ms. Several in a row share one Undo. */
export function deleteItemSoon(groupId, item, { toast, reload }) {
  const items = [...(batch?.items ?? []), { groupId, id: item.id, text: item.text }];
  clearTimeout(batch?.timer);
  hidden.add(item.id);
  batch = { items, toast, reload, timer: setTimeout(flush, WAIT) };
  const label = items.length === 1 ? `Deleted “${item.text.length > 24 ? `${item.text.slice(0, 23)}…` : item.text}”` : `${items.length} items deleted`;
  batch.close = toast(label, 'ok', { label: 'Undo', ms: WAIT, onClick: undo });
  changed();
}

function undo() {
  if (!batch) return;
  clearTimeout(batch.timer);
  for (const i of batch.items) hidden.delete(i.id);
  batch = null;
  changed();
}

async function flush() {
  if (!batch) return;
  const { items, timer, toast, reload, close } = batch;
  batch = null;
  clearTimeout(timer);
  close();
  const results = await Promise.allSettled(items.map((i) => api('delete_item', { groupId: i.groupId, id: i.id }, { keepalive: true })));
  let failed = null;
  results.forEach((r, n) => {
    if (r.status !== 'rejected' || r.reason.status === 409) return; // 409: someone else deleted it first
    failed = r.reason;
    hidden.delete(items[n].id);
  });
  if (failed) {
    toast(`Not deleted. ${failed.message}`, 'err');
    changed();
  }
  reload();
}

// Leaving the app ends the wait: a phone may close it in the background at any time.
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
window.addEventListener('pagehide', flush);

/** The list without items that are being deleted. */
export function useNotDeleted(list) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener('spliteasy:undo-delete', on);
    return () => window.removeEventListener('spliteasy:undo-delete', on);
  }, []);
  return list?.some((x) => hidden.has(x.id)) ? list.filter((x) => !hidden.has(x.id)) : list;
}
