/**
 * Digital studio: DMR codeplug editing. The left rail navigates entities (and the write plan
 * and conversion views) and holds the codeplug import and read; the centre edits the selected
 * entity in a dense table. Writes stay disabled for every DMR radio.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, CircleOff, Contact, FileUp, Fingerprint, HardDriveDownload, Layers, ListTree, LockKeyhole, Plus, RadioTower, RefreshCw, Rows3, Trash2, Usb, X } from 'lucide-react';
import type { Admit, Channel, ContactKind, RadioProfile } from '../domain/types';
import { ADMITS } from '../domain/types';
import { validateProfile } from '../domain/validation';
import { describeError } from '../domain/adapterErrors';
import {
  DmrEditError, addContact, addGroupList, addRadioId, addZone, addZoneMember, makeReceiveOnly, matches, referencesTo, removeContact, removeGroupList,
  removeRadioId, removeZone, removeZoneMember, renameGroupList, renameZone, setDefaultRadioId, toggleGroupMember, updateContact, updateDmrChannel, updateRadioId,
  type ZoneSide,
} from '../domain/dmrEdit';
import { ConfirmDialog } from '../radio/ConfirmDialog';
import { ModelPicker } from '../radio/ModelPicker';
import {
  bytesToBase64, readConfirmationPhrase,
  type ApprovalReceipt, type Candidate, type ChirpStatus, type ConversionPreview, type DeviceBinding, type DmrClient, type EntityRow, type ModelInfo, type Preview, type ProfileSummary, type RadioClient,
} from '../services/radio';
import { Badge, Button, Callout, FileButton, Freq, IconButton, Input, Progress, SearchInput, Select, Resizer, usePaneWidth } from '../ui/kit';

type Tone = 'neutral' | 'teal' | 'green' | 'amber' | 'coral';
const short = (sha: string) => `${sha.slice(0, 12)}…`;
const ROW_LIMIT = 200;
const KIND_LABEL: Record<ContactKind, string> = { group: 'Group call', private: 'Private call', 'all-call': 'All call' };
const ADMIT_LABEL: Record<Admit, string> = { always: 'Always', 'channel-free': 'Channel free', 'color-code': 'Color code' };
type View = 'channels' | 'contacts' | 'groups' | 'radioIds' | 'zones' | 'plan' | 'convert';
const INTRO = {
  channels: 'DMR settings for each channel: colour code, time slot, the contact it calls, the RX group list it listens to and the ID it transmits. Frequencies, analog channels and transmit settings are edited in the channel library.',
  contacts: 'Talkgroups and people your radio can call. A group call reaches everyone on a talkgroup; a private call reaches one radio.',
  groups: 'RX group lists: the extra talkgroups a channel listens to besides its own contact.',
  radioIds: 'Your own DMR IDs. They identify your radio on the network and are personal data: Squawk never logs them or sends them anywhere.',
  zones: 'Zones are folders of channels on the radio. List B is used by radios with dual-watch zones (for example AnyTone); other radios ignore it.',
};
function offsetLabel(c: Channel) {
  if (c.txMHz === null) return null;
  const d = Math.round((c.txMHz - c.rxMHz) * 1e6);
  if (d === 0) return 'simplex';
  const a = Math.abs(d);
  return `${d > 0 ? '+' : '−'}${a >= 1e6 ? `${+(a / 1e6).toFixed(4)} MHz` : `${+(a / 1e3).toFixed(1)} kHz`}`;
}
const levelTone = (l: string): Tone => l === 'error' ? 'coral' : l === 'warning' ? 'amber' : 'neutral';

/** Text input that commits on blur or Enter, and reverts if the edit is refused. */
function EditableText({ value, label, onCommit, className = 'cell-input', type = 'text', width }: { value: string | number; label: string; onCommit: (v: string) => boolean; className?: string; type?: string; width?: number }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => { if (draft !== String(value) && !onCommit(draft)) setDraft(String(value)); };
  return <input className={className} type={type} value={draft} aria-label={label} style={width ? { width } : undefined} onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setDraft(String(value)); (e.target as HTMLInputElement).blur(); } }} />;
}

