/**
 * The bar above the Channel library: which list is open (and a switcher), its name (click to
 * rename), the radio it is for and how well it fits, New list, and Send list to a radio.
 */
import { useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { ArrowLeftRight, Check, ChevronDown, Columns2, ListPlus, Pencil, Radio as RadioIcon, Send, Share2, UsersRound, X } from 'lucide-react';
import type { ProfileSummary } from '../services/radio';
import type { FitReport } from '../domain/fit';
import { Badge, Button, IconButton, Input, Menu, type MenuItem } from '../ui/kit';

export interface ListBarProps {
  name: string;
  currentId: string;
  /** Lists to switch between (profiles not tied to a radio), newest first. */
  lists: ProfileSummary[];
  /** The open profile was read from a radio (its model is fixed). */
  radioBound: boolean;
  /** Display name of the radio the list is for, or null. */
  modelLabel: string | null;
  /** Fit against that radio: a report, 'loading', or 'unknown' (no limits known). */
  fit: FitReport | 'loading' | 'unknown' | null;
  onSwitch: (id: string) => void;
  /** New list (the main list's bar only). */
  onNew?: () => void;
  /** New radio team plan (the main list's bar only). */
  onNewTeam?: () => void;
  /** Share this list with a team: channel card and CHIRP files. */
  onShare?: () => void;
  onRename: (name: string) => void;
  /** Choose the radio model (lists only). */
  onChooseModel?: () => void;
  onSendList?: () => void;
  /** Show another list beside this one (absent while one is shown). */
  onSideBySide?: () => void;
  /** The list beside: swap it into the main grid, or close it. */
  onMakeMain?: () => void;
  onClose?: () => void;
  onShowWontFit: () => void;
}

export function ListBar(p: ListBarProps) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const open = (e: ReactMouseEvent<HTMLButtonElement>) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); };
  const save = () => {
    const v = editing?.trim() ?? '';
    if (v && v !== p.name && v.length <= 70) p.onRename(v);
    setEditing(null);
  };
  const items: MenuItem[] = [
    ...p.lists.map(l => ({ label: `${l.name} · ${l.channelCount ?? 0} channel${l.channelCount === 1 ? '' : 's'}`, icon: l.id === p.currentId ? <Check size={14} /> : <span style={{ width: 14 }} />, onSelect: () => { if (l.id !== p.currentId) p.onSwitch(l.id); } })),
    ...(p.onNew ? ['separator' as const, { label: 'New list…', icon: <ListPlus size={14} />, onSelect: p.onNew }] : []),
    ...(p.onNewTeam ? [{ label: 'New radio team plan…', icon: <UsersRound size={14} />, onSelect: p.onNewTeam }] : []),
  ];
  const fit = typeof p.fit === 'object' && p.fit ? p.fit : null;
  const wontFit = fit?.problems.size ?? 0;

  return <div className="list-bar" role="region" aria-label="Channel list">
    <Button size="sm" variant="ghost" className="list-switch" onClick={open} aria-haspopup="menu" title="Switch to another channel list"><span className="small muted">List</span><ChevronDown size={13} /></Button>
    {editing === null
      ? <button type="button" className="list-name" onClick={() => setEditing(p.name)} title="Rename this list"><span>{p.name}</span><Pencil size={12} aria-hidden="true" /></button>
      : <Input size="sm" className="list-name-input" autoFocus aria-label="List name" maxLength={70} value={editing} onChange={e => setEditing(e.target.value)}
          onBlur={save} onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(null); }} />}
    <span className="list-model">
      {p.modelLabel
        ? p.radioBound ? <span className="small muted"><RadioIcon size={12} aria-hidden="true" /> Read from {p.modelLabel}</span>
          : <Button size="sm" variant="link" onClick={p.onChooseModel} title="Change the radio this list is for">for {p.modelLabel}</Button>
        : !p.radioBound && p.onChooseModel && <Button size="sm" variant="link" onClick={p.onChooseModel} title="Squawk then checks every channel fits that radio">Choose a radio</Button>}
      {fit && <span className="small muted">{fit.used} of {fit.capacity} memories</span>}
      {fit && wontFit > 0 && <button type="button" className="fit-flag" onClick={p.onShowWontFit} title="Show the channels this radio can't hold"><Badge tone="amber">{wontFit} won’t fit</Badge></button>}
      {fit && wontFit === 0 && fit.used > 0 && <Badge tone="green">All fit</Badge>}
      {p.fit === 'loading' && <span className="small faint">Checking the radio’s limits…</span>}
      {p.fit === 'unknown' && p.modelLabel && <span className="small faint" title="The radio's driver does not report its limits (or the CHIRP driver is not set up)">limits unknown</span>}
    </span>
    <span className="spacer" />
    {p.onSideBySide && <Button size="sm" variant="ghost" icon={<Columns2 size={14} />} onClick={p.onSideBySide} title="Show another list beside this one, to copy channels between them">Side by side</Button>}
    {p.onNew && <Button size="sm" variant="ghost" icon={<ListPlus size={14} />} onClick={p.onNew}>New list</Button>}
    {p.onNewTeam && <Button size="sm" variant="ghost" icon={<UsersRound size={14} />} onClick={p.onNewTeam} title="One channel list, with fixed channel numbers, for every radio on a team">Team plan</Button>}
    {p.onShare && <Button size="sm" variant="ghost" icon={<Share2 size={14} />} onClick={p.onShare} title="A printable channel card, and a CHIRP file for each radio model on the team">Share with team…</Button>}
    {p.onSendList && !p.radioBound && <Button size="sm" variant="ghost" icon={<Send size={14} />} onClick={p.onSendList} title="Copy this list's channels into one of your radios, ready for the write preview">Send to a radio…</Button>}
    {p.onMakeMain && <Button size="sm" variant="ghost" icon={<ArrowLeftRight size={14} />} onClick={p.onMakeMain} title="Swap the two lists">Make main</Button>}
    {p.onClose && <IconButton label="Close the list beside" icon={<X size={16} />} onClick={p.onClose} />}
    {menu && <Menu label="Channel lists" at={menu} items={items} onClose={() => setMenu(null)} />}
  </div>;
}
