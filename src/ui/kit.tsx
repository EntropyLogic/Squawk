/**
 * Squawk UI kit: small, accessible building blocks styled by src/ui/theme.css.
 * Native elements underneath (button, input, select, dialog semantics) so keyboard and
 * screen-reader behaviour comes from the platform.
 */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, PointerEvent as ReactPointerEvent, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { AlertTriangle, CheckCircle2, Info, Search, X, XCircle } from 'lucide-react';

type Tone = 'neutral' | 'teal' | 'green' | 'amber' | 'coral';
const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

// ---- buttons ----------------------------------------------------------------------------
export function Button({ variant = 'secondary', size = 'md', icon, loading, children, className, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'link'; size?: 'sm' | 'md' | 'lg'; icon?: ReactNode; loading?: boolean }) {
  return <button type="button" {...rest} aria-busy={loading || undefined} className={cx('btn', `btn-${variant}`, size !== 'md' && `btn-${size}`, className)}>{loading ? <span className="spinner" aria-hidden="true" /> : icon}{children}</button>;
}
export function IconButton({ label, icon, pressed, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: ReactNode; pressed?: boolean }) {
  return <button type="button" {...rest} aria-label={label} title={label} aria-pressed={pressed} className={cx('icon-btn', className)}>{icon}</button>;
}

// ---- status -----------------------------------------------------------------------------
export function Badge({ tone = 'neutral', dot, children, title }: { tone?: Tone | 'weather'; dot?: boolean; children: ReactNode; title?: string }) {
  return <span className={cx('badge', tone !== 'neutral' && `badge-${tone}`)} title={title}>{dot && <span className={cx('dot', tone !== 'neutral' && `dot-${tone}`)} />}{children}</span>;
}
export function Dot({ tone = 'neutral', pulse, label }: { tone?: Tone; pulse?: boolean; label?: string }) {
  return <span className={cx('dot', tone !== 'neutral' && `dot-${tone}`, pulse && 'dot-pulse')} role={label ? 'img' : undefined} aria-label={label} />;
}
export function Kbd({ children }: { children: ReactNode }) { return <kbd className="kbd">{children}</kbd>; }
export function Callout({ tone = 'neutral', icon, children, role }: { tone?: Tone; icon?: ReactNode; children: ReactNode; role?: 'alert' | 'status' | 'note' }) {
  const Default = tone === 'coral' ? XCircle : tone === 'amber' ? AlertTriangle : tone === 'green' ? CheckCircle2 : Info;
  return <div className={cx('callout', tone !== 'neutral' && `callout-${tone}`)} role={role}>{icon ?? <Default size={15} />}<div className="grow">{children}</div></div>;
}
export function Progress({ value, max = 1, label, indeterminate }: { value?: number; max?: number; label: string; indeterminate?: boolean }) {
  const pct = indeterminate || value === undefined ? undefined : Math.max(0, Math.min(100, (value / Math.max(max, 1)) * 100));
  return <div className={cx('progress', pct === undefined && 'progress-indeterminate')} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct === undefined ? undefined : Math.round(pct)}>
    <span style={pct === undefined ? undefined : { width: `${pct}%` }} />
  </div>;
}
export function EmptyState({ icon, title, children, actions }: { icon: ReactNode; title: string; children?: ReactNode; actions?: ReactNode }) {
  return <div className="empty"><div className="empty-icon">{icon}</div><h3>{title}</h3>{children && <p>{children}</p>}{actions && <div className="row">{actions}</div>}</div>;
}