export function DigitalPage({ profile, onChange, dmr, radio, notify, onOpenProfile, onStatus, onViewChange }: {
  profile: RadioProfile; onChange: (next: RadioProfile) => void; dmr: DmrClient | null; radio: RadioClient | null;
  notify: (m: string) => void; onOpenProfile: (profileId: string) => void;
  /** Reports the QDMR worker state to the status bar. */
  onStatus?: (s: ChirpStatus) => void;
  /** Reports which part of the codeplug is open, for the assistant's context. */
  onViewChange?: (view: string) => void;
}) {
  const native = dmr !== null && radio !== null;
  const [railW, setRailW] = usePaneWidth('squawk.dmrrail.w', 248, 220, 440);
  const [status, setStatus] = useState<ChirpStatus | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [codeplugs, setCodeplugs] = useState<(ProfileSummary & { model: string })[]>([]);
  const [binding, setBinding] = useState<DeviceBinding | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [file, setFile] = useState<{ name: string; b64: string; yaml: boolean } | null>(null);
  const [importModel, setImportModel] = useState('');
  const [ports, setPorts] = useState<Candidate[] | null>(null);
  const [port, setPort] = useState('');
  const [readModel, setReadModel] = useState('');
  /** Result of the last radio read, shown under the Read button. */
  const [readOutcome, setReadOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRead, setConfirmRead] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [view, setView] = useState<View>('channels');
  useEffect(() => { onViewChange?.(view); }, [view, onViewChange]);
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [receipt, setReceipt] = useState<ApprovalReceipt | null>(null);
  const [convertTarget, setConvertTarget] = useState('');
  const [conversion, setConversion] = useState<ConversionPreview | null>(null);
  const modelIds = useMemo(() => new Set(models.map(m => m.id)), [models]);
  const issues = useMemo(() => validateProfile(profile).filter(i => i.level === 'error'), [profile]);
  const boundToQdmr = binding?.adapterId === 'qdmr';

  const refresh = useCallback(async () => {
    if (!radio) return;
    const list = (await radio.profiles()).filter(p => p.id.startsWith('radio-'));
    const bound = await Promise.all(list.map(async p => ({ p, b: await radio.binding(p.id) })));
    setCodeplugs(bound.filter(x => x.b?.adapterId === 'qdmr').map(x => ({ ...x.p, model: x.b!.model })));
  }, [radio]);

  useEffect(() => {
    if (!dmr) return;
    let live = true;
    (async () => {
      const s = await dmr.status();
      if (!live) return;
      setStatus(s); onStatus?.(s);
      if (s.ready) setModels(await dmr.models().catch(() => []));
      await refresh();
    })().catch(e => notify(describeError(e)));
    let unlisten: (() => void) | undefined;
    import('@tauri-apps/api/event').then(({ listen }) => listen<{ done: number; total: number }>('dmr-progress', e => setProgress(e.payload)).then(u => { unlisten = u; })).catch(() => undefined);
    return () => { live = false; unlisten?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dmr, refresh, notify]);

  useEffect(() => {
    setPreview(null); setReceipt(null); setConversion(null);
    if (!radio || !profile.id.startsWith('radio-')) { setBinding(null); return; }
    radio.binding(profile.id).then(setBinding).catch(() => setBinding(null));
  }, [radio, profile.id]);
  useEffect(() => { if (!boundToQdmr && (view === 'plan' || view === 'convert')) setView('channels'); }, [boundToQdmr, view]);

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    try { return await fn(); } catch (e) { notify(`${label} failed: ${describeError(e)}`); return undefined; } finally { setBusy(null); setProgress(null); }
  }

  /** Applies a pure edit; a refused edit is explained and changes nothing. */
  function edit(fn: (p: RadioProfile) => RadioProfile): boolean {
    try { onChange(fn(profile)); setPreview(null); setReceipt(null); return true; }
    catch (e) { notify(e instanceof DmrEditError ? e.message : describeError(e)); return false; }
  }

  async function chooseFile(f: File | undefined) {
    setFile(null);
    if (!f || !dmr) return;
    if (f.size > 16 * 1024 * 1024) { notify('That file is larger than 16 MiB and is not a codeplug.'); return; }
    const b64 = bytesToBase64(new Uint8Array(await f.arrayBuffer()));
    const id = await run('Identify codeplug', () => dmr.identify(b64));
    if (id) setFile({ name: f.name, b64, yaml: (id.metadata as { format?: string }).format === 'qdmr-yaml' });
  }

  async function doImport() {
    if (!dmr || !file) return;
    const r = await run('Import', () => dmr.importCodeplug(file.b64, importModel));
    if (!r) return;
    notify(`Original codeplug stored as immutable backup ${short(r.backup.sha256)} and decoded into “${r.profile.name}” (${r.profile.channels.length} channels, ${r.profile.contacts.length} contacts${r.unmapped.length ? `, ${r.unmapped.length} entries kept but not editable` : ''}).`);
    setFile(null); await refresh(); onOpenProfile(r.profile.id);
  }

  async function doRead(typed: string) {
    setConfirmRead(false);
    setReadOutcome(null);
    if (!dmr) return;
    setBusy('Read radio');
    try {
      const r = await dmr.readRadio(port, readModel, typed);
      const msg = `Codeplug read. Original stored as immutable backup ${short(r.backup.sha256)}; editable copy “${r.profile.name}”.`;
      setReadOutcome({ ok: true, text: msg });
      notify(msg);
      await refresh(); onOpenProfile(r.profile.id);
    } catch (e) {
      // Shown next to the Read button and in the activity history.
      setReadOutcome({ ok: false, text: describeError(e) });
      notify(`Read radio failed: ${describeError(e)}`);
    } finally { setBusy(null); setProgress(null); }
  }

  async function doPreview() {
    if (!radio) return;
    setPreview(null); setReceipt(null);
    const p = await run('Codeplug preview', () => radio.preview(profile.id));
    if (p) setPreview(p);
  }

  async function doApprove(typed: string) {
    setConfirmApprove(false);
    if (!radio || !preview?.plan) return;
    const r = await run('Approve plan', () => radio.approve(preview.plan!.id, typed));
    if (r) { setReceipt(r); notify('Plan approved and recorded in the audit log. Writing to the radio is still disabled in this build.'); }
  }

  async function doConvert() {
    if (!dmr) return;
    setConversion(null);
    const c = await run('Conversion preview', () => dmr.convertPreview(profile.id, convertTarget));
    if (c) setConversion(c);
  }

  const contactName = (id?: string) => profile.contacts.find(c => c.id === id)?.name ?? id ?? '—';
  const channelName = (id: string) => profile.channels.find(c => c.id === id)?.name ?? id;
  const entityLabel = (key: string) => {
    const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    const name = kind === 'channel' ? profile.channels.find(c => c.id === id)?.name : kind === 'contact' ? profile.contacts.find(c => c.id === id)?.name
      : kind === 'groupList' ? profile.groupLists.find(g => g.id === id)?.name : kind === 'radioId' ? profile.radioIds.find(r => r.id === id)?.name
      : kind === 'zone' ? profile.zones.find(z => z.id === id)?.name : undefined;
    return kind === 'settings' ? 'Radio settings' : `${kind} ${name ? `“${name}”` : id}`;
  };
  /** Replaces the core's raw entity reference ("channel ch2") with its name. */
  const findingText = (f: { key?: string; text: string }) => {
    if (!f.key) return f.text;
    const i = f.key.indexOf(':');
    const raw = f.key.startsWith('settings:') ? 'the radio settings block' : `${f.key.slice(0, i)} ${f.key.slice(i + 1)}`;
    return f.text.startsWith(raw) ? entityLabel(f.key) + f.text.slice(raw.length) : `${entityLabel(f.key)}: ${f.text}`;
  };
  const errors = preview?.findings.filter(f => f.level === 'error') ?? [];
  const canRead = native && status?.ready && port && modelIds.has(readModel) && !busy;
  const ENTITIES: { id: View; label: string; icon: typeof Rows3; count: number }[] = [
    { id: 'channels', label: 'Channels', icon: Rows3, count: profile.channels.length },
    { id: 'contacts', label: 'Contacts', icon: Contact, count: profile.contacts.length },
    { id: 'groups', label: 'RX group lists', icon: ListTree, count: profile.groupLists.length },
    { id: 'radioIds', label: 'Radio IDs', icon: Fingerprint, count: profile.radioIds.length },
    { id: 'zones', label: 'Zones', icon: Layers, count: profile.zones.length },
  ];
  const entityView = view !== 'plan' && view !== 'convert';
  const title = { channels: 'Channels', contacts: 'Contacts', groups: 'RX group lists', radioIds: 'Radio IDs', zones: 'Zones', plan: 'Write plan', convert: 'Conversion preview' }[view];

  return <div className="split">
    <aside className="rail" aria-label="Codeplug" style={{ width: railW }}>
      <nav className="entity-nav" aria-label="DMR entities">
        {ENTITIES.map(e => { const I = e.icon; return <button key={e.id} aria-current={view === e.id} onClick={() => setView(e.id)}><I size={15} />{e.label}<span className="count">{e.count}</span></button>; })}
        {native && boundToQdmr && <>
          <div className="nav-label" style={{ padding: '10px 10px 4px' }}>Codeplug</div>
          <button aria-current={view === 'plan'} onClick={() => setView('plan')}><LockKeyhole size={15} />Write plan{preview?.plan ? <span className="count">{preview.changedMemories}</span> : null}</button>
          <button aria-current={view === 'convert'} onClick={() => setView('convert')}><ArrowLeftRight size={15} />Conversion preview</button>
        </>}
      </nav>

      {!native && <div className="rail-section"><Callout>Importing and reading codeplugs run in the Squawk desktop app, which supervises the QDMR worker. In this browser preview you can edit the DMR entities of the local profile only.</Callout></div>}
      {native && status && !status.ready && <div className="rail-section"><Callout tone="amber" role="alert">QDMR is not set up: {status.missing.join('; ') || status.error?.message || 'worker unavailable'}. Install QDMR 0.15.1, run <code>scripts/qdmr-dev-setup.sh</code>, then reopen this page.</Callout></div>}

      {native && codeplugs.length > 0 && <div className="rail-section">
        <h2><RadioTower size={14} /> DMR codeplugs</h2>
        <div className="stack" style={{ gap: 4 }}>{codeplugs.map(c => <button key={c.id} type="button" className="port" role="radio" aria-checked={c.id === profile.id} onClick={() => c.id !== profile.id && onOpenProfile(c.id)}>
          <RadioTower size={15} /><span className="grow" style={{ minWidth: 0 }}><span style={{ display: 'block', fontWeight: 550, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span><span className="port-sub">{c.model} · revision {c.headRevision}</span></span>
        </button>)}</div>
      </div>}

      {native && <details className="rail-disclosure" open={codeplugs.length === 0 || !!file}>
        <summary><FileUp size={15} /> Import a codeplug</summary>
        <div className="rail-disclosure-body">
        <p className="small muted">A binary codeplug or a QDMR YAML file. Stored unchanged as an immutable backup, then decoded. Binary codeplugs do not name their radio: choose the exact model.</p>
        <FileButton label={file ? file.name : 'Choose a codeplug file…'} accept=".dfu,.bin,.rdt,.yaml,.yml,application/octet-stream" disabled={!status?.ready || !!busy} onFile={chooseFile} icon={<FileUp size={15} />} />
        {file && <>
          <p className="small muted">{file.yaml ? 'QDMR YAML. It is checked by encoding it for the model you choose; anything that model cannot hold is not imported.' : 'Binary codeplug. Choose the model it was read from; a wrong model is rejected or decodes as nonsense.'}</p>
          <ModelPicker id="dmr-import-model" label="Radio model (QDMR)" example="gd77" models={models} value={importModel} onChange={setImportModel} />
          <Button variant="primary" disabled={!modelIds.has(importModel) || !!busy} loading={busy === 'Import'} icon={<FileUp size={14} />} onClick={doImport}>Import and back up</Button>
        </>}
        </div>
      </details>}

      {native && <details className="rail-disclosure" open={codeplugs.length === 0 || !!ports || busy === 'Read radio' || !!readOutcome}>
        <summary><Usb size={15} /> Read a DMR radio</summary>
        <div className="rail-disclosure-body">
        <div><Badge tone="amber">Experimental</Badge></div>
        <p className="small muted">Reads the codeplug with <code>dmrconf read</code> and does not change the radio. Reading is experimental and not verified on any hardware. An analog radio such as a Baofeng UV-5R or BF-F8HP is read on My radios instead.</p>
        <Button disabled={!status?.ready || !!busy} loading={busy === 'Find ports'} icon={<RefreshCw size={14} />} onClick={async () => { const p = await run('Find ports', () => dmr.discover()); if (p) { setPorts(p); setPort(''); } }}>{ports ? 'Look again' : 'Find serial ports'}</Button>
        {ports && (ports.length === 0 ? <p className="small muted">No serial ports found. Connect the programming cable and try again.</p> :
          <div className="stack" style={{ gap: 6 }} role="radiogroup" aria-label="Serial port">{ports.map(p => <button key={p.port} type="button" role="radio" aria-checked={port === p.port} className="port" onClick={() => setPort(p.port)}>
            <Usb size={15} /><span className="grow" style={{ minWidth: 0 }}><span className="port-name" style={{ display: 'block' }} data-private>{p.port}</span><span className="port-sub">{p.description}</span></span>
            {p.permission === 'denied' ? <Badge tone="coral">No permission</Badge> : null}
          </button>)}</div>)}
        <ModelPicker id="dmr-read-model" label="Radio model (QDMR)" example="gd77" models={models} value={readModel} onChange={setReadModel} />
        <Button variant="primary" disabled={!canRead} icon={<HardDriveDownload size={14} />} onClick={() => setConfirmRead(true)}>Read radio…</Button>
        {busy === 'Read radio' && <div className="stack" style={{ gap: 6 }}>
          <Progress label="Read progress" indeterminate />
          <div className="row"><span className="small muted grow">{progress ? 'Reading with dmrconf…' : 'Starting…'}</span><Button size="sm" variant="ghost" icon={<X size={13} />} onClick={() => dmr.cancel()}>Cancel</Button></div>
        </div>}
        {readOutcome && <Callout tone={readOutcome.ok ? 'green' : 'coral'} role={readOutcome.ok ? 'status' : 'alert'}><strong>{readOutcome.ok ? 'Read complete.' : 'Read failed.'}</strong> {readOutcome.text}</Callout>}
        </div>
      </details>}

      {native && status?.ready && <div className="rail-section rail-foot"><p className="faint small">Using {status.upstream?.name} {status.upstream?.version} ({status.upstream?.license}) through the supervised worker, contract v{status.contract}. {models.length} radio models known to QDMR; QDMR support is not Squawk verification, and re-encoding is not lossless for every radio: Squawk blocks any setting that would change without an edit.</p></div>}
    </aside>
    <Resizer pane="before" value={railW} onChange={setRailW} min={220} max={440} initial={248} label="Resize the side panel" />

    <section className="center" aria-label={title}>
      <div className="page-toolbar">
        <h2 style={{ font: '600 var(--fs-lg)/1 var(--font-display)' }}>{title}</h2>
        {entityView && <span className="faint tabular">{ENTITIES.find(e => e.id === view)?.count}</span>}
        <span className="grow" />
        {boundToQdmr ? <Badge tone="teal" title="Edits here are checked against this codeplug before any write">{binding!.model.replace(/^qdmr:/, '').toUpperCase()} codeplug</Badge> : <Badge title="This profile is not bound to a radio codeplug; open one from the list on the left to prepare a write">Local profile</Badge>}
        {entityView && <SearchInput size="sm" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search names and DMR IDs" aria-label="Search DMR entities" style={{ width: 240 }} />}
      </div>
      <div className="center-pad">
        {entityView && <p className="entity-intro">{INTRO[view as keyof typeof INTRO]}</p>}
        {view === 'channels' && <ChannelsTab profile={profile} query={query} edit={edit} contactName={contactName} />}
        {view === 'contacts' && <ContactsTab profile={profile} query={query} edit={edit} />}
        {view === 'groups' && <GroupsTab profile={profile} query={query} edit={edit} contactName={contactName} />}
        {view === 'radioIds' && <RadioIdsTab profile={profile} query={query} edit={edit} />}
        {view === 'zones' && <ZonesTab profile={profile} query={query} edit={edit} channelName={channelName} />}

        {view === 'plan' && native && boundToQdmr && <>
          <Callout tone="amber" icon={<LockKeyhole size={15} />}><strong>Radio writes are disabled.</strong> Squawk imports, backs up and edits DMR codeplugs with QDMR and prepares a verified write plan, but it will not write to a DMR radio until an operator-supervised physical test has passed.</Callout>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <div className="grow">
              <h3 style={{ font: '600 var(--fs-lg)/1.3 var(--font-display)' }}>{preview ? (preview.plan ? `${preview.changedMemories} codeplug entit${preview.changedMemories === 1 ? 'y' : 'ies'} would change` : 'No plan created') : 'Preview codeplug changes'}</h3>
              <p className="small muted" style={{ marginTop: 4 }}>Encodes this profile into the original codeplug with QDMR, decodes the result independently and checks every entity: anything you did not edit must be identical. Nothing is written.</p>
              {preview?.plan && <p className="mono faint small" style={{ marginTop: 4 }}>plan {preview.plan.id} · original {short(preview.plan.baseSha256)} · candidate {short(preview.plan.candidateSha256)} · revision {preview.plan.profileRevision}</p>}
            </div>
            {preview && (errors.length ? <Badge tone="coral" dot>Blocked</Badge> : preview.plan ? <Badge tone="green" dot>Checks passed</Badge> : null)}
          </div>
          <div className="row"><Button disabled={!!busy || issues.length > 0} icon={<RefreshCw size={14} />} onClick={doPreview}>{preview ? 'Preview again' : 'Preview changes'}</Button>
            {issues.length > 0 && <span className="small muted">Fix the {issues.length} validation error{issues.length === 1 ? '' : 's'} first.</span>}</div>
          {busy === 'Codeplug preview' && <Progress label="Building the codeplug preview" indeterminate />}
          {preview && <>
            {preview.findings.length > 0 && <div className="stack" style={{ gap: 6 }}>{preview.findings.map((f, i) => <Callout key={i} tone={levelTone(f.level)}>{findingText(f)}</Callout>)}</div>}
            {preview.diff.entities && preview.diff.entities.length > 0 && <EntityDiff rows={preview.diff.entities} label={entityLabel} />}
            {preview.plan && <div className="row">
              <Button disabled={!preview.confirmationPhrase || !!receipt} icon={<LockKeyhole size={14} />} onClick={() => setConfirmApprove(true)}>{receipt ? 'Approved' : 'Approve plan…'}</Button>
              <Button variant="primary" disabled title="Radio writes are disabled in this build" icon={<HardDriveDownload size={14} />}>Write to radio (disabled in this build)</Button>
            </div>}
            {receipt && <p className="small muted">Approval recorded (binding {short(receipt.bindingSha256)}, expires in {receipt.expiresInSeconds} s). Radio writes stay disabled until Squawk passes an operator-supervised write and readback test on a physical DMR radio. To change a radio today, export the original from My radios and use upstream QDMR.</p>}
          </>}
        </>}

        {view === 'convert' && native && boundToQdmr && <>
          <p className="small muted">Shows what this codeplug would lose on another radio model. Vendor-specific settings rarely carry over. Nothing is stored.</p>
          <div className="row" style={{ alignItems: 'flex-end', maxWidth: 560 }}>
            <div className="grow"><ModelPicker id="dmr-convert-model" example="gd77" models={models.filter(m => m.id !== binding?.model)} value={convertTarget} onChange={setConvertTarget} label="Target radio model (QDMR)" /></div>
            <Button disabled={!modelIds.has(convertTarget) || !!busy || issues.length > 0} icon={<ArrowLeftRight size={14} />} onClick={doConvert}>Preview conversion</Button>
          </div>
          {conversion && <div className="stack">
            <p className="small">{conversion.sourceModel} → {conversion.targetModel}: {conversion.dropped.length} entr{conversion.dropped.length === 1 ? 'y' : 'ies'} would be dropped, {conversion.changed.length} would differ, {conversion.added.length} would be added.</p>
            {conversion.findings.length === 0 ? <Callout tone="green">No portability problems found in the entities Squawk maps. Review the radio settings in QDMR anyway.</Callout>
              : conversion.findings.map((f, i) => <Callout key={i} tone={levelTone(f.level)}>{findingText(f)}</Callout>)}
            {conversion.dropped.length > 0 && <p className="small muted">Dropped: {conversion.dropped.slice(0, 12).map(entityLabel).join(', ')}{conversion.dropped.length > 12 ? ', …' : ''}</p>}
          </div>}
        </>}

        {entityView && issues.length > 0 && <div className="stack" style={{ gap: 6 }}>{issues.slice(0, 8).map((i, n) => <Callout key={n} tone="coral">{i.detail}</Callout>)}{issues.length > 8 && <p className="small muted">…and {issues.length - 8} more.</p>}</div>}
      </div>
      <div className="page-foot">
        <span className="tabular">{profile.channels.length} channels ({profile.channels.filter(c => c.mode === 'DMR').length} DMR) · {profile.contacts.length} contacts · {profile.groupLists.length} RX groups · {profile.radioIds.length} radio ID{profile.radioIds.length === 1 ? '' : 's'} · {profile.zones.length} zones</span>
        <span className="grow" />
        <Badge tone={issues.length ? 'coral' : 'green'} dot title="Validation is not legal or hardware compatibility approval.">{issues.length ? `${issues.length} validation error${issues.length === 1 ? '' : 's'}` : 'Validation passed'}</Badge>
        <span className="faint hide-narrow" title="Analog settings and transmit frequencies are edited in the channel library.">Validation is not legal or hardware compatibility approval.</span>
      </div>
    </section>

    {confirmRead && <ConfirmDialog title="Read codeplug from radio" mode="click" phrase={readConfirmationPhrase(readModel, port)} confirmLabel="Read radio" onCancel={() => setConfirmRead(false)} onConfirm={doRead}>
      <p>Squawk will run <code>dmrconf read</code> for <strong>{readModel}</strong> on <code className="mono" data-private>{port}</code>. This reads the codeplug and does not change the radio. The complete original is stored before anything is decoded.</p>
      <p className="small muted">Experimental: no DMR radio has been verified with Squawk on physical hardware. Use the cable you would use with QDMR. Do not disconnect during the read.</p>
    </ConfirmDialog>}
    {confirmApprove && preview?.plan && preview.confirmationPhrase && <ConfirmDialog title="Approve codeplug write plan" phrase={preview.confirmationPhrase} confirmLabel="Approve plan" onCancel={() => setConfirmApprove(false)} onConfirm={doApprove}>
      <p>You are approving plan <code className="mono">{preview.plan.id}</code> for <strong>{preview.plan.model}</strong>, bound to original {short(preview.plan.baseSha256)}, candidate {short(preview.plan.candidateSha256)} and profile revision {preview.plan.profileRevision}. Any change to these invalidates the approval. It expires after two minutes.</p>
      <p className="small muted">This build cannot write to radios; approving records your review in the audit log.</p>
    </ConfirmDialog>}
  </div>;
}

type Edit = (fn: (p: RadioProfile) => RadioProfile) => boolean;
const Limited = ({ shown, total }: { shown: number; total: number }) => total > shown ? <p className="small muted">Showing {shown} of {total}. Refine the search to see more.</p> : null;
const Empty = ({ what, query }: { what: string; query?: string }) => query
  ? <p className="small muted">No {what} match “{query}”.</p>
  : <p className="entity-empty">No {what} yet. Add the first one below.</p>;

function DeleteButton({ label, refs, onDelete }: { label: string; refs: string[]; onDelete: () => void }) {
  return <IconButton label={refs.length ? `${label} is used by ${refs.slice(0, 3).join(', ')}${refs.length > 3 ? '…' : ''}` : `Remove ${label}`} icon={<Trash2 size={14} />} disabled={refs.length > 0} onClick={onDelete} />;
}

function ChannelsTab({ profile, query, edit, contactName }: { profile: RadioProfile; query: string; edit: Edit; contactName: (id?: string) => string }) {
  const rows = profile.channels.filter(c => matches(query, c.name, c.rxMHz, c.mode, contactName(c.contactId)));
  const shown = rows.slice(0, ROW_LIMIT);
  const dmrSelect = (c: Channel, field: 'contactId' | 'groupListId' | 'radioId', options: { id: string; name: string }[], none: string) =>
    <select className="cell-select" value={c[field] ?? ''} aria-label={`${c.name} ${field}`} onChange={e => edit(p => updateDmrChannel(p, c.id, { [field]: e.target.value || null }))}>
      <option value="">{none}</option>{options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select>;
  return <>
    <div className="table-wrap dmr-grid"><table className="table" style={{ tableLayout: 'fixed', minWidth: 760 }}>
      <colgroup><col style={{ width: '17%' }} /><col style={{ width: '13%' }} /><col style={{ width: '12%' }} /><col style={{ width: '7%' }} /><col style={{ width: '8%' }} /><col style={{ width: '12%' }} /><col style={{ width: '11%' }} /><col style={{ width: '10%' }} /><col style={{ width: '10%' }} /></colgroup>
      <thead><tr><th>Name</th><th>Receive</th><th>Transmit</th><th title="Colour code">CC</th><th title="Time slot">TS</th><th>Contact</th><th>RX group</th><th>Radio ID</th><th title="When the radio may transmit on this channel">Admit</th></tr></thead><tbody>
      {shown.map(c => <tr key={c.id}>
        <td className="ellipsis" title={c.name}><strong>{c.name}</strong></td><td><Freq mhz={c.rxMHz} unit={false} hzDigits={2} /></td>
        <td>{c.txMHz === null ? <Badge tone="green">RX only</Badge> : <span className="tx-cell"><Badge tone="amber" title={`Transmits on ${c.txMHz.toFixed(5)} MHz`}>{offsetLabel(c)}</Badge><IconButton label="Make receive-only" icon={<CircleOff size={14} />} onClick={() => edit(p => makeReceiveOnly(p, c.id))} /></span>}</td>
        {c.mode !== 'DMR' ? <td colSpan={6} className="faint">{c.mode} channel: edit in the channel library</td> : <>
          <td><EditableText type="number" value={c.colorCode ?? ''} label={`${c.name} color code`} onCommit={v => edit(p => updateDmrChannel(p, c.id, { colorCode: Number(v) }))} /></td>
          <td><select className="cell-select" value={c.timeSlot ?? ''} aria-label={`${c.name} time slot`} onChange={e => edit(p => updateDmrChannel(p, c.id, { timeSlot: Number(e.target.value) as 1 | 2 }))}>{c.timeSlot === undefined && <option value="">—</option>}<option value="1">1</option><option value="2">2</option></select></td>
          <td>{dmrSelect(c, 'contactId', profile.contacts, 'none')}</td>
          <td>{dmrSelect(c, 'groupListId', profile.groupLists, 'none')}</td>
          <td>{dmrSelect(c, 'radioId', profile.radioIds, 'default')}</td>
          <td><select className="cell-select" value={c.admit ?? ''} aria-label={`${c.name} admit criteria`} onChange={e => edit(p => updateDmrChannel(p, c.id, { admit: (e.target.value || null) as Admit | null }))}><option value="">—</option>{ADMITS.map(a => <option key={a} value={a}>{ADMIT_LABEL[a]}</option>)}</select></td>
        </>}
      </tr>)}
    </tbody></table></div>
    {rows.length === 0 && <Empty what="channels" query={query} />}<Limited shown={shown.length} total={rows.length} />
  </>;
}

function ContactsTab({ profile, query, edit }: { profile: RadioProfile; query: string; edit: Edit }) {
  const [name, setName] = useState(''); const [id, setId] = useState(''); const [kind, setKind] = useState<ContactKind>('group');
  const rows = profile.contacts.filter(c => matches(query, c.name, c.dmrId));
  const shown = rows.slice(0, ROW_LIMIT);
  return <>
    <div className="table-wrap framed"><table className="table"><thead><tr><th>Name</th><th>DMR ID</th><th>Type</th><th style={{ width: 44 }} /></tr></thead><tbody>
      {shown.map(c => <tr key={c.id}>
        <td><EditableText value={c.name} label={`Contact ${c.name} name`} onCommit={v => edit(p => updateContact(p, c.id, { name: v }))} /></td>
        <td>{c.kind === 'all-call' ? <span className="mono">{c.dmrId} (reserved)</span> : <EditableText className="cell-input mono" width={120} type="number" value={c.dmrId} label={`Contact ${c.name} DMR ID`} onCommit={v => edit(p => updateContact(p, c.id, { dmrId: Number(v) }))} />}</td>
        <td><select className="cell-select" value={c.kind} aria-label={`Contact ${c.name} type`} onChange={e => edit(p => updateContact(p, c.id, { kind: e.target.value as ContactKind }))}>{(Object.keys(KIND_LABEL) as ContactKind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></td>
        <td><DeleteButton label={c.name} refs={referencesTo(profile, 'contact', c.id)} onDelete={() => edit(p => removeContact(p, c.id))} /></td>
      </tr>)}
    </tbody></table></div>
    {rows.length === 0 && <Empty what="contacts" query={query} />}<Limited shown={shown.length} total={rows.length} />
    <form className="add-row" onSubmit={e => { e.preventDefault(); if (edit(p => addContact(p, name, Number(id), kind))) { setName(''); setId(''); } }}>
      <Input size="sm" placeholder="Contact name" aria-label="New contact name" value={name} onChange={e => setName(e.target.value)} />
      <Input size="sm" className="mono" type="number" placeholder={kind === 'all-call' ? '16777215' : 'DMR ID'} aria-label="New contact DMR ID" value={kind === 'all-call' ? '' : id} disabled={kind === 'all-call'} onChange={e => setId(e.target.value)} />
      <Select size="sm" value={kind} aria-label="New contact type" onChange={e => setKind(e.target.value as ContactKind)}>{(Object.keys(KIND_LABEL) as ContactKind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select>
      <Button size="sm" type="submit" icon={<Plus size={13} />}>Add contact</Button>
    </form>
  </>;
}

function GroupsTab({ profile, query, edit, contactName }: { profile: RadioProfile; query: string; edit: Edit; contactName: (id?: string) => string }) {
  const [name, setName] = useState('');
  const rows = profile.groupLists.filter(g => matches(query, g.name, ...g.contactIds.map(contactName)));
  return <>
    {rows.map(g => <div key={g.id} className="zone-block">
      <div className="zone-head"><EditableText value={g.name} label={`Group list ${g.name} name`} onCommit={v => edit(p => renameGroupList(p, g.id, v))} /><span className="small muted">{g.contactIds.length} contacts</span><DeleteButton label={g.name} refs={referencesTo(profile, 'groupList', g.id)} onDelete={() => edit(p => removeGroupList(p, g.id))} /></div>
      <div className="chip-list">{g.contactIds.map(k => <span key={k} className="chip">{contactName(k)}<button aria-label={`Remove ${contactName(k)} from ${g.name}`} onClick={() => edit(p => toggleGroupMember(p, g.id, k))}><X size={12} /></button></span>)}
        <select className="cell-select" value="" aria-label={`Add a contact to ${g.name}`} onChange={e => e.target.value && edit(p => toggleGroupMember(p, g.id, e.target.value))}><option value="">+ add contact</option>{profile.contacts.filter(c => !g.contactIds.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.name} ({c.dmrId})</option>)}</select></div>
    </div>)}
    {rows.length === 0 && <Empty what="RX group lists" query={query} />}
    <form className="add-row" onSubmit={e => { e.preventDefault(); if (edit(p => addGroupList(p, name))) setName(''); }}><Input size="sm" placeholder="New RX group list name" aria-label="New RX group list name" value={name} onChange={e => setName(e.target.value)} /><Button size="sm" type="submit" icon={<Plus size={13} />}>Add group list</Button></form>
  </>;
}

function RadioIdsTab({ profile, query, edit }: { profile: RadioProfile; query: string; edit: Edit }) {
  const [name, setName] = useState(''); const [id, setId] = useState('');
  const rows = profile.radioIds.filter(r => matches(query, r.name, r.dmrId));
  return <>
    <div className="table-wrap framed"><table className="table"><thead><tr><th style={{ width: 70 }}>Default</th><th>Name</th><th>DMR ID</th><th style={{ width: 44 }} /></tr></thead><tbody>
      {rows.map(r => <tr key={r.id}>
        <td><input type="radio" name="default-radio-id" checked={profile.defaultRadioId === r.id} aria-label={`Use ${r.name} as the default radio ID`} onChange={() => edit(p => setDefaultRadioId(p, r.id))} /></td>
        <td><EditableText value={r.name} label={`Radio ID ${r.name} name`} onCommit={v => edit(p => updateRadioId(p, r.id, { name: v }))} /></td>
        <td><EditableText className="cell-input mono" width={120} type="number" value={r.dmrId} label={`Radio ID ${r.name} number`} onCommit={v => edit(p => updateRadioId(p, r.id, { dmrId: Number(v) }))} /></td>
        <td><DeleteButton label={r.name} refs={referencesTo(profile, 'radioId', r.id)} onDelete={() => edit(p => removeRadioId(p, r.id))} /></td>
      </tr>)}
    </tbody></table></div>
    {rows.length === 0 && <Empty what="radio IDs" query={query} />}
    <form className="add-row" onSubmit={e => { e.preventDefault(); if (edit(p => addRadioId(p, name, Number(id)))) { setName(''); setId(''); } }}><Input size="sm" placeholder="Name (e.g. your call sign)" aria-label="New radio ID name" value={name} onChange={e => setName(e.target.value)} /><Input size="sm" className="mono" type="number" placeholder="DMR ID" aria-label="New radio ID number" value={id} onChange={e => setId(e.target.value)} /><Button size="sm" type="submit" icon={<Plus size={13} />}>Add radio ID</Button></form>
  </>;
}

function ZonesTab({ profile, query, edit, channelName }: { profile: RadioProfile; query: string; edit: Edit; channelName: (id: string) => string }) {
  const [name, setName] = useState('');
  const rows = profile.zones.filter(z => matches(query, z.name, ...z.channelIds.map(channelName)));
  const side = (z: RadioProfile['zones'][number], s: ZoneSide) => {
    const list = s === 'A' ? z.channelIds : z.channelIdsB ?? [];
    return <div className="chip-list"><span className="zone-side">{s}</span>{list.map(ch => <span key={ch} className="chip">{channelName(ch)}<button aria-label={`Remove ${channelName(ch)} from ${z.name} ${s}`} onClick={() => edit(p => removeZoneMember(p, z.id, s, ch))}><X size={12} /></button></span>)}
      <select className="cell-select" value="" aria-label={`Add a channel to ${z.name} list ${s}`} onChange={e => e.target.value && edit(p => addZoneMember(p, z.id, s, e.target.value))}><option value="">+ add channel</option>{profile.channels.filter(c => !list.includes(c.id)).slice(0, 500).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>;
  };
  return <>
    {rows.map(z => <div key={z.id} className="zone-block">
      <div className="zone-head"><EditableText value={z.name} label={`Zone ${z.name} name`} onCommit={v => edit(p => renameZone(p, z.id, v))} /><span className="small muted">{z.channelIds.length} + {z.channelIdsB?.length ?? 0} channels</span><DeleteButton label={z.name} refs={[]} onDelete={() => edit(p => removeZone(p, z.id))} /></div>
      {side(z, 'A')}{side(z, 'B')}
    </div>)}
    {rows.length === 0 && <Empty what="zones" query={query} />}
    <form className="add-row" onSubmit={e => { e.preventDefault(); if (edit(p => addZone(p, name))) setName(''); }}><Input size="sm" placeholder="New zone name" aria-label="New zone name" value={name} onChange={e => setName(e.target.value)} /><Button size="sm" type="submit" icon={<Plus size={13} />}>Add zone</Button></form>
  </>;
}

/** Leaf-level differences between two stored entities, as "path: before → after". */
export function leafDiff(before: unknown, after: unknown, path = '', out: string[] = []): string[] {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (isObj(before) && isObj(after)) {
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) leafDiff(before[k], after[k], path ? `${path}.${k}` : k, out);
  } else if (JSON.stringify(before) !== JSON.stringify(after)) {
    const fmt = (v: unknown) => v === undefined ? '(absent)' : JSON.stringify(v);
    out.push(`${path || 'value'}: ${fmt(before)} → ${fmt(after)}`);
  }
  return out;
}

function EntityDiff({ rows, label }: { rows: EntityRow[]; label: (key: string) => string }) {
  const tone: Record<EntityRow['change'], Tone> = { added: 'green', removed: 'coral', changed: 'amber' };
  return <div className="table-wrap framed"><table className="table"><thead><tr><th>Entity</th><th>Change</th><th>What changes</th><th>Stored data</th></tr></thead><tbody>
    {rows.slice(0, ROW_LIMIT).map(r => { const leaves = r.change === 'changed' ? leafDiff(r.before, r.after) : []; return <tr key={r.key}><td><strong>{label(r.key)}</strong><div className="faint mono small">{r.key}</div></td><td><Badge tone={tone[r.change]}>{r.change}</Badge></td>
      <td className="mono leaf-diff">{r.change === 'changed' ? <>{leaves.slice(0, 6).map(l => <div key={l}>{l}</div>)}{leaves.length > 6 && <div className="faint">…and {leaves.length - 6} more</div>}</> : r.change === 'added' ? 'new entity' : 'removed from the codeplug'}</td>
      <td><details><summary className="small muted">Show exact data</summary><div className="entity-json"><pre>{r.before === null || r.before === undefined ? '—' : JSON.stringify(r.before, null, 1)}</pre><pre>{r.after === null || r.after === undefined ? '—' : JSON.stringify(r.after, null, 1)}</pre></div></details></td></tr>; })}
  </tbody></table>{rows.length > ROW_LIMIT && <p className="small muted">Showing {ROW_LIMIT} of {rows.length} changed entities.</p>}</div>;
}
