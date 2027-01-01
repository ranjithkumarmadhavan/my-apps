// Changes made without a connection. Expenses (add, edit, delete) and payments are kept in an on-device
// queue and sent, in order, once the phone is back online. New ones carry a random client id, so a
// retry after a dropped connection is never saved twice. An edit or delete that clashes with someone
// else's change (the server answers 409) waits in a "Needs your attention" card: keep mine or keep theirs.
// Until then, screens show the queued changes merged into the group (marked "Waiting to sync").
import { useEffect, useState } from 'react';
import { api } from './api';
import { isOn } from './switches';
import { allocate } from './money';
import { cacheGet, cacheSet } from './offlineCache';

const KEY = 'outbox';
const QUEUEABLE = ['save_expense', 'delete_expense', 'save_payment', 'save_private', 'delete_private', 'save_my_note'];
const isDelete = (action) => action.startsWith('delete_');
const isPrivate = (action) => action.endsWith('_private'); // their ids are counted separately from shared expenses

let items = []; // { cid, groupId, action, body, base?, status: 'pending'|'conflict'|'failed', error?, at }
let loadedFor = undefined;
const listeners = new Set();
const emit = () => listeners.forEach((f) => f(items));
const save = () => cacheSet(KEY, items);

export const newClientId = () =>
  crypto.randomUUID?.() ??
  '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));

/** Load the signed-in user's queue (call after the cache owner is set). */
export async function loadOutbox(userId) {
  if (loadedFor === userId) return;
  loadedFor = userId;
  items = [];
  emit();
  const c = userId == null ? null : await cacheGet(KEY);
  if (loadedFor !== userId) return;
  items = Array.isArray(c?.value) ? c.value : [];
  emit();
  flush();
}

/** Forget the queue in memory (the on-device copy is wiped with the rest of the cache on sign-out). */
export function resetOutbox() {
  loadedFor = undefined;
  items = [];
  emit();
}

const transient = (e) => e.status === 0 || e.status >= 500 || e.status === 401;

/**
 * Sends a change now, or queues it when there's no connection.
 * Returns { queued: true } when it was kept for later; throws for real errors (bad input etc.).
 */
export async function send(action, body) {
  if (!QUEUEABLE.includes(action)) return api(action, body);
  const b = { ...body };
  if (!b.id && !isDelete(action)) b.clientId ??= newClientId();

  // Changing something that's still waiting in the queue: change the queued copy instead.
  if (b.id < 0) {
    const queued = items.find((x) => x.tempId === b.id);
    if (queued) {
      if (isDelete(action)) items = items.filter((x) => x !== queued);
      else if (action === 'save_my_note') queued.body = { ...queued.body, myNote: b.note };
      else queued.body = { ...b, id: undefined, version: undefined, clientId: queued.body.clientId };
      save();
      emit();
      return { queued: true };
    }
  }

  // Offline adding switched off by the admin: send now or fail, like any other action.
  if (!isOn('offline')) return api(action, b);

  const pendingHere = items.some((x) => x.groupId === b.groupId && x.status === 'pending');
  if (!pendingHere && navigator.onLine !== false) {
    try {
      return await api(action, b);
    } catch (e) {
      if (!transient(e)) throw e;
    }
  }
  enqueue(action, b);
  flush();
  return { queued: true };
}

let tempSeq = -1;
function enqueue(action, body) {
  // Several offline edits of one expense collapse into one, checked against the version first seen.
  if (body.id > 0) {
    const prev = items.find((x) => x.status === 'pending' && x.body.id === body.id && x.groupId === body.groupId && isPrivate(x.action) === isPrivate(action));
    if (prev) {
      if (action === 'save_my_note' && prev.action === 'save_expense') prev.body = { ...prev.body, myNote: body.note };
      else {
        prev.action = action;
        prev.body = { ...body, version: prev.body.version ?? body.version };
      }
      save();
      emit();
      return;
    }
  }
  const tempId = body.id ? undefined : nextTemp();
  items = [...items, { cid: body.clientId ?? newClientId(), groupId: body.groupId, action, body, tempId, status: 'pending', at: Date.now() }];
  save();
  emit();
}
function nextTemp() {
  const used = items.map((x) => x.tempId ?? 0);
  tempSeq = Math.min(tempSeq, ...used, 0) - 1;
  return tempSeq;
}

let flushing = null;
/** Sends queued changes in order. Stops at the first one that still can't reach the server. */
export function flush() {
  if (flushing) return flushing; // one run at a time
  const run = sendQueued();
  flushing = run;
  // Cleared only after it's stored: an empty queue finishes before this line runs.
  run.finally(() => {
    if (flushing === run) flushing = null;
  });
  return run;
}

async function sendQueued() {
  let sentAny = false;
  for (const it of [...items]) {
    if (it.status !== 'pending' || !items.includes(it)) continue;
    try {
      await api(it.action, it.body);
      items = items.filter((x) => x !== it);
      sentAny = true;
    } catch (e) {
      if (transient(e)) break;
      it.status = e.status === 409 ? 'conflict' : 'failed';
      it.error = e.message;
    }
    save();
    emit();
  }
  if (sentAny) window.dispatchEvent(new Event('spliteasy:synced'));
  return sentAny;
}

