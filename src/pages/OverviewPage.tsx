/**
 * Overview: the radio workspace home. Real data only: the open profile, stored profiles,
 * the audit log (native) or this session's activity (browser), and devices found by an
 * explicit scan (nothing is contacted until the operator presses Scan).
 */
import { useEffect, useState } from 'react';
import { Activity, Database, FileUp, HardDriveDownload, Radio, RadioTower, RefreshCw, ScanSearch, ShieldCheck, Sparkles, Usb } from 'lucide-react';
import type { RadioProfile } from '../domain/types';
import type { AuditEntry, Candidate, ProfileSummary, RadioClient } from '../services/radio';
import type { SdrClient } from '../services/sdr';
import type { SdrDevice } from '../domain/sdr';
import { Badge, Button, Callout, EmptyState, Pane, cx, useToasts } from '../ui/kit';
import { describeError } from '../domain/adapterErrors';
import type { Page } from '../shell/Shell';

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};
const ACTION_TEXT: Record<string, string> = {
  'profile.create': 'Profile created', 'profile.update': 'Profile saved', 'profile.import': 'Profile imported from a radio image', 'profile.snapshot': 'Revision frozen',
  'backup.store': 'Original radio image stored', 'device.seen': 'Radio and cable recorded', 'device.read': 'Radio read failed', 'write.preview': 'Write plan prepared',
  'write.approved': 'Write plan approved', 'write.approval-refused': 'Write approval refused', 'write.blocked': 'Write refused', 'write.started': 'Write started',
  'write.aborted': 'Write stopped before writing', 'write.result': 'Write finished', 'image.model-override': 'Read kept despite a model mismatch',
  'agent.run': 'Assistant request', 'agent.plan-approved': 'Assistant proposal applied', 'agent.plan-rejected': 'Assistant proposal rejected',
  'sources.added': 'Repeater list added', 'sources.imported': 'Repeater list imported', 'sources.removed': 'Repeater list removed', 'sdr.preset.saved': 'Receiver preset saved',
};

