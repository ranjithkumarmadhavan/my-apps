import { useState } from 'react';
import { api } from '../lib/api';
import { CONTACT_KINDS, contactKind, telHref, validPhone, whatsappHref } from '../lib/phone';
import { ADMIN_MEMBER, people } from '../lib/useGroup';
import { ErrorText, Sheet, useToast } from '../components/ui.jsx';

// Phone numbers the group needs on a trip (driver, hotel, guide…), one tap to call.

const canPickFromPhone = typeof navigator !== 'undefined' && 'contacts' in navigator && 'select' in (navigator.contacts ?? {});

export default function ContactsView({ state, reload, adding, onAddDone }) {
  const toast = useToast();
  const { name } = people(state);
  const [editing, setEditing] = useState(null);
  const contacts = state.contacts ?? [];
  const canChange = (c) => c.by === state.meId || state.group.isOwner || state.meId === ADMIN_MEMBER;

  async function copy(phone) {
    try {
      await navigator.clipboard.writeText(phone);
      toast('Number copied');
    } catch {
      window.prompt('Copy this number', phone);
    }
  }

  return (
    <>
      {!contacts.length && (
        <div className="empty">
          <span className="empty-emoji" aria-hidden>
            📇
          </span>
          <p>
            <strong>No contacts yet.</strong>
            <br />
            Save your driver, hotel or guide here, so anyone in the group can call them with one tap.
          </p>
        </div>
      )}
      <ul className="contacts">
        {contacts.map((c) => {
          const kind = contactKind(c.kind);
          const wa = whatsappHref(c.phone, state.group.currency);
          return (
            <li key={c.id} className={`contact-card kind-${c.kind}`}>
              <div className="contact-top">
                <span className="contact-icon" aria-hidden>
                  {kind.emoji}
                </span>
                <span className="row-main">
                  <span className="row-title">{c.name}</span>
                  <span className="row-sub">{kind.label}</span>
                  <span className="phone">{c.phone}</span>
                </span>
                <a className="btn small primary call-btn" href={telHref(c.phone)} aria-label={`Call ${c.name}`}>
                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                    <path
                      fill="currentColor"
                      d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25c1.1.37 2.3.57 3.6.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"
                    />
                  </svg>
                  Call
                </a>
              </div>
              {c.info && <p className="contact-info">{c.info}</p>}
              {c.phone2 && (
                <p className="contact-info">
                  Also: <a href={telHref(c.phone2)}>{c.phone2}</a>
                </p>
              )}
              <div className="note-foot">
                <span className="muted small">Added by {c.by === state.meId && state.meId !== ADMIN_MEMBER ? 'you' : name(c.by)}</span>
                <span className="note-actions">
                  {wa && (
                    <a className="link-btn" href={wa} target="_blank" rel="noopener noreferrer">
                      WhatsApp
                    </a>
                  )}
                  <button type="button" className="link-btn" onClick={() => copy(c.phone)}>
                    Copy
                  </button>
                  {canChange(c) && (
                    <button type="button" className="link-btn" onClick={() => setEditing(c)}>
                      Edit
                    </button>
                  )}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {adding && <ContactSheet groupId={state.group.id} onClose={onAddDone} onDone={reload} />}
      {editing && <ContactSheet groupId={state.group.id} contact={editing} onClose={() => setEditing(null)} onDone={reload} />}
    </>
  );
}

function ContactSheet({ groupId, contact, onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({
    name: contact?.name ?? '',
    kind: contact?.kind ?? 'driver',
    phone: contact?.phone ?? '',
    phone2: contact?.phone2 ?? '',
    info: contact?.info ?? '',
  });
  const [second, setSecond] = useState(!!contact?.phone2);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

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
      if (e.status === 409) onDone();
    }
  }

  async function pick() {
    try {
      const [c] = await navigator.contacts.select(['name', 'tel'], { multiple: false });
      if (!c) return;
      setF((x) => ({ ...x, name: x.name || (c.name?.[0] ?? ''), phone: c.tel?.[0] ?? x.phone, phone2: c.tel?.[1] ?? x.phone2 }));
      if (c.tel?.[1]) setSecond(true);
    } catch {
      // picker closed
    }
  }

  function submit(e) {
    e.preventDefault();
    if (!validPhone(f.phone) || (f.phone2.trim() && !validPhone(f.phone2))) {
      setError('Please check the phone number. Use digits, with + and the country code if it’s not a local number.');
      return;
    }
    const body = { ...f, phone2: second ? f.phone2 : '' };
    run('save_contact', contact ? { id: contact.id, version: contact.version, ...body } : body, contact ? 'Contact saved' : 'Contact added');
  }

  return (
    <Sheet title={contact ? 'Edit contact' : 'Add a contact'} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {canPickFromPhone && !contact && (
          <button type="button" className="btn" onClick={pick}>
            📱 Choose from my phone
          </button>
        )}
        <div className="field">
          <span>Type</span>
          <div className="tag-row" role="radiogroup" aria-label="Type">
            {CONTACT_KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                role="radio"
                aria-checked={f.kind === k.id}
                className={`chip ${f.kind === k.id ? 'on' : ''}`}
                onClick={() => setF({ ...f, kind: k.id })}
              >
                {k.emoji} {k.label}
              </button>
            ))}
          </div>
        </div>
        <label className="field">
          <span>Name</span>
          <input required maxLength={60} placeholder="e.g. Ravi (cab driver)" value={f.name} onChange={set('name')} />
        </label>
        <label className="field">
          <span>Phone number</span>
          <input required type="tel" inputMode="tel" autoComplete="off" placeholder="+91 98765 43210" value={f.phone} onChange={set('phone')} />
        </label>
        {second ? (
          <label className="field">
            <span>Another number (optional)</span>
            <input type="tel" inputMode="tel" autoComplete="off" value={f.phone2} onChange={set('phone2')} />
          </label>
        ) : (
          <button type="button" className="link-btn align-start" onClick={() => setSecond(true)}>
            + Add another number
          </button>
        )}
        <label className="field">
          <span>Note (optional)</span>
          <input maxLength={200} placeholder="e.g. Airport pickup at 6 am" value={f.info} onChange={set('info')} />
        </label>
        <ErrorText error={error} />
        <button className="btn primary" disabled={busy}>
          {contact ? 'Save' : 'Add contact'}
        </button>
        {contact && (
          <button
            type="button"
            className="btn danger"
            disabled={busy}
            onClick={() => window.confirm(`Delete ${contact.name}?`) && run('delete_contact', { id: contact.id, version: contact.version }, 'Contact deleted')}
          >
            Delete contact
          </button>
        )}
      </form>
    </Sheet>
  );
}
