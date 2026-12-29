/**
 * Overview: the radio workspace home. Real data only: the open profile, stored profiles,
 * the audit log (native) or this session's activity (browser), and devices found by an
 * explicit scan (nothing is contacted until the operator presses Scan).
 */
import { useEffect, useState } from 'react';
import { Activity, Database, FileUp, HardDriveDownload, LockKeyhole, Radio, RadioTower, ScanSearch, ShieldCheck, Sparkles, Usb } from 'lucide-react';
import type { RadioProfile } from '../domain/types';
import type { AuditEntry, Candidate, ProfileSummary, RadioClient } from '../services/radio';
import type { SdrClient } from '../services/sdr';
import type { SdrDevice } from '../domain/sdr';
import { Badge, Button, EmptyState, Pane, cx, useToasts } from '../ui/kit';
import { describeError } from '../domain/adapterErrors';
import type { Page } from '../shell/Shell';

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};
const day = (iso: string) => {
  const d = new Date(iso); const t = new Date();
  const k = (x: Date) => x.toDateString();
  if (k(d) === k(t)) return 'Today';
  const y = new Date(t); y.setDate(t.getDate() - 1);
  if (k(d) === k(y)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
};
const WHO: Record<string, string> = { user: 'you', system: 'Squawk', adapter: 'Squawk', agent: 'assistant' };
/** Consecutive identical entries (same action, outcome and actor) collapse into one row with a count. */
function collapse(entries: AuditEntry[]) {
  const out: { e: AuditEntry; n: number }[] = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (last && last.e.action === e.action && last.e.outcome === e.outcome && last.e.actor === e.actor && day(last.e.at) === day(e.at)) last.n += 1;
    else out.push({ e, n: 1 });
  }
  return out;
}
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
    radio.audit(40).then(setAudit).catch(() => setAudit([]));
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
  const ops = audit ? collapse(audit).slice(0, 9) : null;
  let lastDay = '';

  return <div className="overview">
    <div className="col">
      <Pane className="resume" bodyClass="">
        <div className="welcome">
          <img src={heroImage} alt="" />
          <div className="grow">
            <h2>{profile.name}</h2>
            <p>{profile.channels.length} channel{profile.channels.length === 1 ? '' : 's'} ({rxOnly} receive-only) · {profile.zones.length} zone{profile.zones.length === 1 ? '' : 's'}{profile.contacts.length ? ` · ${profile.contacts.length} DMR contacts` : ''} · revision {profile.revision}{native && backupCount > 0 ? ` · ${backupCount} snapshot${backupCount === 1 ? '' : 's'}` : ''}</p>
            {bound && profile.targetRadioModel && <p className="faint small" style={{ marginTop: 2 }}>Read from a {profile.targetRadioModel}; the original image is stored as a backup.</p>}
            <div className="row" style={{ marginTop: 14 }}><Button variant="primary" icon={<Database size={14} />} onClick={() => onNavigate('Library')}>Open channel library</Button>
              {profile.contacts.length > 0 && <Button icon={<RadioTower size={14} />} onClick={() => onNavigate('Digital')}>Digital studio</Button>}</div>
          </div>
        </div>
        <div className="quick">
          <button onClick={() => onNavigate('Radios')}><HardDriveDownload size={18} /><strong>Read a radio</strong><span>Back up its memory over the programming cable</span></button>
          <button onClick={() => onNavigate('Radios')}><FileUp size={18} /><strong>Import an image</strong><span>A CHIRP .img or a DMR codeplug file</span></button>
          <button onClick={() => onNavigate('Signal Lab')}><Activity size={18} /><strong>Listen with an SDR</strong><span>Spectrum, waterfall, FM and AM</span></button>
          <button onClick={() => onNavigate('Assistant')}><Sparkles size={18} /><strong>Ask the assistant</strong><span>Plain-language changes you approve</span></button>
        </div>
      </Pane>

      <Pane title="Recent activity" id="ops" bodyClass="timeline" actions={native ? <span className="faint small">From the audit log</span> : <span className="faint small">This session</span>}>
        {native ? (ops === null ? <p className="pane-note">Loading…</p> : ops.length === 0 ? <p className="pane-note">Nothing has happened yet. Reads, imports, saves and write reviews are recorded here.</p> :
          ops.map(({ e, n }) => {
            const d = day(e.at); const head = d !== lastDay ? (lastDay = d, <div className="day-head" key={`d-${e.seq}`}>{d}</div>) : null;
            return [head, <div className="list-row" key={e.seq}>
              <span className={cx('dot', e.outcome === 'ok' ? 'dot-green' : e.outcome === 'rejected' ? 'dot-amber' : 'dot-coral')} title={e.outcome === 'ok' ? 'Completed' : e.outcome === 'rejected' ? 'Refused by a safety check' : 'Failed'} />
              <div className="grow">{ACTION_TEXT[e.action] ?? e.action}{n > 1 && <span className="count-pill">×{n}</span>}</div>
              <span className="faint small">{WHO[e.actor] ?? e.actor}</span>
              <span className="faint small tabular" style={{ width: 64, textAlign: 'right' }}>{new Date(e.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
            </div>];
          })) :
          history.length === 0 ? <p className="pane-note">Messages from saves, snapshots and other actions appear here.</p> :
          history.slice(0, 9).map(h => <div className="list-row" key={h.id}><span className={cx('dot', h.kind === 'error' ? 'dot-coral' : h.kind === 'success' ? 'dot-green' : 'dot-teal')} /><div className="grow">{h.text}</div><span className="faint small tabular">{h.at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span></div>)}
      </Pane>
    </div>

    <div className="col">
      <Pane title="Devices" id="devices" bodyClass="" actions={native && <Button size="sm" loading={scanning} icon={<ScanSearch size={14} />} disabled={scanning} onClick={scan}>{scanning ? 'Scanning…' : ports ? 'Scan again' : 'Scan'}</Button>}>
        {!native ? <EmptyState icon={<Usb size={20} />} title="No device access here">The browser preview cannot reach USB or serial devices. Open the desktop app to find programming cables and SDR receivers.</EmptyState> :
          ports === null ? <p className="pane-note">Lists programming cables and SDR receivers that are plugged in. It only looks: nothing is sent to any radio.</p> : <>
          {ports.length === 0 && (receivers ?? []).length === 0 && <p className="pane-note">Nothing found. Plug in a programming cable or SDR and scan again; on a Mac, allow the accessory if macOS asks.</p>}
          {ports.map(p => <div className="device-row" key={p.port}><div className="dev-icon"><Usb size={15} /></div><div className="grow"><div className="mono small" data-private>{p.port}</div><div className="faint small">{p.description}{p.vid !== null ? ` · USB ${p.vid.toString(16).padStart(4, '0')}:${(p.pid ?? 0).toString(16).padStart(4, '0')}` : ''}</div></div>
            {p.permission === 'denied' ? <Badge tone="coral">No permission</Badge> : <Badge>Serial port</Badge>}</div>)}
          {(receivers ?? []).map(r => <div className="device-row" key={r.index}><div className="dev-icon"><Activity size={15} /></div><div className="grow"><div className="small" style={{ fontWeight: 550 }}>{r.label}</div><div className="faint small">{[r.driver, r.tuner].filter(Boolean).join(' · ')}</div></div><Badge>SDR receiver</Badge></div>)}
          {ports.length > 0 && <div className="pane-foot"><span className="grow">Read a radio on My radios.</span><Button size="sm" variant="ghost" onClick={() => onNavigate('Radios')}>Open My radios</Button></div>}
        </>}
      </Pane>

      <Pane title="Other profiles" id="recent" bodyClass="" actions={native ? <span className="faint small">{(profiles ?? []).length} stored</span> : <Badge tone="amber">Browser storage</Badge>}>
        {!native ? <p className="pane-note">The browser preview keeps one demo profile in this browser. The desktop app stores every profile, revision and radio backup in its local database.</p> :
          profiles === null ? <p className="pane-note">Loading…</p> :
          recent.length === 0 ? <p className="pane-note">No other profiles yet. Make a channel list with New list in the Channel library, or read or import a radio.</p> :
          recent.map(p => <button type="button" className="list-row list-button" key={p.id} onClick={() => onOpenProfile(p.id)} title="Open this profile">
            <Radio size={16} className="faint" /><div className="grow"><div className="title">{p.name}</div><div className="sub">revision {p.headRevision} · {ago(p.updatedAt)}</div></div>
            <span className="faint small">Open</span>
          </button>)}
      </Pane>

      <Pane title="Safety limits" id="policy" bodyClass="">
        <dl className="limits">
          <dt><ShieldCheck size={15} />Writes</dt><dd>Only models that passed a supervised hardware test (the Baofeng BF-F8HP, still under test), after your typed approval, and always verified by reading back.</dd>
          <dt><HardDriveDownload size={15} />Reads</dt><dd>Back up the whole radio first and never change it.</dd>
          <dt><Activity size={15} />Signal lab</dt><dd>Receives only.</dd>
          <dt><LockKeyhole size={15} />Assistant</dt><dd>Runs on this computer and can only propose changes for you to approve.</dd>
        </dl>
      </Pane>
    </div>
  </div>;
}