export function OverviewPage({ profile, native, radio, sdr, onNavigate, onOpenProfile, backupCount, heroImage }: {
  profile: RadioProfile; native: boolean; radio: RadioClient | null; sdr: SdrClient | null; onNavigate: (p: Page) => void; onOpenProfile: (id: string) => void; backupCount: number; heroImage: string;
}) {
  const { history, push } = useToasts();
  const [profiles, setProfiles] = useState<ProfileSummary[] | null>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [ports, setPorts] = useState<Candidate[] | null>(null);
  const [receivers, setReceivers] = useState<SdrDevice[] | null>(null);
  const [scanning, setScanning] = useState(false);
  useEffect(() => {
    if (!radio) return;
    radio.profiles().then(setProfiles).catch(() => setProfiles([]));
    radio.audit(12).then(setAudit).catch(() => setAudit([]));
  }, [radio, profile.id]);
  async function scan() {
    setScanning(true);
    try {
      const [p, r] = await Promise.all([radio ? radio.discover() : Promise.resolve([]), sdr ? sdr.discover().then(d => d.devices).catch(() => []) : Promise.resolve([])]);
      setPorts(p); setReceivers(r);
    } catch (e) { push(`Device scan failed: ${describeError(e)}`, 'error'); } finally { setScanning(false); }
  }
  const recent = (profiles ?? []).filter(p => p.id !== profile.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
  const bound = profile.id.startsWith('radio-');
  const rxOnly = profile.channels.filter(c => c.txMHz === null).length;
  const phases: [string, string, 'done' | 'current' | ''][] = [['0', 'Foundation', 'done'], ['1', 'Analog', 'done'], ['2', 'DMR', 'done'], ['3', 'Local AI', 'done'], ['4', 'SDR', 'done'], ['5', 'Community', 'current']];

  return <div className="overview">
    <div className="col">
      <Pane className="resume" bodyClass="">
        <div className="welcome">
          <img src={heroImage} alt="" />
          <div className="grow">
            <h2>{profile.name}</h2>
            <p>Revision {profile.revision} · {profile.channels.length} channels ({rxOnly} receive-only) · {profile.zones.length} zone{profile.zones.length === 1 ? '' : 's'}{profile.contacts.length ? ` · ${profile.contacts.length} DMR contacts` : ''}{bound && profile.targetRadioModel ? ` · from a ${profile.targetRadioModel} image` : ''}</p>
          </div>
          <div className="row"><Button variant="primary" icon={<Database size={14} />} onClick={() => onNavigate('Library')}>Open channel library</Button>
            {profile.contacts.length > 0 && <Button icon={<RadioTower size={14} />} onClick={() => onNavigate('Digital')}>Digital studio</Button>}</div>
        </div>
        <div className="quick">
          <button onClick={() => onNavigate('Radios')}><HardDriveDownload size={17} /><strong>Read a radio</strong><span>Back up its memory over the programming cable</span></button>
          <button onClick={() => onNavigate('Radios')}><FileUp size={17} /><strong>Import an image</strong><span>Open a CHIRP .img or a DMR codeplug file</span></button>
          <button onClick={() => onNavigate('Signal Lab')}><Activity size={17} /><strong>Listen with an SDR</strong><span>Spectrum, waterfall, FM and AM; receive only</span></button>
          <button onClick={() => onNavigate('Assistant')}><Sparkles size={17} /><strong>Ask the assistant</strong><span>Plain-language changes you approve</span></button>
        </div>
      </Pane>

      <Pane title="Recent profiles" id="recent" bodyClass="" actions={native ? <Badge>{(profiles ?? []).length} stored</Badge> : <Badge tone="amber">Browser storage</Badge>}>
        {!native ? <p className="faint" style={{ padding: 12 }}>The browser preview keeps one demo profile in this browser. The desktop app stores every profile, revision and radio backup in its local database.</p> :
          profiles === null ? <p className="faint" style={{ padding: 12 }}>Loading…</p> :
          recent.length === 0 ? <p className="faint" style={{ padding: 12 }}>No other profiles yet. Reading or importing a radio creates one.</p> :
          recent.map(p => <div className="list-row" key={p.id}>
            <Radio size={15} className="faint" /><div className="grow"><div className="title">{p.name}</div><div className="sub">revision {p.headRevision} · {ago(p.updatedAt)}</div></div>
            <Button size="sm" variant="ghost" onClick={() => onOpenProfile(p.id)}>Open</Button>
          </div>)}
      </Pane>

      <Pane title="Recent operations" id="ops" bodyClass="timeline" actions={native ? <Badge tone="green" dot>Audit log</Badge> : <Badge>This session</Badge>}>
        {native ? (audit === null ? <p className="faint" style={{ padding: 12 }}>Loading…</p> : audit.length === 0 ? <p className="faint" style={{ padding: 12 }}>Nothing recorded yet.</p> :
          audit.map(a => <div className="list-row" key={a.seq}>
            <span className={cx('dot', a.outcome === 'ok' ? 'dot-green' : a.outcome === 'rejected' ? 'dot-amber' : 'dot-coral')} />
            <div className="grow">{ACTION_TEXT[a.action] ?? a.action}<span className="faint"> · {a.actor}</span></div><span className="faint tabular">{ago(a.at)}</span>
          </div>)) :
          history.length === 0 ? <p className="faint" style={{ padding: 12 }}>Messages from saves, snapshots and other actions appear here.</p> :
          history.slice(0, 10).map(h => <div className="list-row" key={h.id}><span className={cx('dot', h.kind === 'error' ? 'dot-coral' : h.kind === 'success' ? 'dot-green' : 'dot-teal')} /><div className="grow">{h.text}</div><span className="faint tabular">{h.at.toLocaleTimeString()}</span></div>)}
      </Pane>
    </div>

    <div className="col">
      <Pane title="Devices" id="devices" bodyClass="" actions={native && <Button size="sm" icon={scanning ? <RefreshCw size={13} className="spin" /> : <ScanSearch size={13} />} disabled={scanning} onClick={scan}>{scanning ? 'Scanning…' : ports ? 'Scan again' : 'Scan'}</Button>}>
        {!native ? <EmptyState icon={<Usb size={20} />} title="No device access here">The browser preview cannot reach USB or serial devices. Open the desktop app to find programming cables and SDR receivers.</EmptyState> :
          ports === null ? <p className="faint" style={{ padding: 12 }}>Scan lists programming cables (serial ports) and SDR receivers. It only looks: nothing is sent to any radio.</p> : <>
          {ports.length === 0 && (receivers ?? []).length === 0 && <p className="faint" style={{ padding: 12 }}>Nothing found. Plug in a programming cable or SDR and scan again; on a Mac, allow the accessory if macOS asks.</p>}
          {ports.map(p => <div className="device-row" key={p.port}><div className="dev-icon"><Usb size={15} /></div><div className="grow"><div className="mono small">{p.port}</div><div className="faint small">{p.description}{p.vid !== null ? ` · USB ${p.vid.toString(16).padStart(4, '0')}:${(p.pid ?? 0).toString(16).padStart(4, '0')}` : ''}</div></div>
            {p.permission === 'denied' ? <Badge tone="coral">No permission</Badge> : <Badge tone="teal">Serial port</Badge>}</div>)}
          {(receivers ?? []).map(r => <div className="device-row" key={r.index}><div className="dev-icon"><Activity size={15} /></div><div className="grow"><div className="small" style={{ fontWeight: 550 }}>{r.label}</div><div className="faint small">{[r.driver, r.tuner].filter(Boolean).join(' · ')}</div></div><Badge tone="green">SDR receiver</Badge></div>)}
          {ports.length > 0 && <div className="pane-foot"><span className="grow">Read a radio from My radios.</span><Button size="sm" variant="ghost" onClick={() => onNavigate('Radios')}>Go</Button></div>}
        </>}
      </Pane>

      <Pane title="What Squawk may do" id="policy" bodyClass="pane-body stack">
        <Callout tone="teal" icon={<ShieldCheck size={15} />}><strong>Writes:</strong> only radio models that passed a supervised hardware test, after your typed approval and a read-back check. Today that is the Baofeng BF-F8HP, still under test.</Callout>
        <Callout><strong>Reads</strong> back up the whole radio first and never change it. They are experimental for models without a hardware test.</Callout>
        <Callout><strong>Signal lab</strong> only receives. <strong>The assistant</strong> runs on this computer and can only propose changes for you to approve.</Callout>
        <p className="faint small">{native ? `${backupCount} frozen revision${backupCount === 1 ? '' : 's'} of this profile in the local database.` : 'Browser preview: data stays in this browser.'}</p>
      </Pane>

      <Pane title="Project" id="project" bodyClass="pane-body">
        <div className="phase-strip">{phases.map(([n, name, st]) => <div key={n} className={cx('phase', st)}><b>{n}</b>{name}</div>)}</div>
        <p className="faint small" style={{ marginTop: 8 }}>Phases 0–4 are merged. Physical radio tests: the BF-F8HP read passed; its supervised write is next.</p>
      </Pane>
    </div>
  </div>;
}