// ---- form controls -----------------------------------------------------------------------
export function Field({ label, hint, error, children, htmlFor }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return <div className="field"><label className="field-label" htmlFor={htmlFor}>{label}</label>{children}{error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}</div>;
}
export function Input({ size, className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & { size?: 'sm' }) {
  return <input {...rest} className={cx('input', size === 'sm' && 'input-sm', className)} />;
}
export function Select({ size, className, children, ...rest }: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & { size?: 'sm' }) {
  return <select {...rest} className={cx('select', size === 'sm' && 'select-sm', className)}>{children}</select>;
}
export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) { return <textarea {...rest} className={cx('textarea', className)} />; }
export function Checkbox({ label, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: ReactNode }) {
  return <label className="check"><input type="checkbox" {...rest} />{label}</label>;
}
export function SearchInput({ size, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & { size?: 'sm' }) {
  return <div className="search"><Search size={14} /><Input type="search" size={size} {...rest} /></div>;
}
/** A styled file chooser: the real <input type=file> stays focusable and labelled. */
export function FileButton({ label, accept, disabled, onFile, icon }: { label: string; accept?: string; disabled?: boolean; onFile: (f: File | undefined) => void; icon?: ReactNode }) {
  const id = useId();
  return <label className={cx('file-drop', disabled && 'is-disabled')} htmlFor={id} style={disabled ? { opacity: .5, pointerEvents: 'none' } : undefined}>
    {icon}<span className="grow">{label}</span>
    <input id={id} type="file" accept={accept} disabled={disabled} aria-label={label} onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
  </label>;
}

// ---- tabs and segmented control ------------------------------------------------------------
export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: ReactNode; count?: number }[]; value: T; onChange: (v: T) => void; label: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (i: number) => { const n = (i + tabs.length) % tabs.length; refs.current[n]?.focus(); onChange(tabs[n].id); };
  return <div className="tabs" role="tablist" aria-label={label}>
    {tabs.map((t, i) => <button key={t.id} ref={el => { refs.current[i] = el; }} role="tab" className="tab" aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1}
      onClick={() => onChange(t.id)} onKeyDown={e => { if (e.key === 'ArrowRight') move(i + 1); if (e.key === 'ArrowLeft') move(i - 1); }}>
      {t.label}{t.count !== undefined && <span className="count">{t.count}</span>}
    </button>)}
  </div>;
}
export function Segmented<T extends string>({ options, value, onChange, label }: { options: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; label: string }) {
  return <div className="segmented" role="group" aria-label={label}>{options.map(o => <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>{o.label}</button>)}</div>;
}

// ---- dialog -----------------------------------------------------------------------------------
export function Dialog({ title, onClose, children, footer, width, initialFocus }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number; initialFocus?: 'first' | 'none' }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    if (initialFocus !== 'none') {
      const first = ref.current?.querySelector<HTMLElement>('input:not([type=hidden]):not(:disabled), textarea, select, [data-autofocus]');
      (first ?? ref.current)?.focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"]), a[href]')];
        if (!f.length) return;
        const [a, b] = [f[0], f[f.length - 1]];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); } else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); prev?.focus?.(); };
  }, [onClose, initialFocus]);
  return <div className="overlay" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="dialog" ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} style={width ? { width: `min(${width}px, calc(100vw - 32px))` } : undefined}>
      <div className="dialog-head"><h2 className="dialog-title grow" id={titleId}>{title}</h2><IconButton label="Close" icon={<X size={16} />} onClick={onClose} /></div>
      <div className="dialog-body">{children}</div>
      {footer && <div className="dialog-foot">{footer}</div>}
    </div>
  </div>;
}

// ---- menu ---------------------------------------------------------------------------------------
export type MenuItem = { label: string; icon?: ReactNode; onSelect: () => void; disabled?: boolean; shortcut?: string; danger?: boolean } | 'separator';
export function Menu({ items, at, onClose, label }: { items: MenuItem[]; at: { x: number; y: number }; onClose: () => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const b = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        const i = b.indexOf(document.activeElement as HTMLButtonElement);
        b[(i + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length]?.focus(); e.preventDefault();
      }
    };
    setTimeout(() => window.addEventListener('mousedown', close), 0);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', key); };
  }, [onClose]);
  const x = Math.min(at.x, window.innerWidth - 230), y = Math.min(at.y, window.innerHeight - 40 - items.length * 30);
  return <div className="menu" ref={ref} role="menu" aria-label={label} style={{ left: x, top: y }}>
    {items.map((it, i) => it === 'separator' ? <hr key={i} /> :
      <button key={i} role="menuitem" disabled={it.disabled} style={it.danger ? { color: 'var(--danger)' } : undefined} onClick={() => { onClose(); it.onSelect(); }}>{it.icon}{it.label}{it.shortcut && <Kbd>{it.shortcut}</Kbd>}</button>)}
  </div>;
}

