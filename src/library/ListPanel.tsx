/**
 * A second channel list beside the main one in the Channel library. It shows the list's
 * channels, how they fit its radio, and lets the user copy channels in either direction
 * (buttons, or drag rows between the two), add channels, remove channels, or make it the main
 * list. Edits are saved straight away as new revisions of that list.
 */
import { useState } from 'react';
import type { DragEvent } from 'react';
import { ArrowLeft, ArrowLeftRight, ChevronDown, CircleSlash, CloudSun, Plus, Trash2, X } from 'lucide-react';
import type { Channel, RadioProfile } from '../domain/types';
import type { FitReport } from '../domain/fit';
import { weatherAt } from '../domain/weather';
import type { ProfileSummary } from '../services/radio';
import { Badge, Button, EmptyState, Freq, IconButton, Menu, cx, type MenuItem } from '../ui/kit';

/** Drag payload between the two lists: the channels themselves and the list they came from. */
export const CHANNEL_DRAG = 'application/x-squawk-channels';
export function startChannelDrag(e: DragEvent, from: string, channels: Channel[]) {
  e.dataTransfer.setData(CHANNEL_DRAG, JSON.stringify({ from, channels }));
  e.dataTransfer.effectAllowed = 'copy';
}
export function readChannelDrag(e: DragEvent): { from: string; channels: Channel[] } | null {
  try {
    const v = JSON.parse(e.dataTransfer.getData(CHANNEL_DRAG)) as { from?: unknown; channels?: unknown };
    return typeof v.from === 'string' && Array.isArray(v.channels) ? { from: v.from, channels: v.channels as Channel[] } : null;
  } catch { return null; }
}
export const isChannelDrag = (e: DragEvent) => e.dataTransfer.types.includes(CHANNEL_DRAG);

export function ListPanel({ profile, lists, mainName, modelLabel, fit, onSwitch, onClose, onMakeMain, onCopyToMain, onRemove, onDrop, onAdd }: {
  profile: RadioProfile;
  /** Lists it could show instead (not the main one). */
  lists: ProfileSummary[];
  mainName: string;
  modelLabel: string | null;
  fit: FitReport | 'loading' | 'unknown' | null;
  onSwitch: (id: string) => void;
  onClose: () => void;
  onMakeMain: () => void;
  onCopyToMain: (channels: Channel[]) => void;
  onRemove: (ids: string[]) => void;
  /** Channels dropped here from the main list. */
  onDrop: (channels: Channel[]) => void;
  onAdd?: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [over, setOver] = useState(false);
  const report = typeof fit === 'object' && fit ? fit : null;
  const chosen = profile.channels.filter(c => selected.has(c.id));
  const toggle = (id: string) => setSelected(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const items: MenuItem[] = lists.map(l => ({ label: `${l.name} · ${l.channelCount ?? 0} channels`, onSelect: () => { setSelected(new Set()); onSwitch(l.id); } }));

  return <aside className={cx('list-panel', over && 'is-drop')} aria-label={`List beside: ${profile.name}`}
    onDragOver={e => { if (isChannelDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true); } }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
    onDrop={e => { setOver(false); const d = readChannelDrag(e); if (d && d.from !== profile.id) { e.preventDefault(); onDrop(d.channels); } }}>
    <header className="list-panel-head">
      <div className="grow" style={{ minWidth: 0 }}>
        <button type="button" className="list-panel-title" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); }} disabled={!lists.length} aria-haspopup="menu" title="Show another list here">
          <span>{profile.name}</span>{lists.length > 0 && <ChevronDown size={13} />}</button>
        <div className="small muted list-panel-sub">
          {modelLabel ? `for ${modelLabel}` : 'No particular radio'}
          {report && <> · {report.used} of {report.capacity} memories</>}
          {report && report.problems.size > 0 && <> · <span className="warn-text">{report.problems.size} won’t fit</span></>}
          {report && report.problems.size === 0 && report.used > 0 && <> · all fit</>}
          {fit === 'loading' && <> · checking limits…</>}
        </div>
      </div>
      {onAdd && <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={onAdd}>Add channel</Button>}
      <Button size="sm" variant="ghost" icon={<ArrowLeftRight size={14} />} onClick={onMakeMain} title={`Edit “${profile.name}” in the main grid, with “${mainName}” beside it`}>Make main</Button>
      <IconButton label="Close the side list" icon={<X size={16} />} onClick={onClose} />
    </header>

    {chosen.length > 0 && <div className="list-panel-bulk" role="toolbar" aria-label="Selected in the side list">
      <strong className="small">{chosen.length} selected</strong>
      <Button size="sm" variant="secondary" icon={<ArrowLeft size={14} />} onClick={() => { onCopyToMain(chosen); setSelected(new Set()); }}>Copy to “{mainName}”</Button>
      <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => { onRemove([...selected]); setSelected(new Set()); }}>Remove</Button>
      <span className="spacer" /><IconButton label="Clear selection" icon={<X size={14} />} onClick={() => setSelected(new Set())} />
    </div>}

    <div className="list-panel-body">
      {profile.channels.length === 0
        ? <EmptyState icon={<Plus size={20} />} title="Empty list">Drag channels here from “{mainName}”, select them and choose Copy to “{profile.name}”, or use Add channel.</EmptyState>
        : <ul className="list-panel-rows" aria-label={`Channels in ${profile.name}`}>{profile.channels.map(c => {
          const problem = report?.problems.get(c.id);
          return <li key={c.id} className={cx('list-panel-row', selected.has(c.id) && 'is-selected')} draggable
            onDragStart={e => startChannelDrag(e, profile.id, selected.has(c.id) ? chosen : [c])}>
            <input type="checkbox" aria-label={`Select ${c.name}`} checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
            <span className="grow list-panel-name" title={c.name}>{c.name}</span>
            {weatherAt(c.rxMHz * 1e6) && <Badge tone="weather"><CloudSun size={11} aria-hidden="true" />Weather</Badge>}
            {problem && <span className="fit-x" role="img" aria-label={`Won't fit: ${problem}`} title={`Won’t fit on this radio: ${problem}`}><CircleSlash size={13} /></span>}
            <span className="faint small list-panel-mode">{c.mode}{c.rxSquelch?.type === 'ctcss' ? ` · ${c.rxSquelch.hz}` : ''}</span>
            <Freq mhz={c.rxMHz} size="sm" hzDigits={0} />
          </li>;
        })}</ul>}
      <p className="faint small list-panel-hint">Drag rows between the two lists to copy them. Copies keep their own settings; memory numbers and links to contacts are not copied.</p>
    </div>
    {menu && <Menu label="Show another list" at={menu} items={items} onClose={() => setMenu(null)} />}
  </aside>;
}
