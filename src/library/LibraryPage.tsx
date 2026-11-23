/**
 * Channel library: the shared channel data of the open profile, edited as a dense grid with
 * an inspector. All edits go through `onChange` (auto-saved as a new revision by the app;
 * undo/redo live in the app). Transmit frequencies are never inferred: a channel transmits
 * only when the operator sets a TX frequency in the dialog, and that is flagged for review.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { ArrowRight, Check, ChevronDown, CircleSlash, Copy, Radio as RadioIcon, Database, Download, FileJson, FileSpreadsheet, Filter, HardDriveDownload, Layers, PanelRightClose, PanelRightOpen, Plus, Redo2, Save, ShieldCheck, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import type { Channel, Mode, RadioProfile, Squelch, ValidationIssue } from '../domain/types';
import { MODES } from '../domain/types';
import { CTCSS_TONES, describeSquelch } from '../domain/standards';
import { validateChannel } from '../domain/validation';
import { Badge, Button, Callout, Checkbox, Dialog, EmptyState, Field, Freq, IconButton, Input, InspectorSection, Menu, SearchInput, Segmented, Select, cx, Resizer, usePaneWidth } from '../ui/kit';
import type { MenuItem } from '../ui/kit';
import { AddChannelDialog, type RepeaterSearch } from './AddChannelDialog';
import { ListBar, type ListBarProps } from './ListBar';
import { isChannelDrag, readChannelDrag, startChannelDrag } from './channelDrag';
import { removeChannels } from '../domain/listCopy';
import { isAmateur, simplexTx, withReceive } from '../domain/bands';
import { amateurTxDefault } from '../services/prefs';
import type { FitReport } from '../domain/fit';

const DISCLAIMER = 'Validation is not legal or hardware compatibility approval.';
const mkId = () => `sq-${Math.random().toString(36).slice(2, 10)}`;
const toneValue = (s: Squelch | undefined) => s === undefined ? '' : s.type === 'ctcss' ? String(s.hz) : 'dcs';
const toneFrom = (v: string, current: Squelch | undefined): Squelch | undefined => v === '' ? undefined : v === 'dcs' ? current : { type: 'ctcss', hz: Number(v) };
type TxFilter = 'all' | 'tx' | 'rx' | 'issues' | 'fit';
type Group = 'none' | 'band' | 'mode' | 'zone';
const GROUP_LABEL: Record<Group, string> = { none: 'No grouping', band: 'By band', mode: 'By mode', zone: 'By zone' };

function band(mhz: number) {
  if (mhz >= 144 && mhz < 148) return '2 m amateur';
  if (mhz >= 420 && mhz < 450) return '70 cm amateur';
  if (mhz >= 222 && mhz < 225) return '1.25 m amateur';
  if (mhz >= 162.4 && mhz <= 162.55) return 'NOAA weather';
  if (mhz >= 462.5 && mhz < 467.75) return 'FRS / GMRS';
  if (mhz >= 156 && mhz < 162.1) return 'Marine VHF';
  if (mhz >= 118 && mhz < 137) return 'Airband';
  if (mhz >= 88 && mhz < 108) return 'FM broadcast';
  return mhz < 30 ? 'HF' : mhz < 300 ? 'Other VHF' : 'Other UHF';
}
function offsetText(ch: Channel) {
  if (ch.txMHz === null) return null;
  const d = Math.round((ch.txMHz - ch.rxMHz) * 1e6);
  if (d === 0) return 'simplex';
  const a = Math.abs(d);
  return `${d > 0 ? '+' : '−'}${a >= 1e6 ? `${+(a / 1e6).toFixed(4)} MHz` : `${+(a / 1e3).toFixed(1)} kHz`}`;
}

export interface LibraryProps {
  profile: RadioProfile;
  onChange: (next: RadioProfile, message?: string) => void;
  canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
  radioBound: boolean;
  onPreviewWrite: () => void;
  onSnapshot: () => void;
  onExport: () => void;
  onSetTransmit: (c: Channel) => void;
  onOpenDigital: () => void;
  /** Opens My radios or the assistant from the sparse-library hint. */
  onNavigate?: (page: 'Radios' | 'Assistant') => void;
  /** Reports the selected (or focused) channel ids, for the assistant's context. */
  onSelectionChange?: (ids: string[]) => void;
  /** Adds copies of these channels to one of the user's radio profiles (desktop app only). */
  onSendToRadio?: (channels: Channel[]) => void;
  /** Shown inside another page (the My radios channel editor): inspector starts closed, fewer toolbar items. */
  embedded?: boolean;
  notify: (m: string) => void;
  /** Repeater search in the add-channel dialog (desktop app only; without it, Add makes a blank channel). */
  repeaterSearch?: RepeaterSearch;
  /** The list bar (which list, rename, radio and fit, New list); desktop app only. */
  listBar?: Omit<ListBarProps, 'onShowWontFit'>;
  /** 'beside': the second list in a side-by-side view (no snapshot, no ⌘I; the main list owns the shortcuts). */
  side?: 'main' | 'beside';
  /** Start with the inspector closed (both lists do, side by side). */
  inspectorClosed?: boolean;
  /**
   * Side by side: channel details are one shared column to the right of both lists (App owns
   * it and decides which list it shows). This list draws its inspector into `container` when
   * `open`. onActivate: a row in this list was clicked, so the details follow it.
   */
  drawer?: { open: boolean; anyOpen: boolean; container: HTMLElement | null; onOpen: () => void; onClose: () => void; onActivate: () => void };
  /** Where "Copy to …" sends selected channels (the other list). */
  copyTarget?: { name: string; onCopy: (channels: Channel[]) => void };
  /** Channels dragged here from the other list. */
  onDropChannels?: (channels: Channel[]) => void;
}

