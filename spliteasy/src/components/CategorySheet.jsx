// A group's own categories: add, rename or delete them. Opened from the expense form (which then picks
// the new one) and from the group settings.
import { useState } from 'react';
import { api } from '../lib/api';
import { ErrorText, Sheet, useToast } from './ui.jsx';

const EMOJIS = ['🏷️', '🍺', '☕', '🛒', '⛽', '🚆', '🅿️', '🎁', '💊', '🧴', '👶', '🐶', '📱', '🎟️', '🏄', '💇', '📚', '🔧', '🙏', '💸'];

export default function CategorySheet({ state, reload, onClose, onPick }) {
  const toast = useToast();
  const own = state.categories ?? [];
  const [editing, setEditing] = useState(null); // the one being changed; null = adding
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState(EMOJIS[0]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const groupId = state.group.id;

  function edit(c) {
    setEditing(c);
    setName(c?.name ?? '');
    setEmoji(c?.emoji ?? EMOJIS[0]);
    setError('');
  }

  async function run(fn) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }

  const save = (e) => {
    e.preventDefault();
    run(async () => {
      const { categoryId } = await api('save_category', { groupId, id: editing?.id, name, emoji });
      await reload();
      toast(editing ? 'Category updated' : 'Category added');
      if (!editing && onPick) onPick(categoryId);
      else edit(null);
    });
  };

  const remove = (c) => {
    const used = state.expenses.filter((e) => e.category === c.id).length;
    const what = used ? ` ${used} ${used === 1 ? 'expense keeps its amount but has' : 'expenses keep their amounts but have'} no category.` : '';
    if (!window.confirm(`Delete the category “${c.name}” for everyone?${what}`)) return;
    run(async () => {
      await api('delete_category', { groupId, id: c.id });
      await reload();
      toast('Category deleted');
      edit(null);
    });
  };

  return (
    <Sheet title="Categories" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field">
          <span>{editing ? 'Rename category' : 'New category'}</span>
          <input required maxLength={24} placeholder="e.g. Temple visits" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="emoji-grid" role="group" aria-label="Icon">
          {[...new Set([...(editing ? [editing.emoji] : []), ...EMOJIS])].map((e) => (
            <button type="button" key={e} className={`emoji-btn ${emoji === e ? 'on' : ''}`} aria-pressed={emoji === e} onClick={() => setEmoji(e)}>
              {e}
            </button>
          ))}
        </div>
        <ErrorText error={error} />
        <div className="form-actions">
          <button className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : editing ? 'Save' : 'Add category'}
          </button>
          {editing && (
            <button type="button" className="btn" disabled={busy} onClick={() => edit(null)}>
              Cancel
            </button>
          )}
        </div>
        <small className="muted">Everyone in the group can use, rename and delete these.</small>
      </form>
      {own.length > 0 && (
        <ul className="own-cats">
          {own.map((c) => (
            <li key={c.id}>
              <span className="row-title">
                <span aria-hidden>{c.emoji}</span> {c.name}
              </span>
              <button type="button" className="link-btn" disabled={busy} onClick={() => edit(c)} aria-label={`Rename ${c.name}`}>
                Rename
              </button>
              <button type="button" className="link-btn neg" disabled={busy} onClick={() => remove(c)} aria-label={`Delete ${c.name}`}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
