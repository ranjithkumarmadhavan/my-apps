import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { linkify } from '../lib/links';
import { splitTags, taggedIds, typingTag } from '../lib/mentions';
import { splitPhones } from '../lib/phone';
import { linkProps, navigate } from '../lib/router';
import { ADMIN_MEMBER, people } from '../lib/useGroup';
import { ErrorText, Segmented, Sheet, useToast } from '../components/ui.jsx';
import ContactsView from './ContactsView.jsx';

const NOTE_MAX = 2000;

function NoteText({ text, tagged }) {
  return linkify(text).map((part, i) =>
    typeof part === 'string' ? (
      splitPhones(part).map((ph, k) =>
        typeof ph !== 'string' ? (
          <a key={`${i}-p${k}`} href={ph.href}>
            {ph.phone}
          </a>
        ) : (
          splitTags(ph, tagged).map((p, j) =>
            typeof p === 'string' ? (
              p
            ) : (
              <span key={`${i}-${k}-${j}`} className={`tag-name ${tagged.some((m) => m.isMe && p.ids.includes(m.id)) ? 'me' : ''}`}>
                {p.tag}
              </span>
            ),
          )
        ),
      )
    ) : (
      <a key={i} href={part.href} target="_blank" rel="noopener noreferrer">
        {part.text}
      </a>
    ),
  );
}

/** One-line reminder of the pinned notes, shown above the expenses. */
export function PinnedStrip({ state }) {
  const pinned = (state.notes ?? []).filter((n) => n.pinned);
  if (!pinned.length) return null;
  return (
    <a className="pinned-strip" {...linkProps(`/g/${state.group.id}?tab=notes`)}>
      <span aria-hidden>📌</span>
      <span className="pinned-text">{pinned[0].body.split('\n')[0]}</span>
      {pinned.length > 1 && <span className="muted small">+{pinned.length - 1} more</span>}
      <span className="chev" aria-hidden>
        ›
      </span>
    </a>
  );
}

/** Notes tab: notes, or the group's phone contacts. */
export default function NotesTab({ state, view, ...rest }) {
  const contacts = view === 'contacts';
  const go = (v) => navigate(`/g/${state.group.id}?tab=notes${v === 'contacts' ? '&view=contacts' : ''}`, { replace: true });
  return (
    <>
      <div className="sub-switch">
        <Segmented
          label="Notes or contacts"
          value={contacts ? 'contacts' : 'notes'}
          onChange={go}
          options={[
            { value: 'notes', label: `📝 Notes${state.notes?.length ? ` · ${state.notes.length}` : ''}` },
            { value: 'contacts', label: `📇 Contacts${state.contacts?.length ? ` · ${state.contacts.length}` : ''}` },
          ]}
        />
      </div>
      {contacts ? <ContactsView state={state} {...rest} /> : <NotesList state={state} {...rest} />}
    </>
  );
}

