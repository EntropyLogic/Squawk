/**
 * Compatibility catalogue. Four separate claims, never merged:
 * - upstream driver: CHIRP or QDMR has a driver (their claim, not ours);
 * - Squawk integration: Squawk can drive that driver (read, decode, plan) without hardware proof;
 * - hardware-tested: a recorded supervised test on real hardware (docs/evidence, test protocol);
 * - unsupported: no path in Squawk today.
 */
import { useMemo, useState } from 'react';
import { Activity, CircleHelp, Cpu, Radio, RadioTower } from 'lucide-react';
import inventory from '../../docs/compatibility/chirp-inventory-86e9d31.json';
import qdmrModels from '../../docs/evidence/phase-2/e2e/dmr-models.json';
import { Badge, Callout, EmptyState, SearchInput, Segmented, Select, cx } from '../ui/kit';

type Kind = 'analog' | 'dmr' | 'sdr';
type Status = 'tested' | 'integration' | 'upstream' | 'unsupported';
interface Device { id: string; vendor: string; model: string; variant?: string; kind: Kind; iface: string; upstream: string; status: Status; statusText: string; notes: string; evidence?: string }

/** Recorded physical tests only. Each entry must point at its evidence. */
const HARDWARE_TESTS: Record<string, { status: Status; text: string; notes: string; evidence: string }> = {
  'Baofeng_BF-F8HP': { status: 'tested', text: 'Read tested', notes: 'Supervised test 2026-11-22: three identical reads, byte-identical to upstream CHIRP, fault handling verified. The write is under supervised test and not yet passed.', evidence: 'docs/design/PHYSICAL-TEST-PROTOCOL.md (run 1)' },
};
/** QDMR 0.15.1's own model list (recorded from dmrconf in Phase 2). */
const QDMR_RADIOS: [string, string][] = (qdmrModels as { vendor: string; model: string }[]).map(m => [m.vendor, m.model]);

function build(): Device[] {
  const out: Device[] = (inventory.models as { id: string; vendor: string; model: string; variant: string; kind: string }[]).map(m => {
    const hw = HARDWARE_TESTS[m.id];
    const iface = m.kind === 'clone' ? 'Clone (whole image)' : m.kind === 'live' ? 'Live (memory by memory)' : 'File only';
    const status: Status = hw?.status ?? (m.kind === 'other' ? 'unsupported' : 'integration');
    return { id: m.id, vendor: m.vendor, model: m.model, variant: m.variant || undefined, kind: 'analog', iface, upstream: 'CHIRP', status,
      statusText: hw?.text ?? (status === 'unsupported' ? 'No radio path' : 'Experimental'),
      notes: hw?.notes ?? (m.kind === 'clone' ? 'Squawk can read, back up, decode and plan writes with CHIRP’s driver. Not tested on hardware with Squawk.' : m.kind === 'live' ? 'Squawk reads each memory into a snapshot; radio-wide settings are not included. Not tested on hardware.' : 'CHIRP handles this model as a file format only; there is no radio connection.'),
      evidence: hw?.evidence };
  });
  for (const [vendor, model] of QDMR_RADIOS) out.push({ id: `qdmr-${vendor}-${model}`, vendor, model, kind: 'dmr', iface: 'Codeplug (dmrconf)', upstream: 'QDMR 0.15.1', status: 'integration', statusText: 'Experimental',
    notes: 'Squawk imports, decodes, edits and previews codeplugs with dmrconf. Writes to DMR radios are not available; no DMR radio has been tested.' });
  out.push({ id: 'sdr-rtlsdr-v4', vendor: 'RTL-SDR Blog', model: 'V4 (R828D)', kind: 'sdr', iface: 'SoapySDR, receive only', upstream: 'SoapyRTLSDR 0.3.4', status: 'tested', statusText: 'Receive tested',
    notes: 'Phase 4 on macOS arm64: stable at 4 sample rates, FM stereo pilot detected, physical unplug handled. Receive only.', evidence: 'docs/evidence/phase-4/hardware/hardware-log.md' });
  out.push({ id: 'sdr-soapy-other', vendor: 'Other', model: 'SoapySDR receivers (Airspy, HackRF, SDRplay…)', kind: 'sdr', iface: 'SoapySDR, receive only', upstream: 'SoapySDR modules', status: 'upstream', statusText: 'Upstream only',
    notes: 'Squawk’s receive path should work with any SoapySDR receiver, but none other than the RTL-SDR Blog V4 has been tested.' });
  return out;
}
const TONE: Record<Status, 'green' | 'teal' | 'neutral' | 'coral'> = { tested: 'green', integration: 'teal', upstream: 'neutral', unsupported: 'coral' };

