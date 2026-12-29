import { useState } from 'react';
import type { ReactNode } from 'react';
import { LockKeyhole } from 'lucide-react';
import { Button, Dialog, Input } from '../ui/kit';

/**
 * Confirmation dialog.
 * - `typed` (default, used for write approvals): the confirm button is enabled only when the
 *   person types the exact phrase; nothing is pre-filled and Enter does not auto-confirm a
 *   mismatched phrase.
 * - `click` (radio reads, which do not change the radio, and the final write step after a typed
 *   approval): the dialog names the exact radio model and port, and one click confirms. The
 *   owner chose this on 2026-11-22: typing a long phrase for a read-only download was a
 *   barrier, not a safeguard.
 * Either way the phrase binds model and port, and the Rust core re-checks it independently.
 */
export function ConfirmDialog({ title, children, phrase, confirmLabel, onConfirm, onCancel, mode = 'typed' }: {
  title: string; children: ReactNode; phrase: string; confirmLabel: string; onConfirm: (typed: string) => void; onCancel: () => void; mode?: 'typed' | 'click';
}) {
  const [typed, setTyped] = useState('');
  const matches = mode === 'click' || typed === phrase;
  return <Dialog title={title} onClose={onCancel} initialFocus={mode === 'click' ? 'none' : 'first'}
    footer={<><Button onClick={onCancel}>Cancel</Button><Button variant="primary" disabled={!matches} icon={<LockKeyhole size={14} />} onClick={() => onConfirm(mode === 'click' ? phrase : typed)}>{confirmLabel}</Button></>}>
    {children}
    {mode === 'typed' && <div className="field">
      <label className="field-label" htmlFor="confirm-phrase">Type <code className="mono" style={{ color: 'var(--text)' }}>{phrase}</code> to continue</label>
      <Input id="confirm-phrase" className="mono" value={typed} autoComplete="off" spellCheck={false}
        onChange={e => setTyped(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && matches) onConfirm(typed); }} />
    </div>}
  </Dialog>;
}