/** Keep mine: send my version again on top of theirs (or as a new expense if theirs was deleted). */
export function keepMine(cid, state) {
  const it = items.find((x) => x.cid === cid);
  if (!it) return;
  const current = state.expenses.find((e) => e.id === it.body.id && !e.pending);
  if (it.action === 'delete_expense') {
    if (!current) return discard(cid); // already gone
    it.body = { ...it.body, version: current.version };
  } else if (current) it.body = { ...it.body, version: current.version };
  else {
    const { id, version, ...rest } = it.body;
    it.body = { ...rest, clientId: newClientId() };
  }
  it.status = 'pending';
  delete it.error;
  save();
  emit();
  flush();
}

export function discard(cid) {
  items = items.filter((x) => x.cid !== cid);
  save();
  emit();
}

/** Drop a queued payment or expense that hasn't been sent yet (by its temporary negative id). */
export function discardTemp(tempId) {
  items = items.filter((x) => x.tempId !== tempId);
  save();
  emit();
}

export const pendingCount = () => items.filter((x) => x.status === 'pending').length;

/** The queue, live. */
export function useOutbox(groupId) {
  const [list, setList] = useState(items);
  useEffect(() => {
    listeners.add(setList);
    setList(items);
    return () => listeners.delete(setList);
  }, []);
  return groupId === undefined ? list : list.filter((x) => x.groupId === groupId);
}

/** The group state with queued changes applied on top, marked `pending`. */
export function applyOutbox(state, queue) {
  if (!state || !queue.length) return state;
  let expenses = [...state.expenses];
  let payments = [...state.payments];
  let later = [...(state.later ?? [])];
  let mine = state.mine?.expenses ?? [];
  const notes = { ...state.mine?.notes };
  for (const it of queue) {
    if (it.status === 'failed') continue;
    const b = it.body;
    if (it.action === 'save_my_note') notes[b.id] = b.note;
    else if (it.action === 'delete_private') mine = mine.filter((e) => e.id !== b.id);
    else if (it.action === 'save_private') {
      const old = b.id ? mine.find((e) => e.id === b.id) : null;
      const e = { ...old, id: b.id || it.tempId, desc: b.desc, currency: b.currency, amount: b.amount, date: b.date, category: b.category ?? '', note: b.note ?? old?.note ?? '', createdAt: old?.createdAt ?? Math.floor(it.at / 1000), pending: true };
      mine = old ? mine.map((x) => (x === old ? e : x)) : [e, ...mine];
    } else if (it.action === 'delete_expense') {
      if (it.status === 'pending') expenses = expenses.filter((e) => e.id !== b.id);
    } else if (it.action === 'save_payment') {
      payments.unshift({
        id: it.tempId,
        from: b.from,
        to: b.to,
        currency: b.currency,
        amount: b.amount,
        date: b.date,
        note: b.note ?? '',
        kind: b.kind ?? '',
        createdBy: state.meId,
        createdAt: Math.floor(it.at / 1000),
        pending: true,
      });
    } else if (it.action === 'save_expense' && it.status === 'pending') {
      let shares;
      try {
        shares = allocate(b.amount, b.splitType, b.split, state.group.seq);
      } catch {
        continue;
      }
      const old = b.id ? expenses.find((e) => e.id === b.id) : null;
      const laterId = old?.laterId ?? b.laterId ?? (b.later ? it.tempId ?? -1e6 - b.id : null);
      if (b.later && !old?.laterId) {
        later.push({ id: laterId, title: b.desc, currency: b.currency, total: b.later.total, due: b.later.due || null, version: 0, by: state.meId, pending: true });
      }
      const e = {
        ...(old ?? { seq: state.group.seq, version: 0, createdBy: state.meId, createdAt: Math.floor(it.at / 1000) }),
        id: b.id || it.tempId,
        desc: b.desc,
        currency: b.currency,
        amount: b.amount,
        date: b.date,
        category: b.category ?? '',
        note: b.note ?? old?.note ?? '',
        splitType: b.splitType,
        kitty: !!b.kitty,
        inBudget: b.inBudget !== false,
        laterId,
        payers: b.payers,
        shares,
        updatedBy: state.meId,
        updatedAt: Math.floor(it.at / 1000),
        pending: true,
      };
      if ('myNote' in b) notes[e.id] = b.myNote;
      expenses = old ? expenses.map((x) => (x === old ? e : x)) : [e, ...expenses];
    }
  }
  const byDate = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt);
  return { ...state, expenses: expenses.sort(byDate), payments: payments.sort(byDate), later, mine: { budget: 0, ...state.mine, notes, expenses: mine } };
}

// Try again whenever the connection comes back.
if (typeof window !== 'undefined') window.addEventListener('online', () => flush());