export function CompatibilityPage() {
  const all = useMemo(build, []);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'all' | Kind>('all');
  const [status, setStatus] = useState<'' | Status>('');
  const [focus, setFocus] = useState<string | null>(null);
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter(d => (kind === 'all' || d.kind === kind) && (!status || d.status === status) &&
      words.every(w => `${d.vendor} ${d.model} ${d.variant ?? ''} ${d.upstream}`.toLowerCase().includes(w)));
  }, [all, q, kind, status]);
  const d = all.find(x => x.id === focus) ?? null;
  const counts = { tested: all.filter(x => x.status === 'tested').length, all: all.length };
  const Icon = (k: Kind) => k === 'dmr' ? RadioTower : k === 'sdr' ? Activity : Radio;

  return <div className="work-fill">
    <div className="page-toolbar">
      <div style={{ width: 280 }}><SearchInput size="sm" placeholder={`Search ${counts.all} devices`} value={q} onChange={e => setQ(e.target.value)} aria-label="Search devices" /></div>
      <Segmented label="Device type" value={kind} onChange={setKind} options={[{ id: 'all', label: 'All' }, { id: 'analog', label: 'Analog' }, { id: 'dmr', label: 'DMR' }, { id: 'sdr', label: 'SDR' }]} />
      <Select size="sm" value={status} onChange={e => setStatus(e.target.value as '' | Status)} aria-label="Squawk status" style={{ width: 190 }}>
        <option value="">Any status</option><option value="tested">Tested on hardware</option><option value="integration">Experimental in Squawk</option><option value="upstream">Upstream only</option><option value="unsupported">No radio path</option>
      </Select>
      <span className="spacer" />
      <Badge tone="green" dot>{counts.tested} tested on hardware</Badge>
    </div>
    <div className="library-body">
      <div className="table-wrap library-grid">
        {list.length === 0 ? <EmptyState icon={<Cpu size={20} />} title="No device matches">Try the vendor or model name, or clear the filters.</EmptyState> :
        <table className="table">
          <thead><tr><th style={{ width: 34 }} aria-label="Type" /><th>Device</th><th style={{ width: 190 }}>Connection</th><th style={{ width: 150 }}>Upstream driver</th><th style={{ width: 170 }}>Squawk status</th></tr></thead>
          <tbody>{list.slice(0, 400).map(x => { const I = Icon(x.kind); return <tr key={x.id} className={cx(focus === x.id && 'is-selected')} onClick={() => setFocus(x.id)} style={{ cursor: 'pointer' }}>
            <td><I size={14} className="faint" /></td>
            <td><strong style={{ fontWeight: 550 }}>{x.vendor} {x.model}</strong>{x.variant && <span className="faint"> {x.variant}</span>}</td>
            <td className="muted small">{x.iface}</td><td className="muted small">{x.upstream}</td>
            <td><Badge tone={TONE[x.status]} dot>{x.statusText}</Badge></td>
          </tr>; })}</tbody>
        </table>}
        {list.length > 400 && <p className="faint small" style={{ padding: '8px 14px' }}>Showing 400 of {list.length}. Search to narrow the list.</p>}
      </div>
      <aside className="inspector" aria-label="Device details">
        {d ? <>
          <div className="inspector-head"><span className="grow">{d.vendor} {d.model}</span></div>
          <div className="inspector-body" style={{ paddingTop: 12 }}>
            <Badge tone={TONE[d.status]} dot>{d.statusText}</Badge>
            <p className="small">{d.notes}</p>
            <dl className="kv"><dt>Type</dt><dd>{d.kind === 'dmr' ? 'DMR (digital)' : d.kind === 'sdr' ? 'SDR receiver' : 'Analog'}</dd><dt>Connection</dt><dd>{d.iface}</dd><dt>Upstream</dt><dd>{d.upstream}</dd>{d.evidence && <><dt>Evidence</dt><dd className="mono small">{d.evidence}</dd></>}</dl>
          </div>
        </> : <EmptyState icon={<CircleHelp size={20} />} title="What the statuses mean">Select a device for details.</EmptyState>}
        <div className="inspector-body" style={{ paddingTop: 12 }}>
          <Callout tone="green"><strong>Tested on hardware:</strong> a recorded, supervised test on that model with Squawk.</Callout>
          <Callout tone="teal"><strong>Experimental:</strong> Squawk drives the upstream driver; no hardware test yet.</Callout>
          <Callout><strong>Upstream only:</strong> the upstream project lists it; Squawk has not tried it.</Callout>
          <p className="faint small">An upstream driver is not a Squawk verification. Results vary with firmware, region, hardware revision and cable.</p>
        </div>
      </aside>
    </div>
  </div>;
}
