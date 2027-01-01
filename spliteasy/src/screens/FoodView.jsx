// "Must-try food": dishes the group doesn't want to miss, where to eat them, and one shared "Tried it" tick.
import { useState } from 'react';
import { api } from '../lib/api';
import { people } from '../lib/useGroup';
import { mapsLink } from '../lib/trip';
import { ErrorText, Sheet, useToast } from '../components/ui.jsx';

const URL_IN_TEXT = /https?:\/\/[^\s<>"]+/i;

export default function FoodView({ state, reload, adding, onAddDone }) {
  const toast = useToast();
  const { name } = people(state);
  const [editing, setEditing] = useState(null);
  const food = state.food ?? [];
  const you = (m) => (name(m) === 'You' ? 'you' : name(m));

  async function toggle(f) {
    try {
      await api('toggle_food', { groupId: state.group.id, id: f.id, done: !f.done });
      reload();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  const section = (title, list) =>
    list.length > 0 && (
      <section>
        <h3 className="sub-head">{title}</h3>
        <ul className="list check-list">
          {list.map((f) => (
            <li key={f.id} className={f.done ? 'done' : ''}>
              <label className="check-item">
                <input type="checkbox" checked={f.done} onChange={() => toggle(f)} aria-label={`Tried ${f.dish}`} />
                <span className="row-main">
                  <span className="row-title">{f.dish}</span>
                  {(f.place || f.done) && (
                    <span className="row-sub">
                      {f.place}
                      {f.place && f.done && ' · '}
                      {f.done && (f.doneBy ? `ticked by ${you(f.doneBy)}` : 'tried')}
                    </span>
                  )}
                </span>
              </label>
              {(f.link || f.place) && (
                <a className="chip food-map" href={f.link || mapsLink(f.place)} target="_blank" rel="noreferrer" aria-label={`Map for ${f.place || f.dish}`}>
                  📍 Map
                </a>
              )}
              <button className="icon-btn small-icon" aria-label={`Edit ${f.dish}`} onClick={() => setEditing(f)}>
                ✎
              </button>
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <>
      {!food.length && (
        <div className="empty">
          <span className="empty-emoji" aria-hidden>
            🍜
          </span>
          <p>
            <strong>No dishes yet.</strong>
            <br />
            Add what you don't want to miss and where to eat it. Anyone in the group can add dishes and tick them off.
          </p>
        </div>
      )}
      {section('🍽️ To try', food.filter((f) => !f.done))}
      {section('😋 Tried', food.filter((f) => f.done))}
      {(editing || adding) && <FoodSheet state={state} item={editing} reload={reload} onClose={() => (setEditing(null), onAddDone())} />}
    </>
  );
}

function FoodSheet({ state, item, reload, onClose }) {
  const toast = useToast();
  const [dish, setDish] = useState(item?.dish ?? '');
  const [place, setPlace] = useState(item?.place ?? '');
  const [link, setLink] = useState(item?.link ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Google Maps shares "Britto's ⏎ https://maps.app.goo.gl/…": keep the link, and use the name if there's none yet.
  function paste(e) {
    const text = e.clipboardData.getData('text');
    const url = text.match(URL_IN_TEXT)?.[0];
    if (!url || url === text.trim()) return;
    e.preventDefault();
    setLink(url);
    const first = text.slice(0, text.indexOf(url)).split('\n')[0].trim();
    if (!place.trim() && first) setPlace(first.slice(0, 100));
  }

  async function go(fn, msg) {
    setBusy(true);
    try {
      await fn();
      toast(msg);
      reload();
      onClose();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  const save = (e) => {
    e.preventDefault();
    const typed = link.trim();
    const url = /^(www\.|maps\.|goo\.gl\/)/i.test(typed) ? `https://${typed}` : typed;
    go(() => api('save_food', { groupId: state.group.id, id: item?.id, version: item?.version, dish, place, link: url }), item ? 'Saved' : 'Added');
  };
  const remove = () =>
    window.confirm(`Delete “${item.dish}” for everyone?`) && go(() => api('delete_food', { groupId: state.group.id, id: item.id }), 'Deleted');

  return (
    <Sheet title={item ? 'Edit dish' : 'Add a must-try dish'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field">
          <span>Dish</span>
          <input required maxLength={80} placeholder="e.g. Jigarthanda" value={dish} onChange={(e) => setDish(e.target.value)} autoFocus={!item} />
        </label>
        <label className="field">
          <span>Restaurant (optional)</span>
          <input maxLength={100} placeholder="e.g. Famous Jigarthanda, Madurai" value={place} onChange={(e) => setPlace(e.target.value)} />
        </label>
        <label className="field">
          <span>Google Maps link (optional)</span>
          <input inputMode="url" maxLength={1000} placeholder="Maps → Share → Copy" value={link} onPaste={paste} onChange={(e) => setLink(e.target.value)} />
          <small className="muted">Without a link, 📍 Map searches for the restaurant's name.</small>
        </label>
        <ErrorText error={error} />
        <div className="form-actions">
          <button className="btn primary" disabled={busy}>
            {item ? 'Save' : 'Add'}
          </button>
          {item && (
            <button type="button" className="btn danger" disabled={busy} onClick={remove}>
              Delete
            </button>
          )}
        </div>
      </form>
    </Sheet>
  );
}
