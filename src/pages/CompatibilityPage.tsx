/**
 * Compatibility catalogue. Four separate claims, never merged:
 * - upstream driver: CHIRP or QDMR has a driver (their claim, not ours);
 * - Squawk integration: Squawk can drive that driver (read, decode, plan) without hardware proof;
 * - hardware-tested: a recorded supervised test on real hardware (docs/evidence, test protocol);
 * - unsupported: no path in Squawk today.
 */
import { useMemo, useState } from 'react';
import { Activity, BadgeCheck, CircleHelp, Cpu, Radio, RadioTower } from 'lucide-react';
import inventory from '../../docs/compatibility/chirp-inventory-86e9d31.json';
import qdmrModels from '../../docs/evidence/phase-2/e2e/dmr-models.json';
import { Badge, EmptyState, InspectorSection, Resizer, SearchInput, Segmented, Select, cx, usePaneWidth } from '../ui/kit';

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
const MEANING: Record<Status, string> = {
  tested: 'A recorded, supervised test on that model with Squawk. Only what was tested is claimed.',
  integration: 'Squawk drives the upstream driver (read, back up, decode, plan), but nobody has tested this model with Squawk yet.',
  upstream: 'The upstream project lists it; Squawk has not tried it.',
  unsupported: 'CHIRP handles it as a file format only; there is no radio connection.',
};
const KIND_LABEL: Record<Kind, string> = { analog: 'Analog', dmr: 'DMR (digital)', sdr: 'SDR receiver' };

/** Only the statuses that change what you can do get a badge; the common case stays quiet. */
function StatusCell({ d }: { d: Device }) {
  if (d.status === 'tested') return <Badge tone="green" dot>{d.statusText}</Badge>;
  if (d.status === 'unsupported') return <span className="status-quiet coral">{d.statusText}</span>;
  return <span className="status-quiet">{d.statusText}</span>;
}