export function LibraryPage(p: LibraryProps) {
  const { profile } = p;
  const [q, setQ] = useState('');
  const [txFilter, setTxFilter] = useState<TxFilter>('all');
  const [modeFilter, setModeFilter] = useState<'' | Mode>('');
  const [group, setGroup] = useState<Group>('none');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(profile.channels[0]?.id ?? null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [toolMenu, setToolMenu] = useState<{ x: number; y: number; kind: 'group' | 'export' } | null>(null);
  const [adding, setAdding] = useState(false);
  const openToolMenu = (e: ReactMouseEvent<HTMLButtonElement>, kind: 'group' | 'export') => { const r = e.currentTarget.getBoundingClientRect(); setToolMenu({ x: r.left, y: r.bottom + 4, kind }); };
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null);
  const [ownInspector, setOwnInspector] = useState(!p.embedded && !p.inspectorClosed);
  const inspector = p.drawer ? p.drawer.open : ownInspector;
  const showInspector = (open: boolean) => { if (p.drawer) { if (open) p.drawer.onOpen(); else p.drawer.onClose(); } else setOwnInspector(open); };
  const toggleInspector = () => showInspector(!inspector);
  const [inspectorW, setInspectorW] = usePaneWidth('squawk.inspector.w', 320, 260, 560);
  const [dropping, setDropping] = useState(false);
  // ⌘I shows or hides the inspector (the library is the only page with one).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (p.side !== 'beside' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'i') { e.preventDefault(); if (p.drawer) { if (p.drawer.anyOpen) p.drawer.onClose(); else p.drawer.onOpen(); } else toggleInspector(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const tableRef = useRef<HTMLDivElement>(null);

  const fit: FitReport | null = p.listBar && typeof p.listBar.fit === 'object' ? p.listBar.fit : null;
  const wontFit = fit?.problems.size ?? 0;
  useEffect(() => { if (txFilter === 'fit' && !wontFit) setTxFilter('all'); }, [txFilter, wontFit]);
  // "Transmit needs review" is not an issue here: transmit channels are the default for amateur
  // frequencies (ADR-008) and every one is listed for review in the write preview.
  const issuesById = useMemo(() => new Map(profile.channels.map(c => [c.id, validateChannel(c).filter(i => i.code !== 'channel.tx-review')])), [profile.channels]);
  const zoneOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const z of profile.zones) for (const id of [...z.channelIds, ...(z.channelIdsB ?? [])]) if (!m.has(id)) m.set(id, z.name);
    return m;
  }, [profile.zones]);
  const visible = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return profile.channels.filter(c => {
      if (modeFilter && c.mode !== modeFilter) return false;
      if (txFilter === 'tx' && c.txMHz === null) return false;
      if (txFilter === 'rx' && c.txMHz !== null) return false;
      if (txFilter === 'issues' && !(issuesById.get(c.id) ?? []).length) return false;
      if (txFilter === 'fit' && !fit?.problems.has(c.id)) return false;
      const hay = `${c.name} ${c.rxMHz.toFixed(5)} ${c.txMHz?.toFixed(5) ?? ''} ${c.mode} ${c.slot ?? ''}`.toLowerCase();
      return words.every(w => hay.includes(w));
    });
  }, [profile.channels, q, modeFilter, txFilter, issuesById, fit]);
  const groups = useMemo(() => {
    if (group === 'none') return [{ key: '', rows: visible }];
    const m = new Map<string, Channel[]>();
    for (const c of visible) {
      const k = group === 'band' ? band(c.rxMHz) : group === 'mode' ? c.mode : zoneOf.get(c.id) ?? 'No zone';
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return [...m.entries()].map(([key, rows]) => ({ key, rows }));
  }, [visible, group, zoneOf]);
  const order = useMemo(() => groups.flatMap(g => g.rows.map(r => r.id)), [groups]);
  const focused = profile.channels.find(c => c.id === focus) ?? null;
  const selCount = selected.size;
  useEffect(() => { setSelected(s => new Set([...s].filter(id => profile.channels.some(c => c.id === id)))); }, [profile.channels]);
  const { onSelectionChange } = p;
  useEffect(() => { onSelectionChange?.(selected.size ? [...selected] : focus ? [focus] : []); }, [selected, focus, onSelectionChange]);

  // ---- edits ---------------------------------------------------------------------------
  const commit = (channels: Channel[], message?: string) => p.onChange({ ...profile, channels, revision: profile.revision + 1, updatedAt: new Date().toISOString() }, message);
  const patch = (id: string, change: Partial<Channel>) => commit(profile.channels.map(c => {
    if (c.id !== id) return c;
    const next: Channel = { ...c, ...change };
    for (const k of Object.keys(change) as (keyof Channel)[]) if (change[k] === undefined) delete next[k];
    return next;
  }));
  const patchMany = (ids: Set<string>, f: (c: Channel) => Channel, message: string) => commit(profile.channels.map(c => ids.has(c.id) ? f(c) : c), message);
  const addChannel = () => {
    const tx = simplexTx(146.52, amateurTxDefault());
    const c: Channel = { id: mkId(), name: tx ? 'New channel' : 'New RX', rxMHz: 146.52, txMHz: tx, mode: 'FM', source: 'manual' };
    commit([...profile.channels, c], tx ? 'Added a channel at 146.520 MHz, transmitting and receiving there (simplex). Edit it in the inspector.' : 'Added a receive-only channel at 146.520 MHz. Edit it in the inspector.');
    setFocus(c.id); setSelected(new Set([c.id])); showInspector(true);
    setTimeout(() => document.getElementById('insp-name')?.focus(), 50);
  };
  /** Add channel: the repeater search when the desktop app has one, else a blank channel. */
  const startAdd = () => { if (p.repeaterSearch) setAdding(true); else addChannel(); };
  const addFound = (cs: Channel[], message: string) => {
    if (!cs.length) return;
    commit([...profile.channels, ...cs], message);
    setFocus(cs[cs.length - 1].id); setSelected(new Set(cs.map(c => c.id)));
  };
  const duplicate = (id: string) => {
    const src = profile.channels.find(c => c.id === id); if (!src) return;
    const copy: Channel = { ...src, id: mkId(), name: `${src.name} copy`.slice(0, 16), source: 'manual' };
    delete copy.slot;
    const i = profile.channels.findIndex(c => c.id === id);
    commit([...profile.channels.slice(0, i + 1), copy, ...profile.channels.slice(i + 1)], `Duplicated “${src.name}”.`);
    setFocus(copy.id);
  };
  const remove = (ids: string[]) => {
    p.onChange({ ...profile, ...removeChannels(profile, ids), revision: profile.revision + 1, updatedAt: new Date().toISOString() }, `Removed ${ids.length} channel${ids.length === 1 ? '' : 's'}. Undo with ⌘Z.`);
    setSelected(new Set()); setConfirmDelete(null);
  };

  // ---- selection and keyboard ------------------------------------------------------------
  const selectOnly = (id: string) => { setSelected(new Set([id])); setAnchor(id); setFocus(id); };
  const toggle = (id: string) => setSelected(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const range = (to: string) => {
    const a = order.indexOf(anchor ?? focus ?? to), b = order.indexOf(to);
    if (a < 0 || b < 0) return selectOnly(to);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    setSelected(new Set(order.slice(lo, hi + 1))); setFocus(to);
  };
  const onRowClick = (e: ReactMouseEvent, id: string) => {
    p.drawer?.onActivate();
    if ((e.target as HTMLElement).closest('input, select, button')) { setFocus(id); return; }
    if (e.shiftKey) range(id); else if (e.metaKey || e.ctrlKey) { toggle(id); setFocus(id); setAnchor(id); } else selectOnly(id);
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    const i = focus ? order.indexOf(focus) : -1;
    const go = (n: number) => { const id = order[Math.max(0, Math.min(order.length - 1, n))]; if (!id) return; if (e.shiftKey) range(id); else { setFocus(id); if (!(e.metaKey || e.ctrlKey)) { setSelected(new Set([id])); setAnchor(id); } } document.getElementById(`row-${id}`)?.scrollIntoView({ block: 'nearest' }); };
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(i - 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(order.length - 1); }
    else if (e.key === ' ' && focus) { e.preventDefault(); toggle(focus); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelected(new Set(order)); }
    else if (e.key === 'Escape') setSelected(new Set());
    else if ((e.key === 'Delete' || e.key === 'Backspace') && (selCount || focus)) { e.preventDefault(); setConfirmDelete(selCount ? [...selected] : [focus!]); }
    else if (e.key === 'Enter' && focus) { e.preventDefault(); p.drawer?.onActivate(); showInspector(true); setTimeout(() => document.getElementById('insp-name')?.focus(), 0); }
  };
  const rowMenu = (id: string): MenuItem[] => {
    const c = profile.channels.find(x => x.id === id)!;
    const ids = selected.has(id) && selCount > 1 ? [...selected] : [id];
    return [
      { label: 'Edit in inspector', onSelect: () => { setFocus(id); p.drawer?.onActivate(); showInspector(true); } },
      { label: c.txMHz === null ? 'Set transmit frequency…' : 'Make receive-only', onSelect: () => c.txMHz === null ? p.onSetTransmit(c) : patch(id, { txMHz: null }) },
      { label: ids.length > 1 ? `Send ${ids.length} channels to a radio…` : 'Send to a radio…', icon: <RadioIcon size={14} />, disabled: !p.onSendToRadio,
        onSelect: () => p.onSendToRadio?.(profile.channels.filter(x => ids.includes(x.id))) },
      ...(p.copyTarget ? [{ label: `Copy ${ids.length > 1 ? `${ids.length} channels ` : ''}to “${p.copyTarget.name}”`, icon: <ArrowRight size={14} />, onSelect: () => p.copyTarget!.onCopy(profile.channels.filter(x => ids.includes(x.id))) }] : []),
      { label: 'Duplicate', icon: <Copy size={14} />, onSelect: () => duplicate(id) },
      { label: 'Copy receive frequency', onSelect: () => { void navigator.clipboard?.writeText(c.rxMHz.toFixed(5)); p.notify(`Copied ${c.rxMHz.toFixed(5)} MHz.`); } },
      'separator',
      { label: ids.length > 1 ? `Delete ${ids.length} channels…` : 'Delete…', icon: <Trash2 size={14} />, danger: true, onSelect: () => setConfirmDelete(ids) },
    ];
  };

  // ---- export -------------------------------------------------------------------------------
  const exportCsv = () => {
    const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = [['Slot', 'Name', 'Receive MHz', 'Transmit MHz', 'Mode', 'TX tone', 'RX tone', 'Skip', 'Source'],
      ...profile.channels.map(c => [c.slot ?? '', c.name, c.rxMHz.toFixed(5), c.txMHz === null ? 'RX only' : c.txMHz.toFixed(5), c.mode,
        c.txSquelch ? describeSquelch(c.txSquelch) : '', c.rxSquelch ? describeSquelch(c.rxSquelch) : '', c.scanSkip ? 'yes' : '', c.source])];
    const url = URL.createObjectURL(new Blob([rows.map(r => r.map(esc).join(',')).join('\n') + '\n'], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = `${profile.name.replace(/[^\w.-]+/g, '-')}-channels.csv`; a.click(); URL.revokeObjectURL(url);
    p.notify('Exported the channel list as CSV (a portable list, not a radio image).');
  };

  const issueCount = [...issuesById.values()].reduce((n, l) => n + l.length, 0);
  const errorCount = [...issuesById.values()].reduce((n, l) => n + l.filter(i => i.level === 'error').length, 0);
  const rxOnly = profile.channels.filter(c => c.txMHz === null).length;
  const allVisibleSelected = visible.length > 0 && visible.every(c => selected.has(c.id));

  return <div className={cx('work-fill library', p.embedded && 'embedded')}>
    {p.listBar && !p.embedded && <ListBar {...p.listBar} onShowWontFit={() => setTxFilter('fit')} />}
    <div className="page-toolbar library-toolbar">
      <div className="lib-search"><SearchInput size="sm" placeholder="Filter by name, frequency or slot" value={q} onChange={e => setQ(e.target.value)} aria-label="Filter channels" /></div>
      <Segmented label="Transmit filter" value={txFilter} onChange={setTxFilter} options={[{ id: 'all', label: 'All' }, { id: 'tx', label: 'Transmit' }, { id: 'rx', label: 'RX only' }, { id: 'issues', label: `Issues${issueCount ? ` ${issueCount}` : ''}` },
        ...(wontFit ? [{ id: 'fit' as const, label: `Won’t fit ${wontFit}` }] : [])]} />
      <Select size="sm" value={modeFilter} onChange={e => setModeFilter(e.target.value as '' | Mode)} aria-label="Mode filter" style={{ width: 118 }}><option value="">All modes</option>{MODES.map(m => <option key={m}>{m}</option>)}</Select>
      <Button size="sm" variant={group === 'none' ? 'ghost' : 'secondary'} icon={<Layers size={14} />} onClick={e => openToolMenu(e, 'group')} aria-haspopup="menu" title="Group rows by band, mode or zone">
        <span className="hide-narrow">{group === 'none' ? 'Group' : GROUP_LABEL[group]}</span><ChevronDown size={13} /></Button>
      <span className="sep" />
      <IconButton label="Undo (⌘Z)" icon={<Undo2 size={16} />} disabled={!p.canUndo} onClick={p.onUndo} />
      <IconButton label="Redo (⇧⌘Z)" icon={<Redo2 size={16} />} disabled={!p.canRedo} onClick={p.onRedo} />
      <span className="spacer" />
      {!p.embedded && <IconButton label="Export the channel list" icon={<Download size={16} />} onClick={e => openToolMenu(e, 'export')} aria-haspopup="menu" />}
      {!p.embedded && p.side !== 'beside' && <IconButton label="Save a snapshot (a frozen revision you can return to)" icon={<Save size={16} />} onClick={p.onSnapshot} />}
      <Button size="sm" icon={<Plus size={14} />} onClick={startAdd} aria-label="Add channel" title={p.repeaterSearch ? 'Find a repeater in your lists, or add a blank channel' : 'Adds a channel at 146.520 MHz to edit in the inspector'}><span className="hide-narrow">Add channel</span></Button>
      {p.radioBound && !p.embedded && <Button size="sm" variant="primary" icon={<ShieldCheck size={14} />} onClick={p.onPreviewWrite} title="Review every change before anything is written to the radio">Preview write…</Button>}
      {<IconButton label={inspector ? `Hide inspector${p.side === 'beside' ? '' : ' (⌘I)'}` : `Show inspector${p.side === 'beside' ? '' : ' (⌘I)'}`} icon={inspector ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />} pressed={inspector} onClick={toggleInspector} />}
    </div>

    {selCount > 0 && <div className="bulk-bar" role="toolbar" aria-label="Bulk edit">
      <strong>{selCount} selected</strong>
      <Button size="sm" variant="ghost" onClick={() => patchMany(selected, c => ({ ...c, txMHz: null }), `Made ${selCount} channel${selCount === 1 ? '' : 's'} receive-only.`)}>Make receive-only</Button>
      {(() => { const ham = profile.channels.filter(c => selected.has(c.id) && isAmateur(c.rxMHz) && c.txMHz === null).length; return ham > 0 && <Button size="sm" variant="ghost" title="Transmit on the receive frequency (simplex). Amateur frequencies only; you are responsible for your licence privileges."
        onClick={() => patchMany(selected, c => isAmateur(c.rxMHz) && c.txMHz === null ? { ...c, txMHz: c.rxMHz } : c, `${ham} amateur channel${ham === 1 ? '' : 's'} now transmit on the receive frequency (simplex).`)}>Transmit on receive</Button>; })()}
      <Select size="sm" value="" aria-label="Set mode for selected" style={{ width: 120 }} onChange={e => { const m = e.target.value as Mode; if (m) patchMany(selected, c => ({ ...c, mode: m }), `Set mode ${m} on ${selCount} channels.`); }}><option value="">Set mode…</option>{MODES.map(m => <option key={m}>{m}</option>)}</Select>
      <Select size="sm" value="" aria-label="Set receive tone for selected" style={{ width: 140 }} onChange={e => { const v = e.target.value; if (!v) return; patchMany(selected, c => { const n = { ...c }; if (v === 'none') delete n.rxSquelch; else n.rxSquelch = { type: 'ctcss', hz: Number(v) }; return n; }, `Updated the receive tone on ${selCount} channels.`); }}>
        <option value="">Set RX tone…</option><option value="none">No tone</option>{CTCSS_TONES.map(t => <option key={t} value={String(t)}>{t.toFixed(1)} Hz</option>)}</Select>
      <Button size="sm" variant="ghost" onClick={() => patchMany(selected, c => ({ ...c, scanSkip: true }), `Skipping ${selCount} channels when scanning.`)}>Skip in scan</Button>
      {p.copyTarget && <Button size="sm" variant="secondary" icon={<ArrowRight size={14} />} onClick={() => p.copyTarget!.onCopy(profile.channels.filter(c => selected.has(c.id)))}>Copy to “{p.copyTarget.name}”</Button>}
      <Button size="sm" variant="ghost" icon={<RadioIcon size={14} />} disabled={!p.onSendToRadio} title={p.onSendToRadio ? 'Add copies to one of your radio profiles, ready for the write preview' : 'Sending to a radio needs the desktop app'}
        onClick={() => p.onSendToRadio?.(profile.channels.filter(c => selected.has(c.id)))}>Send to radio…</Button>
      <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setConfirmDelete([...selected])}>Delete…</Button>
      <span className="spacer" />
      <IconButton label="Clear selection (Esc)" icon={<X size={15} />} onClick={() => setSelected(new Set())} />
    </div>}

    <div className="library-body">
      <div className={cx('table-wrap library-grid', dropping && 'is-drop')} ref={tableRef} tabIndex={0} onKeyDown={onKey} aria-label="Channels" role="region"
        onDragOver={e => { if (p.onDropChannels && isChannelDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropping(true); } }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false); }}
        onDrop={e => { setDropping(false); const d = readChannelDrag(e); if (d && d.from !== profile.id && p.onDropChannels) { e.preventDefault(); p.onDropChannels(d.channels); } }}>
        {profile.channels.length === 0 ? <EmptyState icon={<Database size={20} />} title="No channels yet" actions={<Button variant="primary" icon={<Plus size={14} />} onClick={startAdd}>{p.repeaterSearch ? 'Add a channel' : 'Add receive-only channel'}</Button>}>
          Read or import a radio on My radios, ask the assistant, or add a channel here.</EmptyState> :
        visible.length === 0 ? <EmptyState icon={<Filter size={20} />} title="No channels match" actions={<Button onClick={() => { setQ(''); setTxFilter('all'); setModeFilter(''); }}>Clear filters</Button>}>Nothing matches the current filters.</EmptyState> :
        <table className="table grid">
          <thead><tr>
            <th className="col-check"><input type="checkbox" aria-label="Select all visible channels" checked={allVisibleSelected} onChange={e => setSelected(e.target.checked ? new Set(visible.map(c => c.id)) : new Set())} /></th>
            <th className="num" style={{ width: 56 }}>Slot</th><th style={{ width: '26%', minWidth: 140 }}>Name</th><th style={{ minWidth: 112 }}>Receive</th><th>Transmit</th>
            <th style={{ minWidth: 84 }}>Mode</th><th className="col-txtone" style={{ minWidth: 104 }}>TX tone</th><th style={{ minWidth: 104 }}>RX tone</th><th className="col-skip" style={{ width: 52 }} title="Skip when scanning">Skip</th><th className="col-source" style={{ width: 84 }}>Source</th><th style={{ width: 36 }} aria-label="Issues" />
          </tr></thead>
          <tbody>
            {groups.map(g => [g.key && <tr key={`g-${g.key}`} className="group-row"><td colSpan={11}>{g.key}<span className="faint"> {g.rows.length}</span></td></tr>,
              ...g.rows.map(c => {
                const iss = issuesById.get(c.id) ?? [];
                const err = iss.some(i => i.level === 'error');
                return <tr key={c.id} id={`row-${c.id}`} className={cx(selected.has(c.id) && 'is-selected', focus === c.id && 'is-focused')}
                  onDoubleClick={e => { if (!(e.target as HTMLElement).closest('input, select, button')) { p.drawer?.onActivate(); showInspector(true); } }}
                  draggable={!!p.copyTarget} onDragStart={e => { if (p.copyTarget) startChannelDrag(e, profile.id, selected.has(c.id) ? profile.channels.filter(x => selected.has(x.id)) : [c]); }} onClick={e => onRowClick(e, c.id)} onMouseDown={e => { if (e.shiftKey) e.preventDefault(); /* no text selection on range-select */ }}
                  onContextMenu={e => { e.preventDefault(); if (!selected.has(c.id)) selectOnly(c.id); setMenu({ x: e.clientX, y: e.clientY, id: c.id }); }} aria-selected={selected.has(c.id)}>
                  <td className="col-check"><input type="checkbox" aria-label={`Select ${c.name}`} checked={selected.has(c.id)} onChange={() => toggle(c.id)} /></td>
                  <td className="num faint mono">{c.slot ?? '—'}</td>
                  <td><input className="cell-input" value={c.name} aria-label={`Channel ${c.id} name`} onChange={e => patch(c.id, { name: e.target.value })} /></td>
                  <td><FreqCell mhz={c.rxMHz} label={`${c.name} receive MHz`} onCommit={v => patch(c.id, withReceive(c, v))} /></td>
                  <td>{c.txMHz === null ? <Badge tone="green">RX only</Badge> : <span className="tx-cell"><Freq mhz={c.txMHz} unit={false} hzDigits={2} /><Badge tone="amber" title="Transmit settings are reviewed before any write">{offsetText(c)}</Badge></span>}</td>
                  <td><select className="select cell-select" value={c.mode} aria-label={`${c.name} mode`} onChange={e => patch(c.id, { mode: e.target.value as Mode })}>{MODES.map(m => <option key={m}>{m}</option>)}</select></td>
                  <td className="col-txtone"><ToneSelect value={c.txSquelch} label={`${c.name} transmit tone`} onChange={s => patch(c.id, { txSquelch: s })} /></td>
                  <td><ToneSelect value={c.rxSquelch} label={`${c.name} receive tone`} onChange={s => patch(c.id, { rxSquelch: s })} /></td>
                  <td className="col-skip"><input type="checkbox" aria-label={`${c.name} skip when scanning`} checked={!!c.scanSkip} onChange={e => patch(c.id, { scanSkip: e.target.checked || undefined })} /></td>
                  <td className="faint small col-source">{c.source}</td>
                  <td>{iss.length > 0 && <span className={cx('dot', err ? 'dot-coral' : 'dot-amber')} role="img" aria-label={iss.map(i => i.detail).join('; ')} title={iss.map(i => i.detail).join('\n')} />}
                    {fit?.problems.has(c.id) && <span className="fit-x" role="img" aria-label={`Won't fit: ${fit.problems.get(c.id)}`} title={`Won’t fit on this radio: ${fit.problems.get(c.id)}`}><CircleSlash size={13} /></span>}</td>
                </tr>;
              })])}
          </tbody>
          <tfoot><tr className="add-row-line"><td colSpan={11}><button type="button" className="add-line" onClick={startAdd}><Plus size={14} />{p.repeaterSearch ? 'Add a channel or find a repeater' : 'Add a receive-only channel'}</button></td></tr></tfoot>
        </table>}
        {!p.embedded && profile.channels.length > 0 && profile.channels.length < 12 && visible.length === profile.channels.length && <div className="sparse-hint">
          <p><strong>{profile.channels.length} channel{profile.channels.length === 1 ? '' : 's'} so far.</strong> Bring in a radio's memories or plan new ones; everything lands here for review.</p>
          <div className="row">
            {p.onNavigate && <Button size="sm" icon={<HardDriveDownload size={14} />} onClick={() => p.onNavigate!('Radios')}>Read or import a radio</Button>}
            {p.onNavigate && <Button size="sm" icon={<Sparkles size={14} />} onClick={() => p.onNavigate!('Assistant')}>Ask the assistant</Button>}
            <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={startAdd}>Add a channel</Button>
          </div>
        </div>}
      </div>

      {inspector && !p.drawer && <Resizer pane="after" value={inspectorW} onChange={setInspectorW} min={260} max={560} initial={320} label="Resize the inspector" />}
      {inspector && (() => { const aside = <aside className={cx('inspector library-inspector', p.drawer && 'is-shared')} aria-label={p.drawer ? `Channel details: ${profile.name}` : 'Channel inspector'} style={p.drawer ? undefined : { width: inspectorW }}
        onKeyDown={e => { if (p.drawer && e.key === 'Escape') { e.stopPropagation(); p.drawer.onClose(); } }}>
        {p.drawer && <div className="drawer-head"><span className="small muted grow">In “{profile.name}”</span><IconButton label="Hide details (Esc)" icon={<X size={15} />} onClick={p.drawer.onClose} /></div>}
        {selCount > 1 ? <MultiInspector channels={profile.channels.filter(c => selected.has(c.id))} onMakeRx={() => patchMany(selected, c => ({ ...c, txMHz: null }), `Made ${selCount} channels receive-only.`)} onClear={() => setSelected(new Set())} /> :
         focused ? <ChannelInspector key={focused.id} c={focused} issues={[...(issuesById.get(focused.id) ?? []), ...(fit?.problems.has(focused.id) ? [{ code: 'fit', level: 'warning' as const, detail: `Won’t fit on ${p.listBar?.modelLabel ?? 'this radio'}: ${fit.problems.get(focused.id)}.` }] : [])]} zone={zoneOf.get(focused.id)} patch={ch => patch(focused.id, ch)}
           onSetTransmit={() => p.onSetTransmit(focused)} onOpenDigital={p.onOpenDigital} onDuplicate={() => duplicate(focused.id)} onDelete={() => setConfirmDelete([focused.id])} /> :
         <EmptyState icon={<Database size={20} />} title="No channel selected">Select a row to see and edit every field.</EmptyState>}
        <div className="dock-space" aria-hidden="true" />
      </aside>;
      return p.drawer ? (p.drawer.container ? createPortal(aside, p.drawer.container) : null) : aside; })()}
    </div>

    <div className="page-foot">
      <span><strong className="tabular">{profile.channels.length}</strong> channels · <span className="tabular">{rxOnly}</span> receive-only · <span className="tabular">{profile.zones.length}</span> zones</span>
      {visible.length !== profile.channels.length && <span className="faint">{visible.length} shown</span>}
      <span className="spacer" />
      {errorCount > 0 ? <Badge tone="coral" dot title={DISCLAIMER}>{errorCount} error{errorCount === 1 ? '' : 's'}: fix before saving</Badge> : issueCount > 0 ? <Badge tone="amber" dot title={DISCLAIMER}>{issueCount} warning{issueCount === 1 ? '' : 's'}</Badge> : <Badge tone="green" dot title={DISCLAIMER}>Schema validation passed</Badge>}
      <span className="faint hide-narrow">Validation is not legal or hardware compatibility approval.</span>
    </div>

    {menu && <Menu label="Channel actions" at={menu} items={rowMenu(menu.id)} onClose={() => setMenu(null)} />}
    {toolMenu?.kind === 'group' && <Menu label="Group rows" at={toolMenu} onClose={() => setToolMenu(null)}
      items={(Object.keys(GROUP_LABEL) as Group[]).map(g => ({ label: GROUP_LABEL[g], icon: g === group ? <Check size={14} /> : <span style={{ width: 14 }} />, onSelect: () => setGroup(g) }))} />}
    {toolMenu?.kind === 'export' && <Menu label="Export" at={toolMenu} onClose={() => setToolMenu(null)}
      items={[{ label: 'Channel list as CSV', icon: <FileSpreadsheet size={14} />, onSelect: exportCsv }, { label: 'Whole profile as JSON', icon: <FileJson size={14} />, onSelect: p.onExport }]} />}
    {adding && p.repeaterSearch && <AddChannelDialog search={p.repeaterSearch} existing={profile.channels} onAdd={addFound} notify={p.notify}
      onBlank={() => { setAdding(false); addChannel(); }} onClose={() => setAdding(false)} />}
    {confirmDelete && <Dialog title={`Delete ${confirmDelete.length} channel${confirmDelete.length === 1 ? '' : 's'}?`} onClose={() => setConfirmDelete(null)}
      footer={<><Button onClick={() => setConfirmDelete(null)}>Cancel</Button><Button variant="danger" data-autofocus onClick={() => remove(confirmDelete)}>Delete</Button></>}>
      <p>This removes {confirmDelete.length === 1 ? `“${profile.channels.find(c => c.id === confirmDelete[0])?.name}”` : `${confirmDelete.length} channels`} from this profile. You can undo it with ⌘Z.</p>
      {p.radioBound && <Callout tone="amber">This profile belongs to a radio. A deleted channel becomes an erased memory in the next write preview, which you review before anything is written.</Callout>}
    </Dialog>}
  </div>;
}

