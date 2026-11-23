/**
 * The workstation shell: compact sidebar, top bar with the command palette, work area,
 * optional inspector, and one status bar that carries the app-wide safety state (it
 * replaces the repeated preview banners). Pages render inside `children`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Activity, Command, Cpu, Database, History, LayoutDashboard, MessagesSquare, Moon, PanelLeftClose, PanelLeftOpen, Radio, RadioTower, Settings, ShieldCheck, Sparkles, Sun, SunMoon } from 'lucide-react';
import { Dialog, IconButton, Kbd, useToasts, cx } from '../ui/kit';
import type { ThemeChoice } from '../ui/theme';

export type Page = 'Overview' | 'Radios' | 'Library' | 'Digital' | 'Messages' | 'Signal Lab' | 'Assistant' | 'Compatibility' | 'Settings';
export const NAV: { section: string; items: { id: Page; label: string; icon: typeof Radio; key: string }[] }[] = [
  { section: 'Workspace', items: [
    { id: 'Overview', label: 'Overview', icon: LayoutDashboard, key: '1' },
    { id: 'Radios', label: 'My radios', icon: Radio, key: '2' },
    { id: 'Library', label: 'Channel library', icon: Database, key: '3' },
    { id: 'Digital', label: 'Digital studio', icon: RadioTower, key: '4' },
    { id: 'Messages', label: 'Messages', icon: MessagesSquare, key: '5' },
  ] },
  { section: 'Tools', items: [
    { id: 'Signal Lab', label: 'Signal lab', icon: Activity, key: '6' },
    { id: 'Assistant', label: 'Assistant', icon: Sparkles, key: '7' },
    { id: 'Compatibility', label: 'Compatibility', icon: Cpu, key: '8' },
  ] },
];
export const PAGE_TITLE: Record<Page, string> = { Overview: 'Overview', Radios: 'My radios', Library: 'Channel library', Digital: 'Digital studio', Messages: 'Messages', 'Signal Lab': 'Signal lab', Assistant: 'Squawk assistant', Compatibility: 'Compatibility', Settings: 'Settings' };

export interface Command { id: string; label: string; group: string; shortcut?: string; run: () => void }
export interface StatusItem { id: string; label: ReactNode; title?: string; onClick?: () => void; tone?: 'ok' | 'warn' | 'danger' | 'muted' }

const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

export function Shell({ page, onNavigate, context, actions, children, inspector, status, policy, commands, theme, onTheme, profileChip, brand }: {
  page: Page; onNavigate: (p: Page) => void; context?: ReactNode; actions?: ReactNode; children: ReactNode; inspector?: ReactNode; brand: { lockup: string; mark: string };
  status: StatusItem[]; policy: StatusItem; commands: Command[]; theme: ThemeChoice; onTheme: (t: ThemeChoice) => void; profileChip?: { name: string; sub: string; onClick: () => void };
}) {
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('squawk.sidebar') === 'collapsed'; } catch { return false; } });
  const [palette, setPalette] = useState(false);
  const [activity, setActivity] = useState(false);
  const { history } = useToasts();
  useEffect(() => { try { localStorage.setItem('squawk.sidebar', collapsed ? 'collapsed' : 'open'); } catch { /* convenience only */ } }, [collapsed]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(p => !p); return; }
      if (meta && !e.shiftKey && !e.altKey && /^[1-7]$/.test(e.key)) {
        const item = NAV.flatMap(g => g.items).find(i => i.key === e.key);
        if (item) { e.preventDefault(); onNavigate(item.id); }
      }
      if (meta && e.key === ',') { e.preventDefault(); onNavigate('Settings'); }
      if (meta && e.key === '\\') { e.preventDefault(); setCollapsed(c => !c); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onNavigate]);
  const nextTheme: Record<ThemeChoice, ThemeChoice> = { system: 'light', light: 'dark', dark: 'system' };
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : SunMoon;

  return <div className={cx('shell', collapsed && 'is-collapsed')}>
    <aside className="sidebar" aria-label="Squawk">
      <div className="brand">{collapsed ? <img src={brand.mark} alt="Squawk" style={{ height: 28 }} /> : <img src={brand.lockup} alt="Squawk" />}</div>
      <nav className="nav" aria-label="Primary navigation">
        {NAV.map(g => <div className="nav-group" key={g.section}>
          <div className="nav-label">{g.section}</div>
          {g.items.map(it => { const I = it.icon; return <button key={it.id} className="nav-item" aria-current={page === it.id ? 'page' : undefined} onClick={() => onNavigate(it.id)} title={collapsed ? it.label : undefined}>
            <I size={16} /><span>{it.label}</span><Kbd>{mod}{it.key}</Kbd>
          </button>; })}
        </div>)}
      </nav>
      <div className="sidebar-foot">
        {profileChip && <button className="profile-chip" onClick={profileChip.onClick} title="Open in the channel library">
          <Database size={15} /><div className="grow"><div className="pc-name">{profileChip.name}</div><div className="pc-sub">{profileChip.sub}</div></div>
        </button>}
        <button className="nav-item" aria-current={page === 'Settings' ? 'page' : undefined} onClick={() => onNavigate('Settings')}><Settings size={16} /><span>Settings</span><Kbd>{mod},</Kbd></button>
      </div>
    </aside>

    <div className="main">
      <header className="topbar">
        <IconButton label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} icon={collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />} onClick={() => setCollapsed(c => !c)} />
        <div className="topbar-title grow"><h1>{PAGE_TITLE[page]}</h1>{context && <span className="context">{context}</span>}</div>
        <div className="topbar-actions">{actions}</div>
        <button className="palette-trigger" onClick={() => setPalette(true)} aria-label="Open command palette"><Command size={13} /><span>Search and commands</span><Kbd>{mod}K</Kbd></button>
        <IconButton label={`Theme: ${theme} (switch to ${nextTheme[theme]})`} icon={<ThemeIcon size={16} />} onClick={() => onTheme(nextTheme[theme])} />
      </header>
      <div className="workspace">
        <main className="work" id="main">{children}</main>
        {inspector}
      </div>
    </div>

    <footer className="statusbar" aria-label="Status">
      <button className="sb-item sb-policy" title={policy.title} onClick={policy.onClick}><ShieldCheck size={12} />{policy.label}</button>
      {status.map(s => <span key={s.id} style={{ display: 'contents' }}><span className="sb-sep" />{s.onClick
        ? <button className="sb-item" title={s.title} onClick={s.onClick}>{s.label}</button>
        : <span className="sb-item" title={s.title}>{s.label}</span>}</span>)}
      <div className="sb-right">
        <button className="sb-item" onClick={() => setActivity(a => !a)} aria-expanded={activity} title="Recent messages"><History size={12} />{history[0] ? <span style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis' }}>{history[0].text}</span> : 'No activity yet'}</button>
      </div>
    </footer>
    {activity && <ActivityPopover onClose={() => setActivity(false)} />}
    {palette && <CommandPalette commands={commands} onClose={() => setPalette(false)} />}
  </div>;
}

