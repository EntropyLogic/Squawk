import { useState } from 'react';
import type { Channel } from '../domain/types';
import { isHzPrecise } from '../domain/validation';
import { Button, Callout, Checkbox, Dialog, Field, Freq, Input } from '../ui/kit';

/**
 * Advanced review for entering a transmit frequency. Squawk never infers TX from
 * RX; a person must enter it, confirm authorization, and type the frequency
 * again. Validation still flags every TX channel for review before any write.
 */
export function TxDialog({ channel, onApply, onCancel }: { channel: Channel; onApply: (txMHz: number) => void; onCancel: () => void }) {
  const [value, setValue] = useState(channel.txMHz === null ? '' : String(channel.txMHz));
  const [again, setAgain] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const f = Number(value);
  const valid = value.trim() !== '' && Number.isFinite(f) && f > 0 && f <= 6000 && isHzPrecise(f);
  const ok = valid && authorized && again.trim() === value.trim();
  return <Dialog title={`Transmit frequency for “${channel.name}”`} onClose={onCancel}
    footer={<><Button onClick={onCancel}>Cancel</Button><Button variant="primary" disabled={!ok} onClick={() => onApply(f)}>Set transmit frequency</Button></>}>
    <Callout tone="amber">Squawk never derives a transmit frequency from the receive frequency. Only enter one you are licensed and authorized to use with this radio in your region. Squawk does not check regulations.</Callout>
    <p>Receive: <Freq mhz={channel.rxMHz} /></p>
    <Field label="Transmit frequency (MHz)" htmlFor="tx-freq" error={value && !valid ? 'Enter a frequency between 0 and 6000 MHz with at most 1 Hz precision.' : undefined}>
      <Input id="tx-freq" className="mono" inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} autoComplete="off" aria-invalid={!!value && !valid} />
    </Field>
    <Field label="Type it again" htmlFor="tx-again"><Input id="tx-again" className="mono" inputMode="decimal" value={again} onChange={e => setAgain(e.target.value)} autoComplete="off" onPaste={e => e.preventDefault()} /></Field>
    <Checkbox label="I am authorized to transmit on this frequency with this radio." checked={authorized} onChange={e => setAuthorized(e.target.checked)} />
  </Dialog>;
}