/** Frequency cell: an instrument readout that turns into an input on click or Enter. */
function FreqCell({ mhz, onCommit, label }: { mhz: number; onCommit: (v: number) => void; label: string }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const bad = editing && !(Number(text) > 0 && Number(text) <= 6000);
  if (!editing) return <button type="button" className="freq-cell" aria-label={`${label}: ${mhz.toFixed(5)}. Press Enter to edit`} onClick={() => { setText(mhz.toFixed(5)); setEditing(true); }}><Freq mhz={mhz} unit={false} hzDigits={2} /></button>;
  const done = (save: boolean) => { if (save && !bad && Number(text) !== mhz) onCommit(Math.round(Number(text) * 1e6) / 1e6); setEditing(false); };
  return <input className={cx('cell-input mono', bad && 'is-invalid')} autoFocus value={text} aria-label={label} aria-invalid={bad} inputMode="decimal"
    onChange={e => setText(e.target.value)} onBlur={() => done(true)} onKeyDown={e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); }} />;
}

function ToneSelect({ value, onChange, label }: { value: Squelch | undefined; onChange: (s: Squelch | undefined) => void; label: string }) {
  return <select className="select cell-select" value={toneValue(value)} aria-label={label} onChange={e => onChange(toneFrom(e.target.value, value))}>
    <option value="">none</option>{value?.type === 'dcs' && <option value="dcs">{describeSquelch(value)}</option>}
    {CTCSS_TONES.map(t => <option key={t} value={String(t)}>{t.toFixed(1)} Hz</option>)}
  </select>;
}

