import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Activity, ArrowRight, BookOpen, Check,
  CircleAlert, CodeXml, Cpu, Database, Download, FileClock, GitBranch,
  Headphones, LayoutDashboard, LockKeyhole, Plus, Radio,
  RadioTower, RotateCcw, Save, Search, Send, Settings, ShieldCheck,
  SlidersHorizontal, Sparkles, TerminalSquare, Usb, Waves, X,
} from 'lucide-react';
import { DEMO_PROFILE, RADIO_REFERENCES } from './domain/fixtures';
import { applyPlan, makeDemoPlan } from './domain/agent';
import type { AgentPlan, Channel, Mode, RadioProfile, Squelch } from './domain/types';
import { MODES } from './domain/types';
import { CTCSS_TONES, describeSquelch } from './domain/standards';
import { validateProfile } from './domain/validation';
import { exportProfile } from './services/storage';
import { createRepository, isNativeShell, tauriInvoke, type ProfileRepository, type SaveStatus, type StorageInfo } from './services/repository';
import { RadioClient } from './services/radio';
import { RadiosPage } from './radio/RadiosPage';
import { TxDialog } from './radio/TxDialog';
import { describeError } from './domain/adapterErrors';
import { INTEGRATIONS } from './services/integrations';

const nav = [
  { section: 'WORKSPACE', items: [
    { id: 'Overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'Radios', label: 'My radios', icon: Radio },
    { id: 'Library', label: 'Channel library', icon: Database },
    { id: 'Digital', label: 'Digital studio', icon: RadioTower },
  ] },
  { section: 'TOOLS', items: [
    { id: 'Signal Lab', label: 'Signal lab', icon: Activity },
    { id: 'Assistant', label: 'Squawk assistant', icon: Sparkles },
    { id: 'Compatibility', label: 'Compatibility', icon: Cpu },
  ] },
  { section: 'SYSTEM', items: [
    { id: 'Settings', label: 'Settings', icon: Settings },
  ] },
] as const;
type Page = 'Overview' | 'Radios' | 'Library' | 'Digital' | 'Signal Lab' | 'Assistant' | 'Compatibility' | 'Settings';

type NativeStatus = { app: string; version?: string; storage?: string; hardwareWritesEnabled: boolean; driverBackendsConnected: boolean; message: string };
const formatFreq = (f: number) => `${f.toFixed(4)} MHz`;
const mkId = () => `sq-${Math.random().toString(36).slice(2, 10)}`;

function Pill({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'teal' | 'green' | 'amber' | 'red' }) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}
function EmptyState({ title, description }: { title: string; description: string }) {
  return <div className="empty"><Radio size={25} /><strong>{title}</strong><p>{description}</p></div>;
}
function SectionHeader({ kicker, title, description, action }: { kicker?: string; title: string; description?: string; action?: ReactNode }) {
  return <div className="section-heading"><div>{kicker && <div className="eyebrow">{kicker}</div>}<h2>{title}</h2>{description && <p>{description}</p>}</div>{action && <div className="section-action">{action}</div>}</div>;
}