// ---- toasts ------------------------------------------------------------------------------------
export type ToastKind = 'info' | 'success' | 'error';
export interface ActivityEntry { id: number; at: Date; text: string; kind: ToastKind }
const ToastCtx = createContext<{ push: (text: string, kind?: ToastKind) => void; history: ActivityEntry[] }>({ push: () => undefined, history: [] });
export const useToasts = () => useContext(ToastCtx);
/** Classifies free-text notices from existing flows (they predate toast kinds). */
export function kindOf(text: string): ToastKind {
  const t = text.toLowerCase();
  if (/(failed|refused|error|could not|cannot|unavailable|invalid|not saved|not written|mismatch|denied|lost)/.test(t)) return 'error';
  if (/(complete|saved|added|approved|verified|frozen|exported|applied|created|imported|stored)/.test(t)) return 'success';
  return 'info';
}
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ActivityEntry[]>([]);
  const [history, setHistory] = useState<ActivityEntry[]>([]);
  const counter = useRef(0);
  const push = useCallback((text: string, kind?: ToastKind) => {
    if (!text) return;
    const entry = { id: ++counter.current, at: new Date(), text, kind: kind ?? kindOf(text) };
    setToasts(t => [...t.slice(-3), entry]);
    setHistory(h => [entry, ...h].slice(0, 50));
    if (entry.kind !== 'error') setTimeout(() => setToasts(t => t.filter(x => x.id !== entry.id)), 5000);
  }, []);
  const value = useMemo(() => ({ push, history }), [push, history]);
  return <ToastCtx.Provider value={value}>{children}<Tooltips />
    <div className="toasts" role="region" aria-label="Notifications" aria-live="polite">
      {toasts.map(t => { const I = t.kind === 'error' ? XCircle : t.kind === 'success' ? CheckCircle2 : Info;
        return <div key={t.id} className={cx('toast', `toast-${t.kind}`)} role={t.kind === 'error' ? 'alert' : 'status'}><I size={16} className="toast-icon" /><div className="toast-body">{t.text}</div><IconButton label="Dismiss" icon={<X size={14} />} onClick={() => setToasts(x => x.filter(y => y.id !== t.id))} /></div>; })}
    </div>
  </ToastCtx.Provider>;
}

// ---- frequency readout (the instrument-style signature element) -------------------------------
/** 146.520000 MHz → "146" "." "520" " " "000": MHz, kHz and Hz groups; trailing Hz dimmed. */
export function Freq({ mhz, hz, size = 'sm', unit = true, hzDigits = 3 }: { mhz?: number | null; hz?: number | null; size?: 'sm' | 'md' | 'lg' | 'xl'; unit?: boolean; hzDigits?: 0 | 2 | 3 }) {
  const v = hz != null ? hz : mhz != null ? mhz * 1e6 : null;
  if (v == null || !Number.isFinite(v)) return <span className={cx('freq', `freq-${size}`)}><span className="f-hz">—</span></span>;
  const total = Math.round(v);
  const m = Math.floor(total / 1e6), k = Math.floor((total % 1e6) / 1e3), h = total % 1e3;
  const hzText = hzDigits === 0 ? '' : String(h).padStart(3, '0').slice(0, hzDigits);
  return <span className={cx('freq', `freq-${size}`)} aria-label={`${(total / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')} megahertz`}>
    <span className="f-mhz">{m}</span><span className="f-sep">.</span><span className="f-khz">{String(k).padStart(3, '0')}</span>
    {hzText && <span className="f-hz">{' '}{hzText}</span>}{unit && <span className="f-unit">MHz</span>}
  </span>;
}

