// Features the system admin has switched off for everyone (Dashboard → Features). The server sends the
// list with every groups/group reply and refuses switched-off actions; this hides them in the app.
// Kept on the device too, so the app opened offline still hides them.
import { useEffect, useState } from 'react';

export const SWITCHES = [
  { id: 'budget', emoji: '🎯', label: 'Budget', group: 'Trip tools' },
  { id: 'kitty', emoji: '👛', label: 'Shared kitty', group: 'Trip tools' },
  { id: 'plan', emoji: '🗓️', label: 'Day plan', group: 'Trip tools' },
  { id: 'docs', emoji: '🎫', label: 'Tickets & docs', group: 'Trip tools' },
  { id: 'checklist', emoji: '✅', label: 'Checklist', group: 'Trip tools' },
  { id: 'polls', emoji: '📊', label: 'Polls', group: 'Trip tools' },
  { id: 'food', emoji: '🍜', label: 'Must-try food', group: 'Trip tools' },
  { id: 'quick', emoji: '⚡', label: 'Quick add', group: 'Trip tools' },
  { id: 'later', emoji: '⏳', label: 'Pay later', group: 'Adding expenses', blurb: 'Part paid now, with the rest still to pay' },
  { id: 'private', emoji: '🔒', label: 'Private expenses', group: 'Adding expenses', blurb: '"Only me" expenses nobody else can see' },
  { id: 'mybudget', emoji: '🙋', label: 'Personal budget', group: 'Adding expenses', blurb: "Each person's own private limit for a trip" },
  { id: 'duplicate', emoji: '📋', label: 'Duplicate an expense', group: 'Adding expenses', blurb: 'Copy icon beside each expense in the list' },
  { id: 'expense_notes', emoji: '📝', label: 'Notes on expenses', group: 'Adding expenses', blurb: 'One for the group, and a private one only you see' },
  { id: 'categories', emoji: '🏷️', label: 'Own categories', group: 'Adding expenses', blurb: "Adding, renaming and deleting a group's own categories" },
  { id: 'split_last', emoji: '↺', label: 'Split like last time', group: 'Adding expenses', blurb: 'Button on the expense form' },
  { id: 'offline', emoji: '📴', label: 'Offline adding', group: 'Adding expenses', blurb: 'Save expenses and payments on the phone without internet, sent later' },
  { id: 'shortcut', emoji: '➕', label: 'Add-expense shortcut', blurb: 'Long-press the app icon → Add expense', group: 'Adding expenses' },
  { id: 'doc_done', emoji: '☑️', label: 'Tick off tickets', blurb: 'Also offers to delete shared tickets when a trip is closed', group: 'Trips & settling' },
  { id: 'swipe', emoji: '👈', label: 'Swipe to delete', blurb: 'On the checklist. The Delete button stays', group: 'Trips & settling' },
  { id: 'remind', emoji: '🔔', label: 'Settle-up reminders', blurb: '🔔 next to what someone owes', group: 'Trips & settling' },
  { id: 'close', emoji: '🏁', label: 'Close trip', group: 'Trips & settling' },
  { id: 'insights_filters', emoji: '📊', label: 'Interactive insights', blurb: 'My trip and Private totals, category and date filters. Off: the simpler Insights', group: 'Trips & settling' },
  { id: 'summary', emoji: '🖼️', label: 'Trip summary picture', group: 'Trips & settling' },
  { id: 'push', emoji: '📲', label: 'Phone notifications', blurb: 'Turning this off also stops all sending', group: 'Notifications' },
];

const KEY = 'spliteasy:switches-off';
let off = new Set(read());

function read() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '[]');
  } catch {
    return [];
  }
}

/** Called with the server's `appOff` list. Returns true when it changed. */
export function setSwitchesOff(list) {
  if (!Array.isArray(list)) return false;
  const next = new Set(list);
  if (next.size === off.size && [...next].every((x) => off.has(x))) return false;
  off = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // private mode: in memory only
  }
  window.dispatchEvent(new Event('spliteasy:switches'));
  return true;
}

export const isOn = (id) => !off.has(id);

/** Re-renders when the admin's switches change; returns isOn. */
export function useSwitches() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener('spliteasy:switches', on);
    return () => window.removeEventListener('spliteasy:switches', on);
  }, []);
  return isOn;
}
