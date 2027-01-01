// A list row that can be swiped left to delete, by touch only (a mouse uses the Delete button).
import { useRef, useState } from 'react';

export default function SwipeRow({ className = '', enabled, onDelete, children }) {
  const [dx, setDx] = useState(0);
  const [moving, setMoving] = useState(false);
  const start = useRef(null); // { x, y, width, swiping }
  const swallowClick = useRef(false);

  function down(e) {
    swallowClick.current = false;
    if (!enabled || e.pointerType === 'mouse' || !e.isPrimary) return;
    start.current = { x: e.clientX, y: e.clientY, width: e.currentTarget.offsetWidth, swiping: false };
  }
  function move(e) {
    const s = start.current;
    if (!s || !e.isPrimary) return;
    const x = e.clientX - s.x;
    if (!s.swiping) {
      if (Math.abs(x) < 10 || Math.abs(x) < Math.abs(e.clientY - s.y)) return;
      s.swiping = true;
      swallowClick.current = true; // letting go mustn't tick the item
      setMoving(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    setDx(Math.min(0, x));
  }
  function end(e) {
    const s = start.current;
    start.current = null;
    if (!s?.swiping) return;
    setMoving(false);
    if (e.type === 'pointerup' && e.clientX - s.x < -Math.min(130, s.width * 0.35)) {
      setDx(-s.width);
      setTimeout(() => {
        onDelete();
        setDx(0); // in case it's undone
      }, 160);
    } else setDx(0);
  }

  return (
    <li
      className={`swipe-row ${enabled ? 'can-swipe' : ''} ${className}`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onClickCapture={(e) => {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {dx < 0 && (
        <span className="swipe-under" aria-hidden>
          Delete
        </span>
      )}
      <div className={`swipe-top ${moving ? 'moving' : ''}`} style={dx ? { transform: `translateX(${dx}px)` } : undefined}>
        {children}
      </div>
    </li>
  );
}
