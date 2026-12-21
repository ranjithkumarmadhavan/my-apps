import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { match, navigate } from '../lib/router';

const POLL_MS = 30000;
const SHOW_MS = 12000;

/**
 * Pop-up at the top of every screen when someone tags you in a note. It hides by itself after a few
 * seconds and comes back the next time the app opens, until you open the note or close the pop-up.
 */
export default function MentionPopup({ path, tab }) {
  const [mentions, setMentions] = useState([]);
  const hidden = useRef(new Set()); // timed out during this visit
  const viewing = tab === 'notes' ? Number(match('/g/:id', path)?.id ?? 0) : 0;

  useEffect(() => {
    const load = () =>
      document.visibilityState === 'visible' &&
      api('mentions')
        .then((d) => setMentions(d.mentions.filter((m) => !hidden.current.has(m.noteId))))
        .catch(() => {}); // offline: try again on the next round
    load();
    const t = setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);

  const seen = (params, keep) => {
    setMentions((list) => list.filter(keep));
    api('seen_mentions', params).catch(() => {});
  };

  // Looking at a group's notes counts as having seen its tags.
  const here = viewing > 0 && mentions.some((m) => m.groupId === viewing);
  useEffect(() => {
    if (here) seen({ groupId: viewing }, (m) => m.groupId !== viewing);
  }, [here, viewing]);

  const current = here ? null : mentions[0];
  const currentId = current?.noteId;
  useEffect(() => {
    if (!currentId) return;
    const t = setTimeout(
      () =>
        setMentions((list) => {
          for (const m of list) hidden.current.add(m.noteId);
          return [];
        }),
      SHOW_MS,
    );
    return () => clearTimeout(t);
  }, [currentId]);

  if (!current) return null;
  return (
    <div className="mention-popup" role="alert" key={current.noteId}>
      <button type="button" className="mention-open" onClick={() => navigate(`/g/${current.groupId}?tab=notes&note=${current.noteId}`)}>
        <span className="group-emoji" aria-hidden>
          {current.emoji}
        </span>
        <span className="row-main">
          <span className="mention-title">
            <strong>{current.by}</strong> mentioned you in <strong>{current.groupName}</strong> notes
          </span>
          <span className="row-sub">{current.text}</span>
          {mentions.length > 1 && <span className="row-sub">+{mentions.length - 1} more</span>}
        </span>
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Dismiss"
        onClick={() => seen({ groupId: current.groupId, noteId: current.noteId }, (m) => m.noteId !== current.noteId)}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
          <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
