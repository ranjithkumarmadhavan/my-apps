// Tickets & documents: sorting them by when they're needed, shrinking photos before upload, and keeping
// copies on the phone so a boarding pass opens at the airport even without a signal.
import { useEffect, useState } from 'react';
import { api } from './api';
import { cacheDelete, cacheGet, cacheSet } from './offlineCache';
import { addDays } from './trip';

export const DOC_KINDS = [
  { id: 'flight', emoji: '✈️', label: 'Flight' },
  { id: 'stay', emoji: '🏨', label: 'Stay' },
  { id: 'cab', emoji: '🚕', label: 'Cab' },
  { id: 'train', emoji: '🚆', label: 'Train / bus' },
  { id: 'entry', emoji: '🎟️', label: 'Entry' },
  { id: 'other', emoji: '📄', label: 'Other' },
];
export const docEmoji = (kind) => DOC_KINDS.find((k) => k.id === kind)?.emoji ?? '📄';

export const DOCS_MAX = 50;
export const PDF_MAX = 10 * 1024 * 1024;
const PHOTO_SIDE = 2000; // sharp enough for QR codes and barcodes, small enough for slow mobile data

/** 'today' | 'upcoming' | 'trip' (no dates: the whole trip) | 'done' (ticked off, or its dates have passed). */
export function docWhen(doc, today) {
  if (doc.done) return 'done';
  if (!doc.from) return 'trip';
  if (doc.to < today) return 'done';
  if (doc.from > today) return 'upcoming';
  return 'today';
}

/** The documents in the order they're needed: today's first, then coming up, whole trip, then done. */
export function docSections(docs, today) {
  const by = { today: [], upcoming: [], trip: [], done: [] };
  for (const d of docs) by[docWhen(d, today)].push(d);
  const when = (a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : (a.time || '99') < (b.time || '99') ? -1 : (a.time || '99') > (b.time || '99') ? 1 : a.id - b.id);
  by.today.sort((a, b) => ((a.time || '99') < (b.time || '99') ? -1 : (a.time || '99') > (b.time || '99') ? 1 : a.id - b.id));
  by.upcoming.sort(when);
  by.done.sort((a, b) => -when({ ...a, from: a.from ?? '' }, { ...b, from: b.from ?? '' }));
  return [
    { id: 'today', title: 'Today', docs: by.today },
    { id: 'upcoming', title: 'Coming up', docs: by.upcoming },
    { id: 'trip', title: 'Whole trip', docs: by.trip },
    { id: 'done', title: 'Done', docs: by.done },
  ].filter((s) => s.docs.length);
}

export const docsForDay = (docs, day) => docs.filter((d) => !d.done && d.from && d.from <= day && d.to >= day);

export function formatSize(bytes) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// ---------- picking a file ----------

/**
 * Turns a picked file into what gets uploaded: photos are redrawn at most PHOTO_SIDE px as JPEG (an
 * iPhone photo of 4-8 MB becomes a few hundred KB, and its location data is dropped); PDFs go as they are.
 * Returns { blob, mime, name } or throws with a message to show.
 */
export async function prepareFile(file) {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (isPdf) {
    if (file.size > PDF_MAX) throw new Error(`That PDF is ${formatSize(file.size)}. The limit is 10 MB.`);
    return { blob: file, mime: 'application/pdf', name: file.name };
  }
  if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|heic|heif|gif)$/i.test(file.name)) {
    throw new Error('Please choose a photo or a PDF.');
  }
  let img;
  try {
    img = await decodeImage(file);
  } catch {
    throw new Error("This photo type can't be opened here. Take a screenshot of it and add the screenshot instead.");
  }
  const scale = Math.min(1, PHOTO_SIDE / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error("This photo couldn't be prepared. Please try another one.");
  return { blob, mime: 'image/jpeg', name: file.name };
}

async function decodeImage(file) {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // older Safari: fall back to an <img>
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error("Couldn't read the file."));
    r.readAsDataURL(blob);
  });
}

/** A name to start with, from the file's name: "IMG_2041.jpeg" → "", "Hotel-booking_Goa.pdf" → "Hotel booking Goa". */
export function nameFromFile(name) {
  const base = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return /^(img|image|scan|screenshot|screen shot|photo|pxl|dsc|whatsapp image)\b/i.test(base) ? '' : base.slice(0, 80);
}

// ---------- copies on this phone ----------

const fileKey = (groupId, id) => `doc:${groupId}:${id}`;
const indexKey = (groupId) => `docs:${groupId}`;
const changed = () => window.dispatchEvent(new Event('spliteasy:docs-cached'));

async function savedIds(groupId) {
  return (await cacheGet(indexKey(groupId)))?.value ?? [];
}

// Changes to the list of saved copies run one at a time, so two downloads finishing together can't lose one.
let indexQueue = Promise.resolve();
function updateIndex(groupId, change) {
  indexQueue = indexQueue
    .then(async () => cacheSet(indexKey(groupId), change(await savedIds(groupId))))
    .catch(() => {})
    .then(changed);
  return indexQueue;
}

/** The file as { mime, blob }: the copy on this phone if there is one, else from the server (then kept). */
export async function getDocFile(groupId, doc) {
  const hit = await cacheGet(fileKey(groupId, doc.id));
  if (hit?.value?.blob) return hit.value;
  const res = await api('doc_file', { groupId, id: doc.id });
  const blob = await (await fetch(`data:${res.mime};base64,${res.data}`)).blob();
  const value = { mime: res.mime, blob };
  await cacheSet(fileKey(groupId, doc.id), value);
  await updateIndex(groupId, (ids) => (ids.includes(doc.id) ? ids : [...ids, doc.id]));
  return value;
}

/**
 * Keeps copies of the documents needed from today on (and whole-trip ones) on this phone, and drops
 * copies of documents that were deleted. Runs quietly in the background whenever the group loads.
 */
let syncing = null;
export function syncDocCopies(groupId, docs, today) {
  if (syncing || !navigator.onLine) return;
  syncing = (async () => {
    try {
      const live = new Set(docs.map((d) => d.id));
      const ids = await savedIds(groupId);
      const gone = ids.filter((id) => !live.has(id));
      if (gone.length) {
        for (const id of gone) await cacheDelete(fileKey(groupId, id));
        await updateIndex(groupId, (list) => list.filter((id) => live.has(id)));
      }
      const soon = addDays(today, 7);
      for (const d of docs) {
        const w = docWhen(d, today);
        if (w === 'done' || (w === 'upcoming' && d.from > soon) || ids.includes(d.id)) continue;
        await getDocFile(groupId, d).catch(() => {});
      }
    } finally {
      syncing = null;
    }
  })();
}

/** Ids of this group's documents that have a copy on this phone (updates as copies are made). */
export function useSavedDocs(groupId, docsKey) {
  const [ids, setIds] = useState(() => new Set());
  useEffect(() => {
    let live = true;
    const load = () => savedIds(groupId).then((list) => live && setIds(new Set(list)));
    load();
    window.addEventListener('spliteasy:docs-cached', load);
    return () => {
      live = false;
      window.removeEventListener('spliteasy:docs-cached', load);
    };
  }, [groupId, docsKey]);
  return ids;
}

// ---------- opening one ----------

/** Opens the full-screen viewer (DocViewerHost, mounted on the group screen). */
export const openDoc = (groupId, doc) => window.dispatchEvent(new CustomEvent('spliteasy:open-doc', { detail: { groupId, doc } }));