function ActivityPopover({ onClose }: { onClose: () => void }) {
  const { history } = useToasts();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    setTimeout(() => window.addEventListener('mousedown', close), 0);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', key); };
  }, [onClose]);
  return <div className="activity-pop" ref={ref} role="dialog" aria-label="Recent messages">
    <div className="pane-head"><h2 className="pane-title grow">This session</h2></div>
    {history.length === 0 && <p className="faint" style={{ padding: 12 }}>Messages from reads, saves and other operations appear here.</p>}
    {history.map(h => <div className="list-row" key={h.id}><span className={cx('dot', h.kind === 'error' ? 'dot-coral' : h.kind === 'success' ? 'dot-green' : 'dot-teal')} style={{ marginTop: 5 }} />
      <div className="grow">{h.text}<div className="sub">{h.at.toLocaleTimeString()}</div></div></div>)}
  </div>;
}

function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return commands.filter(c => words.every(w => `${c.group} ${c.label}`.toLowerCase().includes(w)));
  }, [q, commands]);
  useEffect(() => setCursor(0), [q]);
  const run = (c: Command | undefined) => { if (!c) return; onClose(); setTimeout(c.run, 0); };
  let group = '';
  return <Dialog title="Commands" onClose={onClose} width={600}>
    <input className="palette-input" autoFocus placeholder="Type a command or page…" value={q} onChange={e => setQ(e.target.value)} aria-label="Command"
      role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={list[cursor] ? `cmd-${list[cursor].id}` : undefined}
      style={{ margin: '-14px -16px 0', width: 'calc(100% + 32px)' }}
      onKeyDown={e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(c => Math.min(list.length - 1, c + 1)); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(c => Math.max(0, c - 1)); }
        if (e.key === 'Enter') { e.preventDefault(); run(list[cursor]); }
      }} />
    <div className="listbox" role="listbox" id="palette-list" aria-label="Commands" style={{ maxHeight: '50vh', margin: '0 -12px' }}>
      {list.length === 0 && <p className="faint" style={{ padding: 12 }}>No command matches “{q}”.</p>}
      {list.map((c, i) => {
        const head = c.group !== group ? (group = c.group, <div className="option-group" key={`g-${c.group}`}>{c.group}</div>) : null;
        return [head, <button key={c.id} id={`cmd-${c.id}`} type="button" role="option" className="option" aria-selected={i === cursor} tabIndex={-1} onMouseMove={() => setCursor(i)} onClick={() => run(c)}>
          <span>{c.label}</span>{c.shortcut && <span className="opt-meta"><Kbd>{c.shortcut}</Kbd></span>}
        </button>];
      })}
    </div>
  </Dialog>;
}

export const shortcut = (k: string) => `${mod}${k}`;