// ---- panes and inspector -------------------------------------------------------------------------
export function Pane({ title, actions, children, foot, className, bodyClass, id }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; foot?: ReactNode; className?: string; bodyClass?: string; id?: string }) {
  return <section className={cx('pane', className)} aria-labelledby={title ? `${id ?? 'pane'}-t` : undefined}>
    {title && <div className="pane-head"><h2 className="pane-title grow" id={`${id ?? 'pane'}-t`}>{title}</h2>{actions}</div>}
    <div className={bodyClass ?? 'pane-body'}>{children}</div>
    {foot && <div className="pane-foot">{foot}</div>}
  </section>;
}
export function InspectorSection({ title, children, open = true }: { title: string; children: ReactNode; open?: boolean }) {
  return <details className="inspector-section" open={open}><summary>{title}</summary><div className="inspector-body">{children}</div></details>;
}

// ---- searchable picker dialog (model selection etc.) ----------------------------------------------
export interface PickerOption { id: string; label: string; group?: string; sub?: string; meta?: string }
export function PickerDialog({ title, options, value, onPick, onClose, placeholder, empty }: { title: string; options: PickerOption[]; value?: string; onPick: (id: string) => void; onClose: () => void; placeholder: string; empty?: string }) {
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const words = q.toLowerCase().split(/[\s_]+/).filter(Boolean);
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const matches = useMemo(() => options.filter(o => {
    const text = `${o.group ?? ''} ${o.label} ${o.sub ?? ''} ${o.id}`.toLowerCase().replace(/_/g, ' ');
    return words.every(w => text.includes(w) || squash(text).includes(squash(w)));
  }), [options, q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setCursor(Math.max(0, matches.findIndex(m => m.id === value))); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { listRef.current?.querySelector(`[data-i="${cursor}"]`)?.scrollIntoView({ block: 'nearest' }); }, [cursor]);
  const shown = matches.slice(0, 500);
  let lastGroup = '';
  return <Dialog title={title} onClose={onClose} width={560}>
    <SearchInput value={q} onChange={e => setQ(e.target.value)} placeholder={placeholder} aria-label={placeholder} role="combobox" aria-expanded="true" aria-controls={listId}
      aria-activedescendant={shown[cursor] ? `${listId}-${cursor}` : undefined}
      onKeyDown={e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(c => Math.min(shown.length - 1, c + 1)); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(c => Math.max(0, c - 1)); }
        if (e.key === 'Enter' && shown[cursor]) { e.preventDefault(); onPick(shown[cursor].id); onClose(); }
      }} />
    <div className="listbox" role="listbox" id={listId} aria-label={title} ref={listRef} style={{ maxHeight: '46vh', margin: '0 -12px' }}>
      {shown.length === 0 && <p className="faint" style={{ padding: 12 }}>{empty ?? 'Nothing matches. Try fewer letters.'}</p>}
      {shown.map((o, i) => {
        const header = o.group && o.group !== lastGroup ? (lastGroup = o.group, <div className="option-group" key={`g-${o.group}`}>{o.group}</div>) : null;
        return [header, <button key={o.id} id={`${listId}-${i}`} data-i={i} type="button" role="option" className="option" aria-selected={i === cursor} tabIndex={-1}
          onMouseMove={() => setCursor(i)} onClick={() => { onPick(o.id); onClose(); }}>
          <span>{o.label}</span>{o.sub && <span className="opt-sub">{o.sub}</span>}{o.id === value ? <span className="opt-meta">Selected</span> : o.meta && <span className="opt-meta">{o.meta}</span>}
        </button>];
      })}
      {matches.length > shown.length && <p className="faint small" style={{ padding: '6px 10px' }}>{matches.length - shown.length} more; keep typing to narrow.</p>}
    </div>
    <p className="faint small">{matches.length} of {options.length} · <Kbd>↑</Kbd> <Kbd>↓</Kbd> to move, <Kbd>Enter</Kbd> to choose</p>
  </Dialog>;
}