function ChannelInspector({ c, issues, zone, patch, onSetTransmit, onOpenDigital, onDuplicate, onDelete }: {
  c: Channel; issues: ValidationIssue[]; zone?: string; patch: (ch: Partial<Channel>) => void; onSetTransmit: () => void; onOpenDigital: () => void; onDuplicate: () => void; onDelete: () => void;
}) {
  const [rx, setRx] = useState(c.rxMHz.toFixed(5));
  useEffect(() => setRx(c.rxMHz.toFixed(5)), [c.rxMHz]);
  const rxBad = !(Number(rx) > 0 && Number(rx) <= 6000);
  const digital = c.mode === 'DMR' || c.colorCode !== undefined || c.contactId || c.groupListId;
  return <>
    <div className="inspector-head"><span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name || 'Unnamed channel'}</span>
      <IconButton label="Duplicate channel" icon={<Copy size={14} />} onClick={onDuplicate} /><IconButton label="Delete channel" icon={<Trash2 size={14} />} onClick={onDelete} /></div>
    <div className="inspector-readout"><Freq mhz={c.rxMHz} size="lg" /><span className="faint small">{c.txMHz === null ? 'Receive only' : `Transmits on ${c.txMHz.toFixed(5)} MHz (${offsetText(c)})`}</span></div>
    {issues.length > 0 && <div className="inspector-body" style={{ paddingTop: 10 }}>{issues.map((i, n) => <Callout key={n} tone={i.level === 'error' ? 'coral' : 'amber'}>{i.detail}</Callout>)}</div>}
    <InspectorSection title="Channel">
      <Field label="Name" htmlFor="insp-name"><Input id="insp-name" value={c.name} onChange={e => patch({ name: e.target.value })} /></Field>
    </InspectorSection>
    <InspectorSection title="Frequencies">
      <Field label="Receive" htmlFor="insp-rx" error={rxBad ? 'Enter a frequency between 0.0001 and 6000 MHz' : undefined}>
        <div className="input-group"><Input id="insp-rx" className="mono" value={rx} inputMode="decimal" aria-invalid={rxBad}
          onChange={e => setRx(e.target.value)} onBlur={() => { if (!rxBad && Number(rx) !== c.rxMHz) patch(withReceive(c, Math.round(Number(rx) * 1e6) / 1e6)); }}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} /><span className="input-suffix">MHz</span></div>
      </Field>
      <Field label="Transmit">
        {c.txMHz === null
          ? <div className="row"><Badge tone="green">Receive only</Badge><span className="spacer" /><Button size="sm" onClick={onSetTransmit}>Set transmit frequency…</Button></div>
          : <div className="row" style={{ flexWrap: "wrap" }}><Freq mhz={c.txMHz} /><Badge tone="amber">review</Badge><span className="grow" /><Button size="sm" onClick={() => patch({ txMHz: null })}>Make receive-only</Button></div>}
      </Field>
      <p className="faint small" style={{ lineHeight: 1.5 }}>New channels on amateur frequencies transmit too: on the same frequency (simplex), or on a repeater's listed input. Non-amateur channels stay receive-only. You're responsible for your licence privileges; every transmit channel is listed in the write preview, and reaches a radio only through a write plan you approve.</p>
    </InspectorSection>
    <InspectorSection title="Mode and signalling">
      <Field label="Mode"><Select value={c.mode} onChange={e => patch({ mode: e.target.value as Mode })} aria-label="Mode">{MODES.map(m => <option key={m}>{m}</option>)}</Select></Field>
      <div className="two-up">
        <Field label="TX tone"><ToneSelect value={c.txSquelch} label="Transmit tone" onChange={s => patch({ txSquelch: s })} /></Field>
        <Field label="RX tone"><ToneSelect value={c.rxSquelch} label="Receive tone" onChange={s => patch({ rxSquelch: s })} /></Field>
      </div>
      <Checkbox label="Skip when scanning" checked={!!c.scanSkip} onChange={e => patch({ scanSkip: e.target.checked || undefined })} />
    </InspectorSection>
    <InspectorSection title="Details">
      <dl className="kv"><dt>Memory slot</dt><dd className="mono">{c.slot ?? '—'}</dd><dt>Zone</dt><dd>{zone ?? '—'}</dd><dt>Source</dt><dd>{c.source}</dd><dt>Internal ID</dt><dd className="mono faint">{c.id}</dd></dl>
    </InspectorSection>
    {digital && <InspectorSection title="Digital (DMR)">
      <dl className="kv"><dt>Colour code</dt><dd>{c.colorCode ?? '—'}</dd><dt>Time slot</dt><dd>{c.timeSlot ? `TS${c.timeSlot}` : '—'}</dd><dt>Contact</dt><dd>{c.contactId ?? '—'}</dd><dt>RX group</dt><dd>{c.groupListId ?? '—'}</dd><dt>Admit</dt><dd>{c.admit ?? '—'}</dd></dl>
      <Button size="sm" onClick={onOpenDigital}>Edit in Digital studio</Button>
    </InspectorSection>}
  </>;
}