export default function App() {
  const [page, setPage] = useState<Page>('Overview');
  const [profile, setProfile] = useState<RadioProfile>(() => structuredClone(DEMO_PROFILE));
  const [backupCount, setBackupCount] = useState(0);
  const [repo, setRepo] = useState<ProfileRepository | null>(null);
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus | null>(null);
  const [radioClient, setRadioClient] = useState<RadioClient | null>(null);
  const [txChannel, setTxChannel] = useState<Channel | null>(null);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [agentText, setAgentText] = useState('');
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  const [newZone, setNewZone] = useState('');
  const [newContact, setNewContact] = useState('');
  const [newDmrId, setNewDmrId] = useState('');
  const [sdrFrequency, setSdrFrequency] = useState('145.5000');
  const [nativeStatus, setNativeStatus] = useState<NativeStatus | null>(null);
  const issues = useMemo(() => validateProfile(profile), [profile]);
  /** Identical findings (same code and text) are shown once with a count. */
  const groupedIssues = useMemo(() => {
    const m = new Map<string, { detail: string; level: 'error' | 'warning'; count: number }>();
    for (const i of issues) { const k = `${i.level}|${i.code}|${i.detail}`; const g = m.get(k); if (g) g.count++; else m.set(k, { detail: i.detail, level: i.level, count: 1 }); }
    return [...m.values()].sort((x, y) => (x.level === y.level ? 0 : x.level === 'error' ? -1 : 1));
  }, [issues]);

  const native = repo?.backend === 'native-sqlite';
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await createRepository();
        if (isNativeShell()) setRadioClient(new RadioClient(await tauriInvoke()));
        const loaded = await r.load();
        if (!live) return;
        setProfile(loaded.profile);
        setRepo(r);
        if (loaded.notice) setNotice(loaded.notice);
        r.info().then(setStorageInfo).catch(() => setStorageInfo(null));
        r.listSnapshots().then(list => setBackupCount(list.length)).catch(() => undefined);
      } catch (error) {
        if (live) setNotice(`Storage unavailable: ${describeError(error)}`);
      }
    })();
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!repo) return;
    const timer = setTimeout(() => { repo.save(profile).then(setSaveStatus); }, repo.backend === 'native-sqlite' ? 400 : 0);
    return () => clearTimeout(timer);
  }, [profile, repo]);
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    import('@tauri-apps/api/core').then(({ invoke }) => invoke<NativeStatus>('native_status')).then(setNativeStatus).catch(() => setNativeStatus(null));
  }, []);
  function changeProfile(next: RadioProfile, message: string) { setProfile(next); setNotice(message); }
  async function createBackup() {
    if (!repo) return;
    try {
      const meta = await repo.snapshot(profile);
      setBackupCount((await repo.listSnapshots()).length);
      setNotice(meta.sha256
        ? `Revision ${meta.revision} frozen in the local SQLite database (SHA-256 ${meta.sha256.slice(0, 12)}…). This is not a radio EEPROM backup.`
        : 'Local profile snapshot saved in this browser. This is not a radio EEPROM backup.');
    } catch (error) { setNotice(`Snapshot not saved: ${describeError(error)}`); }
  }
  function addRxChannel(frequency = 146.52) {
    if (!Number.isFinite(frequency) || frequency <= 0 || frequency > 6000) { setNotice('Invalid frequency.'); return; }
    const channel: Channel = { id: mkId(), name: `RX ${frequency.toFixed(3)}`, rxMHz: frequency, txMHz: null, mode: 'FM', source: 'manual' };
    changeProfile({ ...profile, channels: [...profile.channels, channel], revision: profile.revision + 1, updatedAt: new Date().toISOString() }, 'Added receive-only channel to local draft.');
  }
  function updateChannel(id: string, patch: Partial<Channel>) {
    const channels = profile.channels.map(c => {
      if (c.id !== id) return c;
      const next: Channel = { ...c, ...patch };
      for (const k of Object.keys(patch) as (keyof Channel)[]) if (patch[k] === undefined) delete next[k];
      return next;
    });
    setProfile({ ...profile, channels, revision: profile.revision + 1, updatedAt: new Date().toISOString() });
  }
  async function openProfile(profileId: string) {
    if (!repo?.switchTo) return;
    try {
      const r = await repo.switchTo(profileId);
      setProfile(r.profile); setPlan(null); setPage('Library');
      setNotice(`Editing “${r.profile.name}”. Changes stay local until you preview a write on the My radios page; writing to radios is disabled.`);
      repo.listSnapshots().then(list => setBackupCount(list.length)).catch(() => undefined);
    } catch (error) { setNotice(`Could not open that profile: ${describeError(error)}`); }
  }
  const toneValue = (s: Squelch | undefined) => s === undefined ? '' : s.type === 'ctcss' ? String(s.hz) : 'dcs';
  const toneFrom = (v: string, current: Squelch | undefined): Squelch | undefined => v === '' ? undefined : v === 'dcs' ? current : { type: 'ctcss', hz: Number(v) };
  const boundModel = repo?.activeProfileId.startsWith('radio-') ? profile.targetRadioModel : null;
  function submitAssistant(override?: string) {
    const input = override ?? agentText;
    setAgentText(input);
    const draft = makeDemoPlan(input, profile);
    if (draft) { setPlan(draft); setNotice('Proposal generated locally by the demo parser; review before applying.'); }
    else { setPlan(null); setNotice('Demo understands “create zone Weekend”, “rename profile Field Kit”, and “add receive channel 145.500”. Local LLM integration is Phase 3.'); }
  }
  function acceptPlan() {
    if (!plan) return;
    try { const p = applyPlan(profile, plan); changeProfile(p, 'Approved proposal applied to LOCAL draft only. No device write occurred.'); setPlan(null); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Could not apply plan.'); }
  }
  function createZone() {
    const name = newZone.trim();
    if (!name || name.length > 70) { setNotice('Enter a zone name (up to 70 characters).'); return; }
    if (profile.zones.some(z => z.name.toLowerCase() === name.toLowerCase())) { setNotice('Zone already exists.'); return; }
    changeProfile({ ...profile, zones: [...profile.zones, { id: mkId(), name, channelIds: profile.channels.map(c => c.id) }], revision: profile.revision + 1, updatedAt: new Date().toISOString() }, 'Created local demo zone.');
    setNewZone('');
  }
  function createContact() {
    const name = newContact.trim(); const id = Number(newDmrId);
    if (!name || !Number.isInteger(id) || id <= 0 || id > 16777215) { setNotice('Enter a contact name and a valid DMR ID (1–16777215).'); return; }
    changeProfile({ ...profile, contacts: [...profile.contacts, { id: mkId(), name, dmrId: id, kind: 'group' }], revision: profile.revision + 1, updatedAt: new Date().toISOString() }, 'Created local demo DMR contact.');
    setNewContact(''); setNewDmrId('');
  }
  async function reset() {
    if (!repo) return;
    try {
      const initial = await repo.reset(profile);
      setProfile(initial); setPlan(null);
      setNotice(native ? 'Starter sample saved as a new revision; earlier revisions are kept.' : 'Starter demo profile reset; existing demo snapshots preserved.');
    } catch (error) { setNotice(`Reset failed: ${describeError(error)}`); }
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="sidebar-top"><img className="sidebar-logo" src="/brand/squawk-logo-horizontal-white-type.svg" alt="Squawk" /><div className="sidebar-subtitle">THE OPEN RADIO PLATFORM</div></div>
      <nav aria-label="Primary navigation" className="sidebar-nav">
        {nav.map(group => <div key={group.section} className="nav-group"><div className="nav-heading">{group.section}</div>
          {group.items.map(item => { const Icon = item.icon; return <button key={item.id} className={`nav-link ${page === item.id ? 'active' : ''}`} onClick={() => setPage(item.id)}><Icon size={18} /><span>{item.label}</span>{item.id === 'Assistant' && <span className="nav-spark">✦</span>}</button>; })}
        </div>)}
      </nav>
      <div className="sidebar-footer"><div className="sidebar-device"><div className="device-dot" /><div><strong>{native ? 'Native shell · local data' : 'Local demo mode'}</strong><small>Hardware access disabled</small></div></div><div className="sidebar-version">Squawk 0.1.0 · GPLv3 · Open source</div></div>
    </aside>

    <main className="main-column">
      <header className="topbar"><div className="breadcrumbs"><span>Squawk</span><span className="slash">/</span><strong>{page}</strong></div><div className="topbar-right"><Pill tone="amber"><LockKeyhole size={13} /> SAFE DEMO</Pill><span className="topbar-avatar">SQ</span></div></header>
      <div className="content">
        <div className="dev-banner"><ShieldCheck size={18} /><span><strong>Developer preview.</strong> This UI edits local sample data only. No USB radio writes, live SDR sampling, or AI hardware actions are implemented.</span><button aria-label="Open setup details" onClick={() => setPage('Settings')}>Details <ArrowRight size={14} /></button></div>
        {notice && <div className="notice" role="status"><CircleAlert size={16} /><span>{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss message"><X size={15} /></button></div>}
        {page === 'Overview' && <>
          <div className="hero"><div><div className="eyebrow hero-eyebrow">WELCOME TO SQUAWK</div><h1>Everything radio.<br /><em>One workspace.</em></h1><p>Manage channel profiles, explore digital workflows, and build toward one local-first radio platform.</p><div className="hero-actions"><button className="primary" onClick={() => setPage('Library')}>Open channel library <ArrowRight size={16} /></button><button className="ghost-on-dark" onClick={() => setPage('Assistant')}><Sparkles size={16} /> Try assistant demo</button></div></div><img src="/brand/squawk-parrot-full-color.svg" alt="Squawk parrot" /></div>
          <div className="stat-grid"><div className="stat-card"><div className="stat-icon mint"><Database size={19} /></div><small>Local profile channels</small><strong>{profile.channels.length.toString().padStart(2,'0')}</strong><span>Editable demo entries</span></div><div className="stat-card"><div className="stat-icon orange"><RadioTower size={19} /></div><small>DMR contacts</small><strong>{profile.contacts.length.toString().padStart(2,'0')}</strong><span>Local draft data</span></div><div className="stat-card"><div className="stat-icon blue"><FileClock size={19} /></div><small>{native ? 'Frozen revisions' : 'Local snapshots'}</small><strong>{backupCount.toString().padStart(2,'0')}</strong><span>{native ? 'Profile history (SQLite)' : 'Browser-only backups'}</span></div><div className="stat-card"><div className="stat-icon lime"><Usb size={19} /></div><small>Verified radios</small><strong>00</strong><span>Hardware tests required</span></div></div>
          <div className="two-columns"><div className="panel"><div className="panel-header"><div><div className="eyebrow">YOUR WORKSPACE</div><h3>Continue where you left off</h3></div><button className="icon-button" onClick={() => setPage('Library')} aria-label="Go to library"><ArrowRight size={19} /></button></div><div className="profile-preview"><div className="profile-icon"><Radio size={23} /></div><div><strong>{profile.name}</strong><span>{profile.channels.length} channels · {profile.zones.length} zone{profile.zones.length === 1 ? '' : 's'} · revision {profile.revision}</span></div><Pill tone="teal">Local draft</Pill></div><div className="panel-footer"><button className="subtle-button" onClick={createBackup}><Save size={15} /> Snapshot</button><button className="subtle-button" onClick={() => exportProfile(profile)}><Download size={15} /> Export JSON</button></div></div><div className="panel"><div className="panel-header"><div><div className="eyebrow">COMING TOGETHER</div><h3>Product roadmap</h3></div><button className="icon-button" onClick={() => setPage('Settings')} aria-label="View roadmap status"><ArrowRight size={19} /></button></div><div className="milestone"><span className="milestone-dot active"/><strong>Phase 0</strong><span>Working demo & contracts</span><Pill tone="teal">Starter</Pill></div><div className="milestone"><span className="milestone-dot"/><strong>Phases 1–2</strong><span>Analog & DMR drivers</span></div><div className="milestone"><span className="milestone-dot"/><strong>Phases 3–5</strong><span>AI, SDR & community</span></div></div></div>
        </>}
        {page === 'Radios' && <><SectionHeader kicker="DEVICES" title="My radios" description="Back up radio images, inspect them, and prepare reviewed write plans. Upstream support is not Squawk verification." action={<Pill tone="amber">Writes disabled</Pill>} /><RadiosPage client={radioClient} onOpenProfile={openProfile} notify={setNotice} /></>}
        {page === 'Library' && <><SectionHeader kicker="PROGRAMMING" title="Channel library" description="Your shared channel data, separate from device-specific codeplug encoding." action={<button className="primary" onClick={()=>addRxChannel()}><Plus size={16}/> Add receive-only channel</button>} /><div className="panel"><div className="panel-header"><div><h3>{profile.name}</h3><p>Revision {profile.revision} · {profile.channels.length} channels · {profile.zones.length} zones{boundModel ? ` · bound to a ${boundModel} image` : ''}</p></div><div className="header-actions"><button className="subtle-button" onClick={createBackup}><Save size={15}/> Snapshot</button><button className="subtle-button" onClick={() => exportProfile(profile)}><Download size={15}/> Export</button></div></div><div className="table-scroll"><table className="data-table"><thead><tr><th>SLOT</th><th>NAME</th><th>RECEIVE FREQUENCY</th><th>MODE</th><th>TX TONE</th><th>RX TONE</th><th>TRANSMIT</th><th>SOURCE</th></tr></thead><tbody>{profile.channels.map(ch=><tr key={ch.id}><td className="mono">{ch.slot ?? '—'}</td><td><input className="table-input name" value={ch.name} aria-label={`Channel ${ch.id} name`} onChange={e=>updateChannel(ch.id,{name:e.target.value})}/></td><td><div className="frequency-field"><input type="number" min="0.0001" max="6000" step="0.0001" className="table-input frequency" value={ch.rxMHz} aria-label={`${ch.name} receive MHz`} onChange={e=>updateChannel(ch.id,{rxMHz:Number(e.target.value)})}/><span>MHz</span></div></td><td><select className="table-select" value={ch.mode} aria-label={`${ch.name} mode`} onChange={e=>updateChannel(ch.id,{mode:e.target.value as Mode})}>{MODES.map(m=><option key={m}>{m}</option>)}</select></td><td><select className="table-select" value={toneValue(ch.txSquelch)} aria-label={`${ch.name} transmit tone`} onChange={e=>updateChannel(ch.id,{txSquelch:toneFrom(e.target.value,ch.txSquelch)})}><option value="">none</option>{ch.txSquelch?.type==='dcs' && <option value="dcs">{describeSquelch(ch.txSquelch)}</option>}{CTCSS_TONES.map(t=><option key={t} value={String(t)}>{t.toFixed(1)} Hz</option>)}</select></td><td><select className="table-select" value={toneValue(ch.rxSquelch)} aria-label={`${ch.name} receive tone`} onChange={e=>updateChannel(ch.id,{rxSquelch:toneFrom(e.target.value,ch.rxSquelch)})}><option value="">none</option>{ch.rxSquelch?.type==='dcs' && <option value="dcs">{describeSquelch(ch.rxSquelch)}</option>}{CTCSS_TONES.map(t=><option key={t} value={String(t)}>{t.toFixed(1)} Hz</option>)}</select></td><td>{ch.txMHz===null ? <div className="tx-cell"><Pill tone="green">RX only</Pill><button className="link-button" onClick={()=>setTxChannel(ch)}>Advanced…</button></div> : <div className="tx-cell"><Pill tone="amber">TX {ch.txMHz} MHz · review</Pill><button className="link-button" onClick={()=>updateChannel(ch.id,{txMHz:null})}>Make RX only</button></div>}</td><td><span className="source-tag">{ch.source}</span></td></tr>)}</tbody></table></div><div className="panel-footer"><Pill tone={issues.some(i=>i.level==='error')?'red':'green'}>{issues.some(i=>i.level==='error')?'Fix validation errors':'Schema validation passed'}</Pill><span className="microcopy">Validation is not legal or hardware compatibility approval.</span>{saveStatus?.state === 'skipped-invalid' && <Pill tone="amber">Draft not saved until errors are fixed</Pill>}{saveStatus?.state === 'error' && <Pill tone="red">{saveStatus.error.title}</Pill>}</div></div>{issues.length>0 && <div className="panel"><h3>Validation findings</h3>{groupedIssues.map((g,i)=><div key={i} className="validation-row"><CircleAlert size={16}/><span>{g.detail}{g.count>1 ? ` (${g.count} channels)` : ''}</span><Pill tone={g.level==='error'?'red':'amber'}>{g.level}</Pill></div>)}</div>}</>}
        {page === 'Digital' && <><SectionHeader kicker="CODEPLUG WORKSPACE" title="Digital studio" description="Prepare DMR contacts, groups and zones in a shared profile. Device codeplug encoding comes in Phase 2." action={<Pill tone="amber">QDMR not connected</Pill>} /><div className="two-columns"><div className="panel"><div className="panel-header"><div><h3>Zones</h3><p>Organize your channels for compatible radios.</p></div><Waves className="muted-icon" size={19}/></div>{profile.zones.map(z=><div className="detail-row" key={z.id}><div className="mini-icon"><Database size={17}/></div><div><strong>{z.name}</strong><span>{z.channelIds.length} channels</span></div></div>)}<div className="input-action"><input placeholder="New zone name" value={newZone} aria-label="New zone name" onChange={e=>setNewZone(e.target.value)} onKeyDown={e=>{if(e.key==='Enter') createZone();}}/><button onClick={createZone} className="secondary"><Plus size={16}/> Add zone</button></div></div><div className="panel"><div className="panel-header"><div><h3>DMR contacts</h3><p>Shared entities, not vendor-specific files.</p></div><RadioTower className="muted-icon" size={19}/></div>{profile.contacts.map(c=><div className="detail-row" key={c.id}><div className="mini-icon"><RadioTower size={17}/></div><div><strong>{c.name}</strong><span>DMR ID {c.dmrId} · {c.kind}</span></div></div>)}<div className="contact-input"><input placeholder="Contact name" aria-label="New contact name" value={newContact} onChange={e=>setNewContact(e.target.value)}/><input type="number" placeholder="DMR ID" aria-label="New DMR ID" value={newDmrId} onChange={e=>setNewDmrId(e.target.value)}/><button onClick={createContact} className="secondary"><Plus size={16}/> Add contact</button></div></div></div><div className="inline-warning"><ShieldCheck size={18}/> QDMR-specific codeplug capabilities (encryption settings, device contacts limits, timeslots, roaming, APRS) require per-model mappings and licensed hardware validation. No write actions are enabled here.</div></>}
        {page === 'Signal Lab' && <><SectionHeader kicker="SPECTRUM" title="Signal lab" description="A preview of the future SDR workspace. This display is a static illustration; no receiver data is being sampled." action={<Pill tone="amber">Hardware offline</Pill>} /><div className="panel sdr-panel"><div className="sdr-toolbar"><div><div className="eyebrow">SIMULATED SIGNAL VIEW</div><h3>{sdrFrequency || '—'} <span>MHz</span></h3></div><div className="sdr-input"><label htmlFor="sdrfreq">Center frequency (MHz)</label><input id="sdrfreq" value={sdrFrequency} onChange={e=>setSdrFrequency(e.target.value)} inputMode="decimal" type="number" step="0.0001" min="0.0001" max="6000"/><button className="secondary" onClick={()=>{const f=Number(sdrFrequency);addRxChannel(f)}}><Plus size={15}/> Save as RX channel</button></div></div><div className="waterfall"><svg viewBox="0 0 870 250" preserveAspectRatio="none" role="img" aria-label="Illustrative spectrum and waterfall, not live SDR data" width="100%" height="250"><defs><linearGradient id="sig" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#00C9C8" stopOpacity=".35"/><stop offset="1" stopColor="#00C9C8" stopOpacity="0"/></linearGradient><linearGradient id="water" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#132B53"/><stop offset="1" stopColor="#071522"/></linearGradient></defs><rect width="870" height="250" fill="#071522"/>{Array.from({length:17},(_,i)=><line key={`v${i}`} x1={i*54} x2={i*54} y1="0" y2="250" stroke="#28445A" strokeWidth=".7" opacity=".7"/>)}{Array.from({length:6},(_,i)=><line key={`h${i}`} x1="0" x2="870" y1={i*32+5} y2={i*32+5} stroke="#28445A" strokeWidth=".7" opacity=".7"/>)}<path d="M0 111 L45 113 L82 110 L103 105 L118 110 L155 112 L192 108 L220 100 L244 109 L272 107 L298 95 L320 92 L338 103 L368 101 L390 96 L410 70 L423 28 L435 64 L452 100 L470 106 L512 99 L542 105 L578 107 L604 84 L615 100 L648 103 L671 106 L708 94 L726 102 L763 107 L810 110 L847 105 L870 110 L870 151 L0 151Z" fill="url(#sig)"/><path d="M0 111 L45 113 L82 110 L103 105 L118 110 L155 112 L192 108 L220 100 L244 109 L272 107 L298 95 L320 92 L338 103 L368 101 L390 96 L410 70 L423 28 L435 64 L452 100 L470 106 L512 99 L542 105 L578 107 L604 84 L615 100 L648 103 L671 106 L708 94 L726 102 L763 107 L810 110 L847 105 L870 110" stroke="#1FE2CE" fill="none" strokeWidth="2"/><rect x="0" y="150" width="870" height="100" fill="url(#water)"/>{Array.from({length:30},(_,i)=><rect key={i} x={407+(i%4)*9} width={2+(i%3)*4} y={151+Math.floor(i/4)*13} height={10} rx="1" fill={i%4===2?'#FBBF24':'#00B3B8'} opacity={.22+(i%4)*.14}/>)}<line x1="423" x2="423" y1="0" y2="250" stroke="#E7FA75" strokeDasharray="5 5" strokeWidth="1.3"/><text x="12" y="22" fill="#8CB4C4" fontSize="11" fontFamily="monospace">DEMO • NO SDR DEVICE</text></svg></div><div className="panel-footer"><span className="microcopy">No spectrum analysis, demodulation, receiver tuning or signal identification implemented.</span><button className="subtle-button" disabled><Headphones size={15}/> Start receiver (Phase 4)</button></div></div></>}
        {page === 'Assistant' && <><SectionHeader kicker="LOCAL AUTOMATION" title="Squawk assistant" description="Draft profile changes using plain language. The current starter uses a simple local command parser, not an AI model." action={<Pill tone="teal"><Sparkles size={13}/> Offline demo</Pill>} /><div className="assistant-layout"><div className="panel assistant-panel"><div className="assistant-intro"><div className="assistant-avatar"><Sparkles size={25}/></div><h3>What would you like to do?</h3><p>Talk naturally about radios and profiles. Actual Ollama tool calling will arrive in Phase 3, with typed schemas, previews, and explicit approvals.</p></div><div className="prompt-presets">{['create zone Weekend','rename profile Field Kit','add receive channel 145.500'].map(text=><button key={text} onClick={()=>submitAssistant(text)}><Sparkles size={14}/>{text}<ArrowRight size={14}/></button>)}</div><form onSubmit={e=>{e.preventDefault();submitAssistant()}} className="prompt-box"><textarea rows={3} placeholder="Example: create zone Weekend" value={agentText} onChange={e=>setAgentText(e.target.value)}/><button className="primary" type="submit"><Send size={16}/> Plan changes</button></form></div><div className="panel review-panel"><div className="panel-header"><div><div className="eyebrow">SAFETY GATE</div><h3>Change review</h3></div><ShieldCheck className="muted-icon" size={19}/></div>{plan ? <><Pill tone="amber">Awaiting local approval</Pill><h3 className="plan-title">{plan.summary}</h3><p>{plan.explanation}</p><div className="steps">{plan.steps.map((step,i)=><div className="step" key={i}><Check size={17}/><span>{step.kind === 'create-zone' ? `Create zone: ${step.name}` : step.kind === 'rename-profile' ? `Rename profile: ${step.name}` : `Add RX-only channel: ${formatFreq(step.channel.rxMHz)}`}</span></div>)}</div><div className="review-actions"><button className="primary" onClick={acceptPlan}><Check size={16}/> Approve local draft</button><button className="secondary" onClick={()=>setPlan(null)}><X size={16}/> Reject</button></div></> : <EmptyState title="No pending proposals" description="Choose a sample instruction to generate a reviewable local change."/>}<div className="agent-policy"><LockKeyhole size={16}/> The assistant cannot write to radios, flash firmware, transmit RF, or access the internet.</div></div></div></>}
        {page === 'Compatibility' && <><SectionHeader kicker="COMMUNITY" title="Compatibility lab" description="A transparent foundation for adapter testing, firmware-specific reports, and open driver contributions." action={<Pill tone="amber">0 Squawk-verified models</Pill>}/><div className="panel"><div className="toolbar"><div className="searchbox"><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search candidate radios..." aria-label="Search candidate radios"/></div><SlidersHorizontal size={18} className="muted-icon"/></div><div className="table-scroll"><table className="data-table"><thead><tr><th>DEVICE</th><th>TYPE</th><th>UPSTREAM REFERENCE</th><th>SQUAWK STATUS</th></tr></thead><tbody>{RADIO_REFERENCES.filter(r=>`${r.vendor} ${r.model} ${r.upstream}`.toLowerCase().includes(query.toLowerCase())).map(r=><tr key={r.id}><td><strong>{r.vendor} {r.model}</strong><div className="microcopy">{r.notes}</div></td><td>{r.kind}</td><td>{r.upstream}</td><td><Pill tone="amber">Not tested</Pill></td></tr>)}</tbody></table></div></div><div className="inline-warning"><CircleAlert size={17}/> Upstream support may vary by firmware, region, hardware revision and cable. No device becomes “Squawk verified” without the documented physical-device test matrix.</div></>}
        {page === 'Settings' && <><SectionHeader kicker="SYSTEM & ROADMAP" title="Settings & integrations" description="Manage this development preview and inspect the planned radio backends."/><div className="two-columns"><div className="panel"><div className="panel-header"><div><h3>Integration adapters</h3><p>None are enabled in the starter.</p></div><CodeXml size={21} className="muted-icon"/></div>{INTEGRATIONS.map(i=><div className="integration" key={i.id}><div className="integration-icon"><TerminalSquare size={18}/></div><div><strong>{i.name}</strong><span>{i.purpose}</span></div><Pill tone="amber">{i.phase}</Pill></div>)}</div><div className="panel"><div className="panel-header"><div><h3>Local development</h3><p>Native shell and local browser preview.</p></div><Settings size={20} className="muted-icon"/></div><div className="settings-row"><span>Frontend</span><Pill tone="green">Demo ready</Pill></div><div className="settings-row"><span>Native desktop shell</span><Pill tone={nativeStatus?'teal':'muted'}>{nativeStatus?'Running in Tauri':'Browser preview'}</Pill></div><div className="settings-row"><span>Hardware writing</span><Pill tone="red">Disabled</Pill></div><div className="settings-row"><span>Radio driver workers</span><Pill tone="amber">Not connected</Pill></div><div className="settings-row"><span>Profile storage</span><Pill tone={native ? 'teal' : 'amber'}>{storageInfo?.label ?? 'Loading…'}</Pill></div>{native && <div className="settings-row"><span>Audit journal</span><Pill tone={storageInfo?.auditIntact ? 'green' : 'red'}>{storageInfo?.auditIntact ? `Hash chain intact · ${storageInfo.auditEntries ?? 0} entries` : 'Integrity check failed'}</Pill></div>}{native && <div className="settings-row"><span>Device image backups</span><strong>{storageInfo?.deviceBackups ?? 0} (no device reads in this build)</strong></div>}<div className="settings-row"><span>{native ? 'Frozen profile revisions' : 'Local draft snapshots'}</span><strong>{backupCount}</strong></div><div className="settings-actions"><button className="secondary" onClick={createBackup}><Save size={16}/> Save snapshot</button><button className="secondary" onClick={reset}><RotateCcw size={16}/> Reset demo</button></div>{storageInfo && <p className="microcopy">{storageInfo.detail}</p>}{nativeStatus && <p className="microcopy">Native: {nativeStatus.message}</p>}</div></div><div className="panel"><h3>Implementation phases</h3><div className="phase-list">{[['0','Foundation','Scaffold, schemas, safety, test harness'],['1','Analog programming','CHIRP worker, real read/backup/verified write'],['2','Digital codeplugs','QDMR worker, DMR contacts, zones, round trips'],['3','Local AI','Ollama, tool schemas, approvals, eval harness'],['4','SDR lab','SDR++ spike, SoapySDR device workflow'],['5','Community','Compatibility matrix, contribution guidelines, plugins']].map(p=><div className="phase-row" key={p[0]}><span className="phase-number">{p[0]}</span><div><strong>{p[1]}</strong><p>{p[2]}</p></div><Pill tone={p[0]==='0'?'teal':'muted'}>{p[0]==='0'?'In progress':'Planned'}</Pill></div>)}</div></div><div className="project-links"><BookOpen size={18}/><span>Detailed phase instructions, design decisions, risks, and acceptance gates live in the <code>docs/</code> directory.</span><GitBranch size={18}/></div></>}
        {txChannel && <TxDialog channel={txChannel} onCancel={()=>setTxChannel(null)} onApply={f=>{updateChannel(txChannel.id,{txMHz:f}); setTxChannel(null); setNotice('Transmit frequency set by you. It is flagged for review and is never written without an approved plan; writes are disabled in this build.');}} />}
        <footer className="content-footer"><div><img src="/brand/squawk-parrot-flat.svg" alt=""/> Squawk · Free & open source</div><span>No device writes in demo mode · Build responsibly</span></footer>
      </div>
    </main>
  </div>;
}
