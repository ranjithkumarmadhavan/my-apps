// Preview of the trip summary image, with Share (WhatsApp etc. through the phone's share sheet) and Download.
import { useEffect, useState } from 'react';
import { summaryBlob, summaryFileName } from '../lib/summaryCard';
import { Sheet, Spinner, useToast } from './ui.jsx';

export default function SummarySheet({ state, onClose }) {
  const toast = useToast();
  const [blob, setBlob] = useState(null);
  const [url, setUrl] = useState('');
  useEffect(() => {
    let u = '';
    summaryBlob(state).then((b) => {
      setBlob(b);
      u = URL.createObjectURL(b);
      setUrl(u);
    });
    return () => u && URL.revokeObjectURL(u);
    // Drawn once when opened; a later poll shouldn't redraw it under the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const name = summaryFileName(state);
  const file = blob ? new File([blob], name, { type: 'image/png' }) : null;
  const canShare = !!file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });

  async function share() {
    try {
      await navigator.share({ files: [file], title: state.group.name, text: `${state.group.emoji} ${state.group.name} on SplitEasy` });
    } catch (e) {
      if (e.name !== 'AbortError') toast("Couldn't share. Try Download instead.", 'err');
    }
  }
  function download() {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
  }

  return (
    <Sheet
      title="Trip summary"
      onClose={onClose}
      footer={
        <div className="row-buttons">
          {canShare && (
            <button className="btn primary" onClick={share}>
              Share…
            </button>
          )}
          <button className={`btn ${canShare ? '' : 'primary'}`} disabled={!url} onClick={download}>
            Download
          </button>
        </div>
      }
    >
      {url ? <img className="summary-preview" src={url} alt={`Trip summary for ${state.group.name}`} /> : <Spinner label="Drawing…" />}
      <p className="muted small">A picture of the trip's spending to share in your group chat. It doesn't include anyone's UPI ID.</p>
    </Sheet>
  );
}
