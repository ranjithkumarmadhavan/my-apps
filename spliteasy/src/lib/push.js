// Phone notifications (Web Push). The server encrypts each message for this device, so the
// browser's push service (Google, Apple, Mozilla) only carries it and can't read it.
// The service worker (sw/sw.js) shows them; it exists only in production builds.
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { isOn } from './switches';

export const PUSH_KINDS = [
  { id: 'money', label: 'Expenses and payments with you', hint: 'Someone adds an expense you share in or records a payment with you, or something in Pay later is due today.' },
  { id: 'tags', label: 'When someone tags you', hint: '@Name in a group note.' },
  { id: 'remind', label: 'Reminders to settle up', hint: 'A friend taps 🔔 next to what you owe them.' },
  { id: 'tickets', label: 'Tickets needed today', hint: 'At 8 AM on trip days, if the group keeps tickets in SplitEasy.' },
  { id: 'polls', label: 'New polls', hint: 'Someone starts a poll in a group.' },
  { id: 'items', label: 'Checklist items for you', hint: 'Someone puts a checklist item on you.' },
];

const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

/** 'ok' | 'ios-install' (iPhone needs the app on the home screen first) | 'unsupported' | 'dev' */
export function pushSupport() {
  if (!import.meta.env.PROD) return 'dev';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return isIOS() && !standalone() ? 'ios-install' : 'unsupported';
  }
  return 'ok';
}

const keyBytes = (b64u) => {
  const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64u.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

async function registration() {
  return navigator.serviceWorker.ready;
}

async function currentSub() {
  if (pushSupport() !== 'ok') return null;
  return (await registration()).pushManager.getSubscription();
}

const timeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
};

/** Asks for permission (must come from a tap), subscribes this device and tells the server. */
export async function enablePush() {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notifications are blocked for SplitEasy. Allow them in your browser or phone settings, then try again.'
        : 'Notifications were not turned on.',
    );
  }
  const { key } = await api('push_config');
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another server key can't be used: replace it.
  if (sub && sub.options?.applicationServerKey) {
    const old = new Uint8Array(sub.options.applicationServerKey);
    const want = keyBytes(key);
    if (old.length !== want.length || old.some((b, i) => b !== want[i])) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await api('push_subscribe', { ...sub.toJSON(), tz: timeZone() });
}

/** Stops notifications on this device. */
export async function disablePush() {
  const sub = await currentSub();
  if (!sub) return;
  await api('push_unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** On sign-out: this device stops getting the old account's notifications. */
export async function forgetPushOnSignOut() {
  try {
    const sub = await currentSub();
    if (sub) {
      await api('push_unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe();
    }
  } catch {
    // nothing to forget
  }
}

/**
 * Keeps the server's copy fresh once per app start (browsers sometimes renew a subscription,
 * and the time zone may have changed on a trip). Only when this device already said yes.
 */
let refreshed = false;
export async function refreshPush() {
  if (refreshed || !isOn('push') || pushSupport() !== 'ok' || Notification.permission !== 'granted') return;
  refreshed = true;
  try {
    const sub = await currentSub();
    if (sub) await api('push_subscribe', { ...sub.toJSON(), tz: timeZone() });
  } catch {
    // try again next start
  }
}

/** State for the Account page card. */
export function usePush() {
  const support = pushSupport();
  const [state, setState] = useState({ loading: support === 'ok' || support === 'dev', on: false, kinds: [], blocked: false });
  const load = useCallback(async () => {
    try {
      const sub = support === 'ok' ? await currentSub() : null;
      const cfg = await api('push_config', { endpoint: sub?.endpoint ?? '' });
      setState({
        loading: false,
        on: !!sub && cfg.thisDevice && Notification.permission === 'granted',
        kinds: cfg.kinds,
        blocked: support === 'ok' && Notification.permission === 'denied',
      });
    } catch {
      setState((s) => ({ ...s, loading: false }));
    }
  }, [support]);
  useEffect(() => {
    load();
  }, [load]);
  return { support, ...state, reload: load, setKinds: (kinds) => setState((s) => ({ ...s, kinds })) };
}
