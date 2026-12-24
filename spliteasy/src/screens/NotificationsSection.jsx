import { useState } from 'react';
import { api } from '../lib/api';
import { PUSH_KINDS, disablePush, enablePush, usePush } from '../lib/push';
import { useSwitches } from '../lib/switches';
import { ErrorText, useToast } from '../components/ui.jsx';

/** Account page: phone notifications on this device, and which kinds this person wants. */
export default function NotificationsSection() {
  const toast = useToast();
  const push = usePush();
  const switchOn = useSwitches();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(fn) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  }

  const turnOn = () =>
    run(async () => {
      await enablePush();
      await push.reload();
      toast('Notifications are on');
    });
  const turnOff = () =>
    run(async () => {
      await disablePush();
      await push.reload();
      toast('Notifications are off on this device');
    });
  const test = () =>
    run(async () => {
      await api('push_test');
      toast('Sent. It should arrive in a few seconds.');
    });
  const flip = async (id) => {
    const before = push.kinds;
    const kinds = before.includes(id) ? before.filter((k) => k !== id) : [...before, id];
    push.setKinds(kinds);
    try {
      push.setKinds((await api('push_prefs', { kinds })).kinds);
    } catch (e) {
      push.setKinds(before);
      toast(e.message, 'err');
    }
  };

  const { support, loading, on, blocked } = push;
  if (!switchOn('push')) return null;
  return (
    <section className="stack card-section">
      <h2 className="h2">Notifications</h2>
      {support === 'ios-install' && (
        <p className="muted small">
          On iPhone or iPad, add SplitEasy to your Home Screen first (in Safari tap <b>Share</b>, then <b>Add to Home Screen</b>), open it
          from there, and turn notifications on here.
        </p>
      )}
      {support === 'unsupported' && <p className="muted small">This browser can't show notifications. Try Chrome, or the SplitEasy app.</p>}
      {support === 'dev' && <p className="muted small">Notifications need the built app (they work on the live site and in the Android app).</p>}
      {support === 'ok' && !loading && !on && (
        <>
          <p className="muted small">
            Get a ping on this {/Mobi|Android/i.test(navigator.userAgent) ? 'phone' : 'device'} when someone adds an expense with you, tags you,
            or reminds you to settle up. Messages are encrypted on our server, so Google and Apple only carry them and can't read them.
          </p>
          {blocked ? (
            <p className="small notice-text">
              Notifications are blocked for this site. Allow them in your browser's site settings (or Android Settings → Apps → SplitEasy →
              Notifications), then come back.
            </p>
          ) : (
            <button className="btn primary" disabled={busy} onClick={turnOn}>
              🔔 Turn on notifications
            </button>
          )}
        </>
      )}
      {support === 'ok' && on && <p className="muted small">On for this device ✓ You can mute a single group from its ⋯ menu.</p>}
      {(on || support === 'dev') && !loading && (
        <ul className="tool-list">
          {PUSH_KINDS.map((k) => (
            <li key={k.id}>
              <label className="tool-row">
                <span className="row-main">
                  <span className="row-title">{k.label}</span>
                  <span className="row-sub">{k.hint}</span>
                </span>
                <input type="checkbox" className="switch" checked={push.kinds.includes(k.id)} onChange={() => flip(k.id)} />
              </label>
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={error} />
      {on && (
        <div className="form-actions">
          <button className="btn" disabled={busy} onClick={test}>
            Send me a test
          </button>
          <button className="btn" disabled={busy} onClick={turnOff}>
            Turn off here
          </button>
        </div>
      )}
    </section>
  );
}