export function CompatibilityPage() {
  const all = useMemo(build, []);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'all' | Kind>('all');
  const [status, setStatus] = useState<'' | Status>('');
  const [focus, setFocus] = useState<string | null>(null);
  const [inspW, setInspW] = usePaneWidth('squawk.compat.w', 340, 280, 520);
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter(d => (kind === 'all' || d.kind === kind) && (!status || d.status === status) &&
      words.every(w => `${d.vendor} ${d.model} ${d.variant ?? ''} ${d.upstream}`.toLowerCase().includes(w)));
  }, [all, q, kind, status]);
  const groups = useMemo(() => {
    const tested = list.filter(d => d.status === 'tested');
    const rest = list.filter(d => d.status !== 'tested');
    const byVendor = new Map<string, Device[]>();
    for (const d of rest) byVendor.set(d.vendor, [...(byVendor.get(d.vendor) ?? []), d]);
    const out: { key: string; label: string; rows: Device[]; pinned?: boolean }[] = [];
    if (tested.length) out.push({ key: '__tested', label: 'Tested with Squawk on real hardware', rows: tested, pinned: true });
    for (const [v, rows] of [...byVendor.entries()].sort((a, b) => a[0].localeCompare(b[0]))) out.push({ key: v, label: v, rows });
    return out;
  }, [list]);
  const d = all.find(x => x.id === focus) ?? null;
  const count = (k: 'all' | Kind) => all.filter(x => k === 'all' || x.kind === k).length;
  const tested = all.filter(x => x.status === 'tested').length;
  const Icon = (k: Kind) => k === 'dmr' ? RadioTower : k === 'sdr' ? Activity : Radio;
  let shown = 0;

  return <div className="work-fill">
    <div className="page-toolbar">
      <div className="compat-search"><SearchInput placeholder={`Search ${all.length} radios and receivers by vendor or model`} value={q} onChange={e => setQ(e.target.value)} aria-label="Search devices" /></div>
      <Segmented label="Device type" value={kind} onChange={setKind} options={[{ id: 'all', label: `All ${count('all')}` }, { id: 'analog', label: `Analog ${count('analog')}` }, { id: 'dmr', label: `DMR ${count('dmr')}` }, { id: 'sdr', label: `SDR ${count('sdr')}` }]} />
      <Select size="sm" value={status} onChange={e => setStatus(e.target.value as '' | Status)} aria-label="Squawk status" style={{ width: 200 }}>
        <option value="">Any status</option><option value="tested">Tested on hardware</option><option value="integration">Experimental in Squawk</option><option value="upstream">Upstream only</option><option value="unsupported">No radio path</option>
      </Select>
      <span className="spacer" />
      <span className="faint small hide-narrow">{list.length === all.length ? `${tested} tested on hardware` : `${list.length} shown`}</span>
    </div>
    <div className="library-body">
      <div className="table-wrap library-grid">
        {list.length === 0 ? <EmptyState icon={<Cpu size={20} />} title="No device matches">Try the vendor or model name, or clear the filters.</EmptyState> :
        <table className="table compat-table">
          <thead><tr><th>Device</th><th style={{ width: 200 }}>Connection</th><th className="col-upstream" style={{ width: 160 }}>Upstream driver</th><th style={{ width: 160 }}>With Squawk</th></tr></thead>
          <tbody>{groups.map(g => {
            if (shown >= 400) return null;
            const rows = g.rows.slice(0, 400 - shown); shown += rows.length;
            return [<tr key={`g-${g.key}`} className={cx('group-row', g.pinned && 'pinned')}><td colSpan={4}>{g.pinned && <BadgeCheck size={14} />}{g.label}<span className="faint"> {g.rows.length}</span></td></tr>,
              ...rows.map(x => { const I = Icon(x.kind); return <tr key={x.id} className={cx(focus === x.id && 'is-selected')} onClick={() => setFocus(x.id)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFocus(x.id); } }} style={{ cursor: 'pointer' }}>
                <td><span className="dev-name"><I size={15} className="faint" /><span>{g.pinned ? `${x.vendor} ` : ''}{x.model}</span>{x.variant && <span className="faint">{x.variant}</span>}</span></td>
                <td className="muted">{x.iface}</td><td className="muted col-upstream">{x.upstream}</td>
                <td><StatusCell d={x} /></td>
              </tr>; })];
          })}</tbody>
        </table>}
        {list.length > 400 && <p className="pane-note">Showing 400 of {list.length}. Search to narrow the list.</p>}
      </div>
      <Resizer pane="after" value={inspW} onChange={setInspW} min={280} max={520} initial={340} label="Resize the details panel" />
      <aside className="inspector" aria-label="Device details" style={{ width: inspW }}>
        {d ? <>
          <div className="inspector-head"><span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.vendor} {d.model}</span></div>
          <div className={cx('status-block', `status-${d.status}`)}>
            <div className="row"><strong>{d.statusText}</strong></div>
            <p>{d.notes}</p>
          </div>
          <InspectorSection title="Details">
            <dl className="kv"><dt>Type</dt><dd>{KIND_LABEL[d.kind]}</dd>{d.variant && <><dt>Variant</dt><dd>{d.variant}</dd></>}<dt>Connection</dt><dd>{d.iface}</dd><dt>Upstream driver</dt><dd>{d.upstream}</dd>{d.evidence && <><dt>Evidence</dt><dd className="mono small">{d.evidence}</dd></>}</dl>
          </InspectorSection>
        </> : <div className="inspector-body" style={{ paddingTop: 18 }}>
          <div className="empty-icon"><CircleHelp size={20} /></div>
          <h3 style={{ font: '600 var(--fs-md)/1.3 var(--font-display)' }}>Is my radio supported?</h3>
          <p className="muted small">Search for the vendor or model, then select it to see exactly what Squawk can do with it today.</p>
        </div>}
        <InspectorSection title="What the statuses mean" open={!d}>
          <dl className="legend">{(['tested', 'integration', 'upstream', 'unsupported'] as Status[]).map(st => <div key={st}><dt><span className={cx('dot', st === 'tested' ? 'dot-green' : st === 'integration' ? 'dot-teal' : st === 'unsupported' ? 'dot-coral' : '')} />{st === 'tested' ? 'Tested on hardware' : st === 'integration' ? 'Experimental' : st === 'upstream' ? 'Upstream only' : 'No radio path'}</dt><dd>{MEANING[st]}</dd></div>)}</dl>
          <p className="faint small">An upstream driver is not a Squawk verification. Results vary with firmware, region, hardware revision and cable.</p>
        </InspectorSection>
        <div className="dock-space" aria-hidden="true" />
      </aside>
    </div>
  </div>;
}
