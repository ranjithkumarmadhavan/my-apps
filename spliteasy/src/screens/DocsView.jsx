// Tickets & documents: flight tickets, hotel and cab bookings and the like, shown in the order they're
// needed (today's on top, ticked-off and past ones struck out at the end) and opened in a full-screen viewer that works offline.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { ADMIN_MEMBER, people } from '../lib/useGroup';
import { addDays, hasTool, tripDay } from '../lib/trip';
import {
  DOCS_MAX,
  DOC_KINDS,
  docEmoji,
  docSections,
  docWhen,
  docsForDay,
  formatSize,
  getDocFile,
  nameFromFile,
  openDoc,
  prepareFile,
  toBase64,
  useSavedDocs,
} from '../lib/docs';
import { isOn } from '../lib/switches';
import { ErrorText, Segmented, Sheet, Spinner, formatDate, todayISO, useToast } from '../components/ui.jsx';

export const canChange = (state, d) =>
  d.by === state.meId || (!d.private && (state.group.isOwner || state.meId === ADMIN_MEMBER));

function whenText(group, d, today) {
  if (!d.from) return 'Whole trip';
  const day = (iso) => formatDate(iso, { weekday: 'short', day: 'numeric', month: 'short' });
  const time = d.time ? ` · ${d.time}` : '';
  if (d.from === d.to) {
    if (d.from === today) return `Today${time}`;
    const label = tripDay(group, d.from);
    return `${label ? `${label} · ` : ''}${day(d.from)}${time}`;
  }
  if (docWhen(d, today) === 'today') return `Until ${day(d.to)}`;
  return `${formatDate(d.from)} – ${formatDate(d.to)}${time}`;
}

// ---------- list ----------