function NotesList({ state, noteId, reload, adding, onAddDone }) {
  const toast = useToast();
  const { name, active } = people(state);
  const [editing, setEditing] = useState(null);
  const notes = state.notes ?? [];
  const canChange = (n) => n.by === state.meId || state.group.isOwner || state.meId === ADMIN_MEMBER;
  const when = (at) => new Date(at * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

  // Arriving from a "mentioned you" pop-up: bring that note into view.
  const found = notes.some((n) => n.id === noteId);
  useEffect(() => {
    if (found) document.getElementById(`note-${noteId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [found, noteId]);

  async function pin(n) {
    try {
      await api('pin_note', { groupId: state.group.id, id: n.id, pinned: !n.pinned });
      reload();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  return (
    <>
      {!notes.length && (
        <div className="empty">
          <span className="empty-emoji" aria-hidden>
            📝
          </span>
          <p>
            <strong>No notes yet.</strong>
            <br />
            Keep addresses, booking links and plans here, where the whole group can find them.
          </p>
        </div>
      )}
      <ul className="notes">
        {notes.map((n) => (
          <li key={n.id} id={`note-${n.id}`} className={`note-card ${n.pinned ? 'pinned' : ''} ${n.id === noteId ? 'target' : ''}`}>
            <p className="note-body">
              <NoteText text={n.body} tagged={state.members.filter((m) => n.mentions?.includes(m.id))} />
            </p>
            <div className="note-foot">
              <span className="muted small">
                {n.pinned && '📌 '}Added by {n.by === state.meId && state.meId !== ADMIN_MEMBER ? 'you' : name(n.by)} · {when(n.createdAt)}
                {n.version > 1 && ' · edited'}
              </span>
              <span className="note-actions">
                <button type="button" className="link-btn" onClick={() => pin(n)}>
                  {n.pinned ? 'Unpin' : 'Pin'}
                </button>
                {canChange(n) && (
                  <button type="button" className="link-btn" onClick={() => setEditing(n)}>
                    Edit
                  </button>
                )}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {adding && <NoteSheet members={active} groupId={state.group.id} onClose={onAddDone} onDone={reload} />}
      {editing && <NoteSheet members={active} groupId={state.group.id} note={editing} onClose={() => setEditing(null)} onDone={reload} />}
    </>
  );
}

function NoteSheet({ members, groupId, note, onClose, onDone }) {
  const toast = useToast();
  const [body, setBody] = useState(note?.body ?? '');
  const [pinned, setPinned] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const box = useRef(null);
  const [caret, setCaret] = useState(0);

  const tagged = taggedIds(body, members);
  const typing = typingTag(body, caret);
  const others = members.filter((m) => !m.isMe);
  // "@all" first when there's more than one other person: it tags everyone in the group.
  const allChip = others.length > 1 ? [{ id: 'all', name: 'all', label: '@all · Everyone' }] : [];
  const choices = [...allChip, ...others];
  const matches = typing ? choices.filter((m) => m.name.toLowerCase().startsWith(typing.query)) : [];
  const offered = matches.length ? matches : choices; // while typing "@pr", just the names that fit
  const taggedAll = others.length > 1 && others.every((m) => tagged.includes(m.id));
  const silent = others.filter((m) => !m.linked && tagged.includes(m.id));

  function tag(m) {
    const from = matches.length ? typing.start : caret;
    const before = body.slice(0, from);
    const text = `${before && !/\s$/.test(before) ? ' ' : ''}@${m.name} `;
    const at = from + text.length;
    setBody((before + text + body.slice(caret).replace(/^ /, '')).slice(0, NOTE_MAX));
    setCaret(at);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(at, at);
    });
  }

  async function run(action, params, msg) {
    setBusy(true);
    setError('');
    try {
      await api(action, { groupId, ...params });
      toast(msg);
      onDone();
      onClose();
    } catch (e) {
      setError(e.message);
      setBusy(false);
      if (e.status === 409) onDone(); // show the other person's version behind this sheet
    }
  }

  // A stray tap outside shouldn't throw away what was typed.
  const close = () => {
    if (body.trim() === (note?.body ?? '') || window.confirm('Discard what you typed?')) onClose();
  };

  return (
    <Sheet title={note ? 'Edit note' : 'Add a note'} onClose={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          run('save_note', note ? { id: note.id, version: note.version, body, mentions: tagged } : { body, pinned, mentions: tagged }, note ? 'Note saved' : 'Note added');
        }}
      >
        <label className="field">
          <span>Note</span>
          <textarea
            ref={box}
            required
            rows={6}
            maxLength={NOTE_MAX}
            placeholder="Villa address, booking link, packing list…"
            value={body}
            onChange={(e) => (setBody(e.target.value), setCaret(e.target.selectionStart))}
            onSelect={(e) => setCaret(e.target.selectionStart)}
          />
          <small className="muted">Web links (https://… or www.…) can be tapped to open.</small>
        </label>
        {others.length > 0 && (
          <div className="field">
            <span>Tag people</span>
            <div className="tag-row">
              {offered.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`chip ${(m.id === 'all' ? taggedAll : tagged.includes(m.id)) ? 'on' : ''}`}
                  onMouseDown={(e) => e.preventDefault() /* keep the keyboard open */}
                  onClick={() => tag(m)}
                >
                  {m.label ?? `@${m.name}`}
                </button>
              ))}
            </div>
            <small className="muted">
              {silent.length
                ? `${silent.map((m) => m.name).join(', ')} ${silent.length > 1 ? "don't" : "doesn't"} have an account yet, so they won't be notified until they join.`
                : "Type @ or tap a name (@all tags everyone). They get a notification if they've turned them on, and see it when they open the app."}
            </small>
          </div>
        )}
        {!note && (
          <label className="check-row">
            <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
            Pin to the top
          </label>
        )}
        <ErrorText error={error} />
        <button className="btn primary" disabled={busy || !body.trim()}>
          {note ? 'Save' : 'Add note'}
        </button>
        {note && (
          <button
            type="button"
            className="btn danger"
            disabled={busy}
            onClick={() => window.confirm('Delete this note?') && run('delete_note', { id: note.id, version: note.version }, 'Note deleted')}
          >
            Delete note
          </button>
        )}
      </form>
    </Sheet>
  );
}
