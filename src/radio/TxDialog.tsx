import { useState } from 'react';
import type { Channel } from '../domain/types';
import { isHzPrecise } from '../domain/validation';
import { Button, Callout, Checkbox, Dialog, Field, Freq, Input } from '../ui/kit';

/**
 * Entering a transmit frequency by hand (for example a repeater's input). "Same as receive"
 * fills in simplex. The person confirms it and that they may use it; every transmit channel
 * is still listed in the write preview before anything reaches a radio.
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
    <Callout tone="amber">Only enter a frequency you are licensed and authorized to transmit on with this radio in your region. Squawk does not check regulations.</Callout>
    <div className="row"><span>Receive: <Freq mhz={channel.rxMHz} /></span><span className="spacer" />
      <Button size="sm" onClick={() => { const v = String(channel.rxMHz); setValue(v); setAgain(v); }}>Same as receive (simplex)</Button></div>
    <Field label="Transmit frequency (MHz)" htmlFor="tx-freq" error={value && !valid ? 'Enter a frequency between 0 and 6000 MHz with at most 1 Hz precision.' : undefined}>
      <Input id="tx-freq" className="mono" inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} autoComplete="off" aria-invalid={!!value && !valid} />
    </Field>
    <Field label="Type it again" htmlFor="tx-again"><Input id="tx-again" className="mono" inputMode="decimal" value={again} onChange={e => setAgain(e.target.value)} autoComplete="off" onPaste={e => e.preventDefault()} /></Field>
    <Checkbox label="I am authorized to transmit on this frequency with this radio." checked={authorized} onChange={e => setAuthorized(e.target.checked)} />
  </Dialog>;
}
