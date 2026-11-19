import { useEffect, useState } from 'react';
import { CircleAlert, X } from 'lucide-react';
import type { Channel } from '../domain/types';
import { isHzPrecise } from '../domain/validation';

/**
 * Advanced review for entering a transmit frequency. Squawk never infers TX from
 * RX; a person must enter it, confirm authorization, and type the frequency
 * again. Validation still flags every TX channel for review before any write.
 */
export function TxDialog({ channel, onApply, onCancel }: { channel: Channel; onApply: (txMHz: number) => void; onCancel: () => void }) {
  const [value, setValue] = useState(channel.txMHz === null ? '' : String(channel.txMHz));
  const [again, setAgain] = useState('');
  const [authorized, setAuthorized] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  const f = Number(value);
  const valid = value.trim() !== '' && Number.isFinite(f) && f > 0 && f <= 6000 && isHzPrecise(f);
  const ok = valid && authorized && again.trim() === value.trim();
  return <div className="modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="tx-title">
      <div className="panel-header"><h3 id="tx-title">Advanced: transmit frequency for “{channel.name}”</h3><button className="icon-button" onClick={onCancel} aria-label="Cancel"><X size={18} /></button></div>
      <div className="modal-body">
        <div className="inline-warning"><CircleAlert size={17} /> Squawk never derives a transmit frequency from the receive frequency. Only enter one you are licensed and authorized to use with this radio in your region. Squawk does not check regulations.</div>
        <p>Receive: <strong className="mono">{channel.rxMHz} MHz</strong></p>
      </div>
      <label className="confirm-label" htmlFor="tx-freq">Transmit frequency (MHz)</label>
      <input id="tx-freq" className="confirm-input mono" inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} autoComplete="off" />
      <label className="confirm-label" htmlFor="tx-again">Type it again</label>
      <input id="tx-again" className="confirm-input mono" inputMode="decimal" value={again} onChange={e => setAgain(e.target.value)} autoComplete="off" onPaste={e => e.preventDefault()} />
      <label className="check-row"><input type="checkbox" checked={authorized} onChange={e => setAuthorized(e.target.checked)} /> I am authorized to transmit on this frequency with this radio.</label>
      {value && !valid && <p className="microcopy">Enter a frequency between 0 and 6000 MHz with at most 1 Hz precision.</p>}
      <div className="review-actions"><button className="primary" disabled={!ok} onClick={() => onApply(f)}>Set transmit frequency</button><button className="secondary" onClick={onCancel}>Cancel</button></div>
    </div>
  </div>;
}