// ---- resizable panes ------------------------------------------------------------------------------
/** A pane width that persists per viewer (a convenience: falls back to `initial` if storage fails). */
export function usePaneWidth(key: string, initial: number, min: number, max: number): [number, (w: number) => void] {
  const [w, setW] = useState(() => { try { const v = Number(localStorage.getItem(key)); return v >= min && v <= max ? v : initial; } catch { return initial; } });
  const set = useCallback((v: number) => {
    const c = Math.round(Math.min(max, Math.max(min, v)));
    setW(c);
    try { localStorage.setItem(key, String(c)); } catch { /* per-viewer convenience only */ }
  }, [key, min, max]);
  return [w, set];
}
/**
 * Vertical splitter. `pane` says which side the sized pane is on: "before" (a left rail) grows
 * when dragged right; "after" (a right inspector) grows when dragged left. Arrow keys move it by
 * 16 px; double-click restores the default width.
 */
export function Resizer({ value, onChange, min, max, pane, label, initial }: { value: number; onChange: (w: number) => void; min: number; max: number; pane: 'before' | 'after'; label: string; initial: number }) {
  const [drag, setDrag] = useState(false);
  const sign = pane === 'before' ? 1 : -1;
  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX, w0 = value;
    setDrag(true);
    const move = (ev: PointerEvent) => onChange(w0 + sign * (ev.clientX - x0));
    const up = () => { setDrag(false); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} tabIndex={0}
    className={cx('resizer', drag && 'is-dragging')} onPointerDown={start} onDoubleClick={() => onChange(initial)}
    onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); onChange(value + sign * (e.key === 'ArrowRight' ? 16 : -16)); } }} />;
}

// ---- tooltips -------------------------------------------------------------------------------------
/**
 * One tooltip layer for the whole app. Any element with a `title` gets a styled tooltip after a
 * short hover (or at once on keyboard focus) instead of the slow native one, which WebKit shows
 * inconsistently. The title is parked in `data-tip` while the tooltip is up and restored after.
 */
function Tooltips() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null);
  useEffect(() => {
    let timer = 0;
    let current: Element | null = null;
    const find = (t: EventTarget | null) => (t instanceof Element ? t.closest('[title]') : null);
    const restore = () => {
      if (current && !current.hasAttribute('title') && current.getAttribute('data-tip')) current.setAttribute('title', current.getAttribute('data-tip')!);
      current?.removeAttribute('data-tip');
    };
    const hide = () => { window.clearTimeout(timer); restore(); current = null; setTip(null); };
    const show = (el: Element, delay: number) => {
      const text = el.getAttribute('title');
      if (!text) return;
      el.setAttribute('data-tip', text);
      el.removeAttribute('title');
      current = el;
      timer = window.setTimeout(() => {
        if (current !== el || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        const below = r.top < 72;
        setTip({ text, x: Math.min(window.innerWidth - 16, Math.max(16, r.left + r.width / 2)), y: below ? r.bottom + 8 : r.top - 8, below });
      }, delay);
    };
    const over = (e: PointerEvent) => { const el = find(e.target); if (el && el === current) return; if (!el && current?.contains(e.target as Node)) return; hide(); if (el) show(el, 450); };
    const focus = (e: FocusEvent) => { const t = e.target as Element; const el = find(t); if (!el || el === current) return; hide(); if (t.matches?.(':focus-visible')) show(el, 120); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    window.addEventListener('pointerover', over);
    window.addEventListener('focusin', focus);
    window.addEventListener('focusout', hide);
    window.addEventListener('pointerdown', hide);
    window.addEventListener('keydown', key);
    window.addEventListener('scroll', hide, true);
    return () => {
      hide();
      window.removeEventListener('pointerover', over); window.removeEventListener('focusin', focus); window.removeEventListener('focusout', hide);
      window.removeEventListener('pointerdown', hide); window.removeEventListener('keydown', key); window.removeEventListener('scroll', hide, true);
    };
  }, []);
  return tip ? <TooltipBox {...tip} /> : null;
}
/** Centred on the element, then nudged so it never leaves the window. */
function TooltipBox({ text, x, y, below }: { text: string; x: number; y: number; below: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    el.style.left = `${Math.round(Math.min(window.innerWidth - w - 8, Math.max(8, x - w / 2)))}px`;
    el.style.visibility = 'visible';
  }, [text, x]);
  return <div ref={ref} className="tooltip" role="tooltip" style={{ left: 0, top: y, visibility: 'hidden', transform: below ? undefined : 'translateY(-100%)' }}>{text}</div>;
}