export default function DocsView({ state, reload, adding, onAddDone }) {
  const toast = useToast();
  const [editing, setEditing] = useState(null);
  const today = todayISO();
  const docs = state.docs ?? [];
  const saved = useSavedDocs(state.group.id, docs.map((d) => d.id).join());
  const sections = docSections(docs, today);
  const { name } = people(state);
  const plan = (id) => state.plan?.find((p) => p.id === id);
  const open = editing || adding;
  async function toggle(d) {
    try {
      await api('toggle_doc', { groupId: state.group.id, id: d.id, done: !d.done });
      reload();
    } catch (e) {
      toast(e.message, 'err');
    }
  }
  return (
    <>
      {!docs.length ? (
        <div className="empty">
          <span className="empty-emoji" aria-hidden>
            🎫
          </span>
          <p>
            <strong>No tickets or bookings yet.</strong>
            <br />
            Add flight tickets, hotel and cab bookings as photos or PDFs. The ones you need today show up first, and they open
            even without internet.
          </p>
        </div>
      ) : (
        sections.map((s) => (
          <section key={s.id} className={`docs-section ${s.id}`}>
            <h3 className="month-head">
              {s.title}
              {s.id === 'today' && <span className="pill">{formatDate(today, { weekday: 'short', day: 'numeric', month: 'short' })}</span>}
            </h3>
            <ul className="list">
              {s.docs.map((d) => {
                const p = d.planId ? plan(d.planId) : null;
                return (
                  <li key={d.id} className={`doc-row ${s.id === 'done' ? 'done' : ''}`}>
                    {/* Past ones are done already, so only ones somebody ticked keep their box there. */}
                    {isOn('doc_done') && (s.id !== 'done' || d.done) && (
                      <label className="doc-tick">
                        <input type="checkbox" checked={!!d.done} onChange={() => toggle(d)} aria-label={`Done with ${d.title}`} />
                      </label>
                    )}
                    {s.id === 'done' && !d.done && s.docs.some((x) => x.done) && <span className="doc-tick" aria-hidden />}
                    <button className="doc-main" onClick={() => openDoc(state.group.id, d)}>
                      <span className="doc-icon" aria-hidden>
                        {docEmoji(d.kind)}
                      </span>
                      <span className="row-main">
                        <span className="row-title">{d.title}</span>
                        <span className="row-sub">
                          {whenText(state.group, d, today)}
                          {p && ` · ${p.title}`}
                        </span>
                        <span className="row-sub doc-meta">
                          {d.mime === 'application/pdf' ? 'PDF' : 'Photo'} · {formatSize(d.size)}
                          {d.private ? ' · 🔒 Only me' : d.by !== state.meId ? ` · from ${name(d.by)}` : ''}
                          {d.done && d.doneBy ? ` · ticked by ${d.doneBy === state.meId ? 'you' : name(d.doneBy)}` : ''}
                          {saved.has(d.id) && <span className="saved"> · ✓ On this phone</span>}
                        </span>
                      </span>
                    </button>
                    {canChange(state, d) && (
                      <button className="icon-btn small-icon" aria-label={`Edit ${d.title}`} onClick={() => setEditing(d)}>
                        ✏️
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
      {docs.length > 0 && <p className="muted small docs-foot">Tap one to open it. {isOn('doc_done') ? 'Tick it when you’re done with it: ticked and past ones move to the end, but still open.' : 'Past ones are struck out but still open.'}</p>}
      {open && <DocSheet state={state} doc={editing} reload={reload} onClose={() => (setEditing(null), onAddDone())} />}
    </>
  );
}

// ---------- add / edit ----------

function DocSheet({ state, doc, reload, onClose }) {
  const toast = useToast();
  const { group } = state;
  const today = todayISO();
  const fileInput = useRef(null);
  const [picked, setPicked] = useState(null); // { blob, mime, name, preview }
  const [preparing, setPreparing] = useState(false);
  const [title, setTitle] = useState(doc?.title ?? '');
  const [kind, setKind] = useState(doc?.kind ?? 'other');
  const [when, setWhen] = useState(!doc?.from ? 'trip' : doc.from === doc.to ? 'day' : 'range');
  const defaultDay = group.tripStart && today < group.tripStart ? group.tripStart : today;
  const [from, setFrom] = useState(doc?.from ?? defaultDay);
  const [to, setTo] = useState(doc?.to ?? doc?.from ?? defaultDay);
  const [time, setTime] = useState(doc?.time ?? '');
  const [planId, setPlanId] = useState(doc?.planId ?? '');
  const [priv, setPriv] = useState(doc?.private ?? false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const plans = hasTool(state, 'plan') ? state.plan ?? [] : [];
  const full = !doc && (state.docs?.length ?? 0) >= DOCS_MAX;

  useEffect(() => () => picked?.preview && URL.revokeObjectURL(picked.preview), [picked]);

  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setPreparing(true);
    try {
      const p = await prepareFile(file);
      setPicked({ ...p, preview: p.mime.startsWith('image/') ? URL.createObjectURL(p.blob) : null });
      if (!title) setTitle(nameFromFile(file.name));
      if (kind === 'other') {
        const n = file.name.toLowerCase();
        const guess = /board|flight|airline|e-?ticket|indigo|vistara|air ?india|akasa/.test(n) ? 'flight'
          : /hotel|booking|stay|villa|resort|airbnb|check.?in/.test(n) ? 'stay'
          : /cab|taxi|uber|ola|rapido/.test(n) ? 'cab'
          : /train|irctc|bus|redbus/.test(n) ? 'train'
          : null;
        if (guess) setKind(guess);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setPreparing(false);
    }
  }

  function pickPlan(v) {
    setPlanId(v);
    const p = plans.find((x) => x.id === Number(v));
    if (!p) return;
    if (when !== 'range') {
      setWhen('day');
      setFrom(p.day);
      setTo(p.day);
      if (!time) setTime(p.time);
    }
    if (!title) setTitle(p.title);
  }

  async function save(e) {
    e.preventDefault();
    if (!doc && !picked) return setError('Please choose a photo or PDF first.');
    if (when === 'range' && to < from) return setError('The end date is before the start date.');
    setBusy(true);
    setError('');
    try {
      const body = {
        groupId: group.id,
        id: doc?.id,
        version: doc?.version,
        title,
        kind,
        from: when === 'trip' ? null : from,
        to: when === 'trip' ? null : when === 'day' ? from : to,
        time: when === 'trip' ? '' : time,
        planId: planId === '' ? null : Number(planId),
        private: priv,
      };
      if (!doc) body.file = { data: await toBase64(picked.blob) };
      await api('save_doc', body);
      toast(doc ? 'Saved' : 'Added');
      reload();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Delete “${doc.title}”? The file is deleted for everyone.`)) return;
    setBusy(true);
    try {
      await api('delete_doc', { groupId: group.id, id: doc.id });
      toast('Deleted');
      reload();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  const start = group.tripStart || today;
  const span = group.tripStart && group.tripEnd ? Math.min(14, (Date.parse(group.tripEnd) - Date.parse(group.tripStart)) / 86400000 + 1) : 5;
  const dayChips = Array.from({ length: span }, (_, i) => addDays(start, i));
  const mine = !doc || doc.by === state.meId;

  return (
    <Sheet title={doc ? 'Edit document' : 'Add a ticket or booking'} onClose={onClose}>
      {full ? (
        <p className="note warn">This group has {DOCS_MAX} documents already. Delete some old ones first.</p>
      ) : (
        <form className="stack" onSubmit={save}>
          {!doc && (
            <div className="doc-pick">
              <input ref={fileInput} type="file" accept="image/*,application/pdf,.pdf" hidden onChange={pick} />
              {picked ? (
                <div className="doc-picked">
                  {picked.preview ? <img src={picked.preview} alt="" /> : <span className="doc-icon big">📄</span>}
                  <span className="row-main">
                    <span className="row-title">{picked.name}</span>
                    <span className="row-sub">
                      {picked.mime === 'application/pdf' ? 'PDF' : 'Photo'} · {formatSize(picked.blob.size)}
                    </span>
                  </span>
                  <button type="button" className="btn small ghost" onClick={() => fileInput.current.click()}>
                    Change
                  </button>
                </div>
              ) : (
                <button type="button" className="doc-drop" disabled={preparing} onClick={() => fileInput.current.click()}>
                  <span aria-hidden>📷</span>
                  <strong>{preparing ? 'Getting it ready…' : 'Choose a photo or PDF'}</strong>
                  <span className="muted small">Ticket, booking, screenshot… Photos are made smaller automatically. PDFs up to 10 MB.</span>
                </button>
              )}
            </div>
          )}
          <label className="field">
            <span>Name</span>
            <input required maxLength={80} placeholder="e.g. IndiGo 6E-512 BLR → GOI" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <div className="chip-row" role="radiogroup" aria-label="Type">
            {DOC_KINDS.map((k) => (
              <button type="button" key={k.id} role="radio" aria-checked={kind === k.id} className={`chip ${kind === k.id ? 'on' : ''}`} onClick={() => setKind(k.id)}>
                {k.emoji} {k.label}
              </button>
            ))}
          </div>
          <div className="field">
            <span>When is it needed?</span>
            <Segmented
              label="When is it needed"
              value={when}
              onChange={setWhen}
              options={[
                { value: 'trip', label: 'Whole trip' },
                { value: 'day', label: 'One day' },
                { value: 'range', label: 'Several days' },
              ]}
            />
          </div>
          {when === 'day' && (
            <>
              <div className="chip-row" aria-label="Pick a day">
                {dayChips.map((d) => (
                  <button type="button" key={d} className={`chip ${d === from ? 'on' : ''}`} onClick={() => setFrom(d)}>
                    {tripDay(group, d) || formatDate(d, { weekday: 'short' })} · {formatDate(d)}
                  </button>
                ))}
              </div>
              <div className="two-col">
                <label className="field">
                  <span>Day</span>
                  <input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="field">
                  <span>Time (optional)</span>
                  <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                </label>
              </div>
            </>
          )}
          {when === 'range' && (
            <div className="two-col">
              <label className="field">
                <span>From</span>
                <input type="date" required value={from} onChange={(e) => (setFrom(e.target.value), to < e.target.value && setTo(e.target.value))} />
              </label>
              <label className="field">
                <span>To</span>
                <input type="date" required min={from} value={to} onChange={(e) => setTo(e.target.value)} />
              </label>
            </div>
          )}
          {plans.length > 0 && (
            <label className="field">
              <span>Goes with a plan item (optional)</span>
              <select value={planId} onChange={(e) => pickPlan(e.target.value)}>
                <option value="">None</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {formatDate(p.day)} {p.time && `· ${p.time} `}· {p.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {mine && (
            <label className="tool-row">
              <span className="doc-icon" aria-hidden>
                🔒
              </span>
              <span className="row-main">
                <span className="row-title">Only me</span>
                <span className="row-sub">For your own boarding pass or ID. Others in the group won't see it.</span>
              </span>
              <input type="checkbox" className="switch" checked={priv} onChange={(e) => setPriv(e.target.checked)} />
            </label>
          )}
          <ErrorText error={error} />
          <div className="form-actions">
            <button className="btn primary" disabled={busy || preparing}>
              {busy ? (doc ? 'Saving…' : 'Uploading…') : doc ? 'Save' : 'Add'}
            </button>
            {doc && (
              <button type="button" className="btn danger" disabled={busy} onClick={remove}>
                Delete
              </button>
            )}
          </div>
        </form>
      )}
    </Sheet>
  );
}

// ---------- shortcuts elsewhere ----------

/** "🎫 Today: ✈️ IndiGo · 🏨 Villa" at the top of the expenses list, on days that have documents. */
export function TodayDocsStrip({ state }) {
  if (!hasTool(state, 'docs') || state.group.closedAt) return null;
  const today = todayISO();
  const docs = docsForDay(state.docs ?? [], today).sort((a, b) => ((a.time || '99') < (b.time || '99') ? -1 : 1));
  if (!docs.length) return null;
  return (
    <div className="quick-picks today-docs">
      <span className="muted small">🎫 Needed today</span>
      <div className="chip-row">
        {docs.map((d) => (
          <button key={d.id} className="chip" onClick={() => openDoc(state.group.id, d)}>
            {docEmoji(d.kind)} {d.title}
            {d.time && d.from === today ? ` · ${d.time}` : ''}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Chips under a plan item for the documents that go with it. */
export function PlanDocChips({ state, planId }) {
  if (!hasTool(state, 'docs')) return null;
  return (state.docs ?? [])
    .filter((d) => d.planId === planId)
    .map((d) => (
      <button key={d.id} className="chip" onClick={() => openDoc(state.group.id, d)}>
        🎫 {d.title}
      </button>
    ));
}

// ---------- viewer ----------

/** Listens for openDoc() and shows the document full screen. Mounted once on the group screen. */
export function DocViewerHost() {
  const [open, setOpen] = useState(null);
  useEffect(() => {
    const on = (e) => setOpen(e.detail);
    window.addEventListener('spliteasy:open-doc', on);
    return () => window.removeEventListener('spliteasy:open-doc', on);
  }, []);
  return open ? <DocViewer key={`${open.groupId}:${open.doc.id}`} {...open} onClose={() => setOpen(null)} /> : null;
}

function DocViewer({ groupId, doc, onClose }) {
  const [file, setFile] = useState(null); // { mime, blob, url }
  const [error, setError] = useState('');
  const [pdfFailed, setPdfFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const pages = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    let live = true;
    let url;
    getDocFile(groupId, doc)
      .then((f) => {
        if (!live) return;
        url = URL.createObjectURL(f.blob);
        setFile({ ...f, url });
      })
      .catch((e) => live && setError(e.status === 0 ? "You're offline and this one isn't saved on this phone yet." : e.message));
    const onKey = (e) => e.key === 'Escape' && closeRef.current();
    document.addEventListener('keydown', onKey);
    document.body.classList.add('no-scroll');
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('no-scroll');
    };
  }, [groupId, doc]);

  const isPdf = file?.mime === 'application/pdf';
  useEffect(() => {
    if (!isPdf || !pages.current) return;
    let cancelled = false;
    const box = pages.current;
    box.replaceChildren();
    import('../lib/pdfRender.js')
      .then(({ renderPdf }) => renderPdf(file.blob, box, Math.min(box.clientWidth || 360, 900), () => cancelled))
      .catch(() => !cancelled && setPdfFailed(true));
    return () => {
      cancelled = true;
    };
  }, [isPdf, file]);

  const fileName = `${doc.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'document'}.${isPdf ? 'pdf' : 'jpg'}`;
  const canShare = file && navigator.canShare?.({ files: [new File([file.blob], fileName, { type: file.mime })] });
  async function share() {
    try {
      await navigator.share({ files: [new File([file.blob], fileName, { type: file.mime })], title: doc.title });
    } catch {
      // closed the share sheet
    }
  }

  return (
    <div className="doc-viewer" role="dialog" aria-modal="true" aria-label={doc.title}>
      <header className="doc-viewer-bar">
        <button className="icon-btn" aria-label="Close" onClick={onClose}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
        </button>
        <h2>
          {docEmoji(doc.kind)} {doc.title}
        </h2>
        {file && (
          <div className="doc-viewer-actions">
            <button className="icon-btn" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z - 0.5))}>
              −
            </button>
            <button className="icon-btn" aria-label="Zoom in" disabled={zoom >= 3} onClick={() => setZoom((z) => Math.min(3, z + 0.5))}>
              +
            </button>
            {canShare ? (
              <button className="icon-btn" aria-label="Share" onClick={share}>
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
                  <path d="M12 3v12M7 8l5-5 5 5M5 14v5h14v-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            ) : (
              <a className="icon-btn" aria-label="Save to this device" href={file.url} download={fileName}>
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
                  <path d="M12 3v12M7 10l5 5 5-5M5 19h14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </a>
            )}
          </div>
        )}
      </header>
      <div className="doc-viewer-body" onDoubleClick={() => setZoom((z) => (z > 1 ? 1 : 2))}>
        {error ? (
          <div className="doc-viewer-msg">
            <ErrorText error={error} />
          </div>
        ) : !file ? (
          <Spinner label="Opening…" />
        ) : isPdf ? (
          pdfFailed ? (
            <div className="doc-viewer-msg" key="failed">
              <p>This PDF can't be shown inside the app on this phone.</p>
              <a className="btn primary" href={file.url} target="_blank" rel="noreferrer">
                Open it
              </a>
              <a className="btn" href={file.url} download={fileName}>
                Save to this device
              </a>
            </div>
          ) : (
            <div className="doc-pages" key="pages" ref={pages} style={{ width: `min(${zoom * 100}%, ${zoom * 820}px)` }} />
          )
        ) : (
          <img className="doc-image" src={file.url} alt={doc.title} style={{ width: `min(${zoom * 100}%, ${zoom * 820}px)` }} />
        )}
      </div>
    </div>
  );
}