function MultiInspector({ channels, onMakeRx, onClear }: { channels: Channel[]; onMakeRx: () => void; onClear: () => void }) {
  const tx = channels.filter(c => c.txMHz !== null).length;
  const modes = [...new Set(channels.map(c => c.mode))];
  const lo = Math.min(...channels.map(c => c.rxMHz)), hi = Math.max(...channels.map(c => c.rxMHz));
  return <>
    <div className="inspector-head"><span className="grow">{channels.length} channels selected</span><IconButton label="Clear selection (Esc)" icon={<X size={15} />} onClick={onClear} /></div>
    <div className="inspector-body" style={{ paddingTop: 14 }}>
      <dl className="kv">
        <dt>Receive range</dt><dd><Freq mhz={lo} unit={false} hzDigits={0} /> – <Freq mhz={hi} hzDigits={0} /></dd>
        <dt>Modes</dt><dd>{modes.join(', ')}</dd>
        <dt>Transmit</dt><dd>{tx === 0 ? 'All receive-only' : `${tx} with a transmit frequency`}</dd>
      </dl>
      <p className="muted small">The bulk bar above the grid sets the mode, receive tone or scan skip for all of them at once.</p>
      <Button onClick={onMakeRx} disabled={tx === 0}>Make all receive-only</Button>
    </div>
  </>;
}
