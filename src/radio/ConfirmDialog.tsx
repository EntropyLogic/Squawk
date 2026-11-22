import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { LockKeyhole, X } from 'lucide-react';

/**
 * Confirmation dialog.
 * - `typed` (default, used for write approvals): the confirm button is enabled only when the
 *   person types the exact phrase; nothing is pre-filled and Enter does not auto-confirm a
 *   mismatched phrase.
 * - `click` (radio reads, which do not change the radio): the dialog names the exact radio
 *   model and port, and one click confirms. The owner chose this on 2026-11-22: typing a long
 *   phrase for a read-only download was a barrier, not a safeguard.
 * Either way the phrase binds model and port, and the Rust core re-checks it independently.
 */
export function ConfirmDialog({ title, children, phrase, confirmLabel, onConfirm, onCancel, mode = 'typed' }: {
  title: string; children: ReactNode; phrase: string; confirmLabel: string; onConfirm: (typed: string) => void; onCancel: () => void; mode?: 'typed' | 'click';
}) {
  const [typed, setTyped] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  const matches = mode === 'click' || typed === phrase;
  return <div className="modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="panel-header"><h3 id="confirm-title">{title}</h3><button className="icon-button" onClick={onCancel} aria-label="Cancel"><X size={18} /></button></div>
      <div className="modal-body">{children}</div>
      {mode === 'typed' && <>
        <label className="confirm-label" htmlFor="confirm-phrase">Type <code className="mono">{phrase}</code> to continue</label>
        <input id="confirm-phrase" ref={input} className="confirm-input mono" value={typed} autoComplete="off" spellCheck={false}
          onChange={e => setTyped(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && matches) onConfirm(typed); }} />
      </>}
      <div className="review-actions"><button className="primary" disabled={!matches} onClick={() => onConfirm(mode === 'click' ? phrase : typed)}><LockKeyhole size={16} /> {confirmLabel}</button><button className="secondary" onClick={onCancel}>Cancel</button></div>
    </div>
  </div>;
}
