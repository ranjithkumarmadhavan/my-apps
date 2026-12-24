import { useState } from 'react';
import { auth } from '../lib/api';
import { WHATSAPP_HELP, cleanWhatsapp } from '../lib/phone';
import { ErrorText, Sheet, useToast } from '../components/ui.jsx';

/** One-time, skippable "add your WhatsApp number" pop-up (people who signed up with Google, or before the field existed). */
export default function WhatsAppPrompt({ onUser }) {
  const toast = useToast();
  const [number, setNumber] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function send(body, msg) {
    setBusy(true);
    setError('');
    try {
      const d = await auth('whatsapp', body);
      if (msg) toast(msg);
      onUser(d.user);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  const save = (e) => {
    e.preventDefault();
    if (!cleanWhatsapp(number)) return setError(`Please check the number. ${WHATSAPP_HELP}`);
    send({ whatsapp: number }, 'WhatsApp number saved');
  };
  const skip = () => send({ skip: true });

  return (
    <Sheet title="Add your WhatsApp number?" onClose={skip}>
      <form className="stack" onSubmit={save}>
        <p className="muted small">
          When you owe someone, they can send you a friendly reminder straight to your WhatsApp. It's optional: only people in your
          groups can see it, and you can change or remove it any time on your account page.
        </p>
        <label className="field">
          <span>WhatsApp number</span>
          <input type="tel" inputMode="tel" autoComplete="tel" autoFocus placeholder="98765 43210" maxLength={24} value={number} onChange={(e) => setNumber(e.target.value)} />
          <small className="muted">{WHATSAPP_HELP}</small>
        </label>
        <ErrorText error={error} />
        <div className="form-actions even">
          <button type="button" className="btn" disabled={busy} onClick={skip}>
            Skip
          </button>
          <button className="btn primary" disabled={busy || !number.trim()}>
            Save
          </button>
        </div>
      </form>
    </Sheet>
  );
}
