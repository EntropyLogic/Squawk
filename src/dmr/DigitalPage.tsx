import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowLeftRight, CircleAlert, FileUp, HardDriveDownload, LockKeyhole, Plus, RadioTower, RefreshCw, Search, ShieldCheck, Trash2, Usb, X } from 'lucide-react';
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

type Tone = 'muted' | 'teal' | 'green' | 'amber' | 'red';
const Pill = ({ children, tone = 'muted' }: { children: ReactNode; tone?: Tone }) => <span className={`pill pill-${tone}`}>{children}</span>;
const short = (sha: string) => `${sha.slice(0, 12)}…`;
const ROW_LIMIT = 200;
const KIND_LABEL: Record<ContactKind, string> = { group: 'Group call', private: 'Private call', 'all-call': 'All call' };
const ADMIT_LABEL: Record<Admit, string> = { always: 'Always', 'channel-free': 'Channel free', 'color-code': 'Color code' };
type Tab = 'channels' | 'contacts' | 'groups' | 'radioIds' | 'zones';
const TABS: { id: Tab; label: string }[] = [
  { id: 'channels', label: 'Channels' }, { id: 'contacts', label: 'Contacts' }, { id: 'groups', label: 'RX group lists' }, { id: 'radioIds', label: 'Radio IDs' }, { id: 'zones', label: 'Zones' },
];

/** Text input that commits on blur or Enter, and reverts if the edit is refused. */
function EditableText({ value, label, onCommit, className = 'table-input name', type = 'text' }: { value: string | number; label: string; onCommit: (v: string) => boolean; className?: string; type?: string }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => { if (draft !== String(value) && !onCommit(draft)) setDraft(String(value)); };
  return <input className={className} type={type} value={draft} aria-label={label} onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}


export function DigitalPage({ profile, onChange, dmr, radio, notify, onOpenProfile }: {
  profile: RadioProfile; onChange: (next: RadioProfile) => void; dmr: DmrClient | null; radio: RadioClient | null;
  notify: (m: string) => void; onOpenProfile: (profileId: string) => void;
}) {
  const native = dmr !== null && radio !== null;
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
  /** Result of the last radio read, shown in the Read panel. */
  const [readOutcome, setReadOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRead, setConfirmRead] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [tab, setTab] = useState<Tab>('channels');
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
      setStatus(s);
      if (s.ready) setModels(await dmr.models().catch(() => []));
      await refresh();
    })().catch(e => notify(describeError(e)));
    let unlisten: (() => void) | undefined;
    import('@tauri-apps/api/event').then(({ listen }) => listen<{ done: number; total: number }>('dmr-progress', e => setProgress(e.payload)).then(u => { unlisten = u; })).catch(() => undefined);
    return () => { live = false; unlisten?.(); };
  }, [dmr, refresh, notify]);

  useEffect(() => {
    setPreview(null); setReceipt(null); setConversion(null);
    if (!radio || !profile.id.startsWith('radio-')) { setBinding(null); return; }
    radio.binding(profile.id).then(setBinding).catch(() => setBinding(null));
  }, [radio, profile.id]);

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
      // Shown next to the Read button (the page-top notice can be out of view) and in the notice bar.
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

  return <>
    <div className="dev-banner warn-banner"><ShieldCheck size={18} /><span><strong>Radio writes are disabled.</strong> Squawk imports, backs up and edits DMR codeplugs with QDMR and prepares a verified write plan, but it will not write to a radio until an operator-supervised physical test has passed. Reading from a radio is <strong>experimental and not verified on any hardware</strong>.</span></div>
    {!native && <div className="inline-warning"><CircleAlert size={17} /> Importing and reading codeplugs run in the Squawk desktop app, which supervises the QDMR worker. In this browser preview you can edit the DMR entities of the local profile only.</div>}
    {native && status && !status.ready && <div className="inline-warning"><CircleAlert size={17} /> QDMR is not set up: {status.missing.join('; ') || status.error?.message || 'worker unavailable'}. Install QDMR 0.15.1, run <code>scripts/qdmr-dev-setup.sh</code>, then reopen this page.</div>}
    {native && status?.ready && <p className="microcopy">Using {status.upstream?.name} {status.upstream?.version} ({status.upstream?.license}) via the supervised worker, contract v{status.contract}. {models.length} radio models known to QDMR; QDMR support is not Squawk verification, and re-encoding is not lossless for every radio: Squawk blocks any setting that would change without an edit.</p>}

    {native && <div className="two-columns">
      <div className="panel">
        <div className="panel-header"><div><div className="eyebrow">OFFLINE</div><h3>Import a codeplug</h3><p>A binary codeplug or a QDMR YAML file. Stored unchanged as an immutable backup, then decoded. Binary codeplugs do not name their radio: choose the exact model.</p></div><FileUp className="muted-icon" size={20} /></div>
        <input type="file" accept=".dfu,.bin,.rdt,.yaml,.yml,application/octet-stream" disabled={!status?.ready || !!busy} aria-label="Codeplug file" onChange={e => chooseFile(e.target.files?.[0])} />
        {file && <div className="stack">
          <p className="microcopy">{file.name}: {file.yaml ? 'QDMR YAML. It is checked by encoding it for the model you choose; anything that model cannot hold is not imported.' : 'binary codeplug. Choose the model it was read from; a wrong model is rejected or decodes as nonsense.'}</p>
          <ModelPicker id="dmr-import-model" label="Radio model (QDMR)" example="gd77" models={models} value={importModel} onChange={setImportModel} />
          <button className="primary" disabled={!modelIds.has(importModel) || !!busy} onClick={doImport}><FileUp size={16} /> Import and back up</button>
        </div>}
      </div>
      <div className="panel">
        <div className="panel-header"><div><div className="eyebrow">EXPERIMENTAL</div><h3>Read a DMR radio</h3><p>Reads the codeplug with <code>dmrconf read</code>. Read-only. Unverified on hardware.</p><p className="microcopy"><strong>Analog radio</strong> (for example Baofeng UV-5R or BF-F8HP)? Read it on <strong>My radios</strong> instead; this page lists digital DMR radios only.</p></div><Usb className="muted-icon" size={20} /></div>
        <div className="input-action"><button className="secondary" disabled={!status?.ready || !!busy} onClick={async () => { const p = await run('Find ports', () => dmr!.discover()); if (p) { setPorts(p); setPort(''); } }}><RefreshCw size={16} /> Find serial ports</button></div>
        {ports && (ports.length === 0 ? <p className="microcopy">No serial ports found. Connect the programming cable and try again.</p> :
          <div className="radio-list" role="radiogroup" aria-label="Serial port">{ports.map(p => <label key={p.port} className={`port-option ${port === p.port ? 'selected' : ''}`}><input type="radio" name="dmr-port" value={p.port} checked={port === p.port} onChange={() => setPort(p.port)} /><span><strong className="mono">{p.port}</strong><small>{p.description}</small></span>{p.permission === 'denied' ? <Pill tone="red">No permission</Pill> : null}</label>)}</div>)}
        <ModelPicker id="dmr-read-model" label="Radio model (QDMR)" example="gd77" models={models} value={readModel} onChange={setReadModel} />
        <button className="primary" disabled={!canRead} onClick={() => setConfirmRead(true)}><HardDriveDownload size={16} /> Read radio…</button>
        {busy === 'Read radio' && <div className="progress-row"><progress aria-label="Read progress" /><span className="microcopy">{progress ? 'Reading with dmrconf…' : 'Starting…'}</span><button className="subtle-button" onClick={() => dmr?.cancel()}><X size={15} /> Cancel</button></div>}
        {readOutcome && <div className={readOutcome.ok ? 'read-result ok' : 'inline-warning read-result'} role={readOutcome.ok ? 'status' : 'alert'}>{readOutcome.ok ? <ShieldCheck size={17} /> : <CircleAlert size={17} />}<span><strong>{readOutcome.ok ? 'Read complete.' : 'Read failed.'}</strong> {readOutcome.text}</span></div>}
      </div>
    </div>}

    {native && codeplugs.length > 0 && <div className="panel">
      <div className="panel-header"><div><h3>DMR codeplugs</h3><p>Editable copies bound to their original codeplug backup.</p></div></div>
      {codeplugs.map(c => <div className="detail-row" key={c.id}><div className="mini-icon"><RadioTower size={17} /></div><div><strong>{c.name}</strong><span>{c.model} · revision {c.headRevision}</span></div><div className="header-actions">{c.id === profile.id ? <Pill tone="teal">Editing</Pill> : <button className="subtle-button" onClick={() => onOpenProfile(c.id)}>Edit</button>}</div></div>)}
    </div>}

    <div className="panel">
      <div className="panel-header"><div><div className="eyebrow">{boundToQdmr ? `BOUND TO A ${binding!.model} CODEPLUG` : 'LOCAL PROFILE · NOT BOUND TO A CODEPLUG'}</div><h3>{profile.name}</h3>
        <p>{profile.radioIds.length} radio IDs · {profile.contacts.length} contacts · {profile.groupLists.length} RX group lists · {profile.channels.filter(c => c.mode === 'DMR').length} DMR of {profile.channels.length} channels · {profile.zones.length} zones · revision {profile.revision}</p></div>
        <Pill tone={issues.length ? 'red' : 'green'}>{issues.length ? `${issues.length} validation error${issues.length === 1 ? '' : 's'}` : 'Validation passed'}</Pill></div>
      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="DMR entities">{TABS.map(t => <button key={t.id} role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>)}</div>
        <div className="searchbox"><Search size={16} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search names and DMR IDs…" aria-label="Search DMR entities" /></div>
      </div>
      {tab === 'channels' && <ChannelsTab profile={profile} query={query} edit={edit} contactName={contactName} />}
      {tab === 'contacts' && <ContactsTab profile={profile} query={query} edit={edit} />}
      {tab === 'groups' && <GroupsTab profile={profile} query={query} edit={edit} contactName={contactName} />}
      {tab === 'radioIds' && <RadioIdsTab profile={profile} query={query} edit={edit} />}
      {tab === 'zones' && <ZonesTab profile={profile} query={query} edit={edit} channelName={channelName} />}
      {issues.length > 0 && <div className="stack">{issues.slice(0, 8).map((i, n) => <div key={n} className="validation-row"><CircleAlert size={16} /><span>{i.detail}</span><Pill tone="red">error</Pill></div>)}{issues.length > 8 && <p className="microcopy">…and {issues.length - 8} more.</p>}</div>}
      <p className="microcopy">Validation is not legal or hardware compatibility approval. Analog settings and transmit frequencies are edited in the channel library.</p>
    </div>

    {native && boundToQdmr && <div className="panel">
      <div className="panel-header"><div><div className="eyebrow">WRITE PREVIEW · NOTHING IS WRITTEN</div><h3>{preview ? (preview.plan ? `${preview.changedMemories} codeplug entit${preview.changedMemories === 1 ? 'y' : 'ies'} would change` : 'No plan created') : 'Preview codeplug changes'}</h3>
        <p>Encodes this profile into the original codeplug with QDMR, decodes the result independently and checks every entity: anything you did not edit must be identical.</p>
        {preview?.plan && <p className="mono">plan {preview.plan.id} · original {short(preview.plan.baseSha256)} · candidate {short(preview.plan.candidateSha256)} · revision {preview.plan.profileRevision}</p>}</div>
        {preview && (errors.length ? <Pill tone="red">Blocked</Pill> : preview.plan ? <Pill tone="green">Checks passed</Pill> : null)}</div>
      <div className="review-actions"><button className="secondary" disabled={!!busy || issues.length > 0} onClick={doPreview}><RefreshCw size={16} /> {preview ? 'Preview again' : 'Preview changes'}</button></div>
      {preview && <>
        {preview.findings.map((f, i) => <div key={i} className="validation-row"><CircleAlert size={16} /><span>{findingText(f)}</span><Pill tone={f.level === 'error' ? 'red' : f.level === 'warning' ? 'amber' : 'muted'}>{f.level}</Pill></div>)}
        {preview.diff.entities && preview.diff.entities.length > 0 && <EntityDiff rows={preview.diff.entities} label={entityLabel} />}
        {preview.plan && <div className="review-actions">
          <button className="secondary" disabled={!preview.confirmationPhrase || !!receipt} onClick={() => setConfirmApprove(true)}><LockKeyhole size={16} /> {receipt ? 'Approved' : 'Approve plan…'}</button>
          <button className="primary" disabled title="Radio writes are disabled in this build"><HardDriveDownload size={16} /> Write to radio (disabled in this build)</button>
        </div>}
        {receipt && <p className="microcopy">Approval recorded (binding {short(receipt.bindingSha256)}, expires in {receipt.expiresInSeconds} s). Radio writes stay disabled until Squawk passes an operator-supervised write and readback test on a physical DMR radio. To change a radio today, export the original from My radios and use upstream QDMR.</p>}
      </>}
    </div>}

    {native && boundToQdmr && <div className="panel">
      <div className="panel-header"><div><div className="eyebrow">CROSS-MODEL · NOTHING IS STORED</div><h3>Conversion preview</h3><p>Shows what this codeplug would lose on another radio model. Vendor-specific settings rarely carry over.</p></div><ArrowLeftRight className="muted-icon" size={20} /></div>
      <ModelPicker id="dmr-convert-model" example="gd77" models={models.filter(m => m.id !== binding?.model)} value={convertTarget} onChange={setConvertTarget} label="Target radio model (QDMR)" />
      <button className="secondary" disabled={!modelIds.has(convertTarget) || !!busy || issues.length > 0} onClick={doConvert}><ArrowLeftRight size={16} /> Preview conversion</button>
      {conversion && <div className="stack">
        <p className="microcopy">{conversion.sourceModel} → {conversion.targetModel}: {conversion.dropped.length} entr{conversion.dropped.length === 1 ? 'y' : 'ies'} would be dropped, {conversion.changed.length} would differ, {conversion.added.length} would be added.</p>
        {conversion.findings.length === 0 ? <p className="microcopy">No portability problems found in the entities Squawk maps. Review the radio settings in QDMR anyway.</p>
          : conversion.findings.map((f, i) => <div key={i} className="validation-row"><CircleAlert size={16} /><span>{findingText(f)}</span><Pill tone={f.level === 'error' ? 'red' : f.level === 'warning' ? 'amber' : 'muted'}>{f.level}</Pill></div>)}
        {conversion.dropped.length > 0 && <p className="microcopy">Dropped: {conversion.dropped.slice(0, 12).map(entityLabel).join(', ')}{conversion.dropped.length > 12 ? ', …' : ''}</p>}
      </div>}
    </div>}

    {confirmRead && <ConfirmDialog title="Read codeplug from radio" mode="click" phrase={readConfirmationPhrase(readModel, port)} confirmLabel="Read radio" onCancel={() => setConfirmRead(false)} onConfirm={doRead}>
      <p>Squawk will run <code>dmrconf read</code> for <strong>{readModel}</strong> on <code className="mono">{port}</code>. This reads the codeplug and does not change the radio. The complete original is stored before anything is decoded.</p>
      <p className="microcopy">Experimental: no DMR radio has been verified with Squawk on physical hardware. Use the cable you would use with QDMR. Do not disconnect during the read.</p>
    </ConfirmDialog>}
    {confirmApprove && preview?.plan && preview.confirmationPhrase && <ConfirmDialog title="Approve codeplug write plan" phrase={preview.confirmationPhrase} confirmLabel="Approve plan" onCancel={() => setConfirmApprove(false)} onConfirm={doApprove}>
      <p>You are approving plan <code className="mono">{preview.plan.id}</code> for <strong>{preview.plan.model}</strong>, bound to original {short(preview.plan.baseSha256)}, candidate {short(preview.plan.candidateSha256)} and profile revision {preview.plan.profileRevision}. Any change to these invalidates the approval. It expires after two minutes.</p>
      <p className="microcopy">This build cannot write to radios; approving records your review in the audit log.</p>
    </ConfirmDialog>}
  </>;
}

type Edit = (fn: (p: RadioProfile) => RadioProfile) => boolean;
const Limited = ({ shown, total }: { shown: number; total: number }) => total > shown ? <p className="microcopy">Showing {shown} of {total}. Refine the search to see more.</p> : null;
const Empty = ({ what }: { what: string }) => <p className="microcopy">No {what}{' '}match.</p>;

function DeleteButton({ label, refs, onDelete }: { label: string; refs: string[]; onDelete: () => void }) {
  return <button className="icon-button" aria-label={`Remove ${label}`} title={refs.length ? `Used by ${refs.slice(0, 3).join(', ')}${refs.length > 3 ? '…' : ''}` : `Remove ${label}`} disabled={refs.length > 0} onClick={onDelete}><Trash2 size={15} /></button>;
}

function ChannelsTab({ profile, query, edit, contactName }: { profile: RadioProfile; query: string; edit: Edit; contactName: (id?: string) => string }) {
  const rows = profile.channels.filter(c => matches(query, c.name, c.rxMHz, c.mode, contactName(c.contactId)));
  const shown = rows.slice(0, ROW_LIMIT);
  const dmrSelect = (c: Channel, field: 'contactId' | 'groupListId' | 'radioId', options: { id: string; name: string }[], none: string) =>
    <select className="table-select" value={c[field] ?? ''} aria-label={`${c.name} ${field}`} onChange={e => edit(p => updateDmrChannel(p, c.id, { [field]: e.target.value || null }))}>
      <option value="">{none}</option>{options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select>;
  return <>
    <div className="table-scroll"><table className="data-table"><thead><tr><th>NAME</th><th>RECEIVE</th><th>TRANSMIT</th><th>CC</th><th>TS</th><th>CONTACT</th><th>RX GROUP</th><th>RADIO ID</th><th>ADMIT</th></tr></thead><tbody>
      {shown.map(c => <tr key={c.id}>
        <td><strong>{c.name}</strong></td><td className="mono">{c.rxMHz.toFixed(5)}</td>
        <td>{c.txMHz === null ? <Pill tone="green">RX only</Pill> : <div className="tx-cell"><span className="mono">{c.txMHz.toFixed(5)}</span><button className="link-button" onClick={() => edit(p => makeReceiveOnly(p, c.id))}>Make RX only</button></div>}</td>
        {c.mode !== 'DMR' ? <td colSpan={6} className="microcopy">{c.mode} channel: edit in the channel library</td> : <>
          <td><EditableText className="table-input cc" type="number" value={c.colorCode ?? ''} label={`${c.name} color code`} onCommit={v => edit(p => updateDmrChannel(p, c.id, { colorCode: Number(v) }))} /></td>
          <td><select className="table-select" value={c.timeSlot ?? ''} aria-label={`${c.name} time slot`} onChange={e => edit(p => updateDmrChannel(p, c.id, { timeSlot: Number(e.target.value) as 1 | 2 }))}>{c.timeSlot === undefined && <option value="">—</option>}<option value="1">TS1</option><option value="2">TS2</option></select></td>
          <td>{dmrSelect(c, 'contactId', profile.contacts, 'none')}</td>
          <td>{dmrSelect(c, 'groupListId', profile.groupLists, 'none')}</td>
          <td>{dmrSelect(c, 'radioId', profile.radioIds, 'default')}</td>
          <td><select className="table-select" value={c.admit ?? ''} aria-label={`${c.name} admit criteria`} onChange={e => edit(p => updateDmrChannel(p, c.id, { admit: (e.target.value || null) as Admit | null }))}><option value="">—</option>{ADMITS.map(a => <option key={a} value={a}>{ADMIT_LABEL[a]}</option>)}</select></td>
        </>}
      </tr>)}
    </tbody></table></div>
    {rows.length === 0 && <Empty what="channels" />}<Limited shown={shown.length} total={rows.length} />
  </>;
}

function ContactsTab({ profile, query, edit }: { profile: RadioProfile; query: string; edit: Edit }) {
  const [name, setName] = useState(''); const [id, setId] = useState(''); const [kind, setKind] = useState<ContactKind>('group');
  const rows = profile.contacts.filter(c => matches(query, c.name, c.dmrId));
  const shown = rows.slice(0, ROW_LIMIT);
  return <>
    <div className="table-scroll"><table className="data-table"><thead><tr><th>NAME</th><th>DMR ID</th><th>TYPE</th><th /></tr></thead><tbody>
      {shown.map(c => <tr key={c.id}>
        <td><EditableText value={c.name} label={`Contact ${c.name} name`} onCommit={v => edit(p => updateContact(p, c.id, { name: v }))} /></td>
        <td>{c.kind === 'all-call' ? <span className="mono">{c.dmrId} (reserved)</span> : <EditableText className="table-input dmr-id" type="number" value={c.dmrId} label={`Contact ${c.name} DMR ID`} onCommit={v => edit(p => updateContact(p, c.id, { dmrId: Number(v) }))} />}</td>
        <td><select className="table-select" value={c.kind} aria-label={`Contact ${c.name} type`} onChange={e => edit(p => updateContact(p, c.id, { kind: e.target.value as ContactKind }))}>{(Object.keys(KIND_LABEL) as ContactKind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></td>
        <td><DeleteButton label={c.name} refs={referencesTo(profile, 'contact', c.id)} onDelete={() => edit(p => removeContact(p, c.id))} /></td>
      </tr>)}
    </tbody></table></div>
    {rows.length === 0 && <Empty what="contacts" />}<Limited shown={shown.length} total={rows.length} />
    <div className="contact-input">
      <input placeholder="Contact name" aria-label="New contact name" value={name} onChange={e => setName(e.target.value)} />
      <input type="number" placeholder={kind === 'all-call' ? '16777215' : 'DMR ID'} aria-label="New contact DMR ID" value={kind === 'all-call' ? '' : id} disabled={kind === 'all-call'} onChange={e => setId(e.target.value)} />
      <select className="table-select" value={kind} aria-label="New contact type" onChange={e => setKind(e.target.value as ContactKind)}>{(Object.keys(KIND_LABEL) as ContactKind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
      <button className="secondary" onClick={() => { if (edit(p => addContact(p, name, Number(id), kind))) { setName(''); setId(''); } }}><Plus size={16} /> Add contact</button>
    </div>
  </>;
}

function GroupsTab({ profile, query, edit, contactName }: { profile: RadioProfile; query: string; edit: Edit; contactName: (id?: string) => string }) {
  const [name, setName] = useState('');
  const rows = profile.groupLists.filter(g => matches(query, g.name, ...g.contactIds.map(contactName)));
  return <>
    {rows.map(g => <div key={g.id} className="zone-block">
      <div className="zone-head"><EditableText value={g.name} label={`Group list ${g.name} name`} onCommit={v => edit(p => renameGroupList(p, g.id, v))} /><span className="microcopy">{g.contactIds.length} contacts</span><DeleteButton label={g.name} refs={referencesTo(profile, 'groupList', g.id)} onDelete={() => edit(p => removeGroupList(p, g.id))} /></div>
      <div className="chip-list">{g.contactIds.map(k => <span key={k} className="chip">{contactName(k)}<button aria-label={`Remove ${contactName(k)} from ${g.name}`} onClick={() => edit(p => toggleGroupMember(p, g.id, k))}><X size={12} /></button></span>)}
        <select className="table-select" value="" aria-label={`Add a contact to ${g.name}`} onChange={e => e.target.value && edit(p => toggleGroupMember(p, g.id, e.target.value))}><option value="">+ add contact</option>{profile.contacts.filter(c => !g.contactIds.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.name} ({c.dmrId})</option>)}</select></div>
    </div>)}
    {rows.length === 0 && <Empty what="RX group lists" />}
    <div className="input-action"><input placeholder="New RX group list name" aria-label="New RX group list name" value={name} onChange={e => setName(e.target.value)} /><button className="secondary" onClick={() => { if (edit(p => addGroupList(p, name))) setName(''); }}><Plus size={16} /> Add group list</button></div>
  </>;
}

function RadioIdsTab({ profile, query, edit }: { profile: RadioProfile; query: string; edit: Edit }) {
  const [name, setName] = useState(''); const [id, setId] = useState('');
  const rows = profile.radioIds.filter(r => matches(query, r.name, r.dmrId));
  return <>
    <p className="microcopy">Your own DMR IDs. They are personal data: Squawk never logs them or sends them anywhere.</p>
    <div className="table-scroll"><table className="data-table"><thead><tr><th>DEFAULT</th><th>NAME</th><th>DMR ID</th><th /></tr></thead><tbody>
      {rows.map(r => <tr key={r.id}>
        <td><input type="radio" name="default-radio-id" checked={profile.defaultRadioId === r.id} aria-label={`Use ${r.name} as the default radio ID`} onChange={() => edit(p => setDefaultRadioId(p, r.id))} /></td>
        <td><EditableText value={r.name} label={`Radio ID ${r.name} name`} onCommit={v => edit(p => updateRadioId(p, r.id, { name: v }))} /></td>
        <td><EditableText className="table-input dmr-id" type="number" value={r.dmrId} label={`Radio ID ${r.name} number`} onCommit={v => edit(p => updateRadioId(p, r.id, { dmrId: Number(v) }))} /></td>
        <td><DeleteButton label={r.name} refs={referencesTo(profile, 'radioId', r.id)} onDelete={() => edit(p => removeRadioId(p, r.id))} /></td>
      </tr>)}
    </tbody></table></div>
    {rows.length === 0 && <Empty what="radio IDs" />}
    <div className="contact-input"><input placeholder="Name (e.g. your call sign)" aria-label="New radio ID name" value={name} onChange={e => setName(e.target.value)} /><input type="number" placeholder="DMR ID" aria-label="New radio ID number" value={id} onChange={e => setId(e.target.value)} /><button className="secondary" onClick={() => { if (edit(p => addRadioId(p, name, Number(id)))) { setName(''); setId(''); } }}><Plus size={16} /> Add radio ID</button></div>
  </>;
}

function ZonesTab({ profile, query, edit, channelName }: { profile: RadioProfile; query: string; edit: Edit; channelName: (id: string) => string }) {
  const [name, setName] = useState('');
  const rows = profile.zones.filter(z => matches(query, z.name, ...z.channelIds.map(channelName)));
  const side = (z: RadioProfile['zones'][number], s: ZoneSide) => {
    const list = s === 'A' ? z.channelIds : z.channelIdsB ?? [];
    return <div className="chip-list"><span className="zone-side">{s}</span>{list.map(ch => <span key={ch} className="chip">{channelName(ch)}<button aria-label={`Remove ${channelName(ch)} from ${z.name} ${s}`} onClick={() => edit(p => removeZoneMember(p, z.id, s, ch))}><X size={12} /></button></span>)}
      <select className="table-select" value="" aria-label={`Add a channel to ${z.name} list ${s}`} onChange={e => e.target.value && edit(p => addZoneMember(p, z.id, s, e.target.value))}><option value="">+ add channel</option>{profile.channels.filter(c => !list.includes(c.id)).slice(0, 500).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>;
  };
  return <>
    {rows.map(z => <div key={z.id} className="zone-block">
      <div className="zone-head"><EditableText value={z.name} label={`Zone ${z.name} name`} onCommit={v => edit(p => renameZone(p, z.id, v))} /><span className="microcopy">{z.channelIds.length} + {z.channelIdsB?.length ?? 0} channels</span><DeleteButton label={z.name} refs={[]} onDelete={() => edit(p => removeZone(p, z.id))} /></div>
      {side(z, 'A')}{side(z, 'B')}
    </div>)}
    {rows.length === 0 && <Empty what="zones" />}
    <p className="microcopy">List B is used by radios with dual-watch zones (for example AnyTone); other radios ignore it.</p>
    <div className="input-action"><input placeholder="New zone name" aria-label="New zone name" value={name} onChange={e => setName(e.target.value)} /><button className="secondary" onClick={() => { if (edit(p => addZone(p, name))) setName(''); }}><Plus size={16} /> Add zone</button></div>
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
  const tone: Record<EntityRow['change'], Tone> = { added: 'green', removed: 'red', changed: 'amber' };
  return <div className="table-scroll"><table className="data-table"><thead><tr><th>ENTITY</th><th>CHANGE</th><th>WHAT CHANGES</th><th>STORED DATA</th></tr></thead><tbody>
    {rows.slice(0, ROW_LIMIT).map(r => { const leaves = r.change === 'changed' ? leafDiff(r.before, r.after) : []; return <tr key={r.key}><td><strong>{label(r.key)}</strong><div className="microcopy mono">{r.key}</div></td><td><Pill tone={tone[r.change]}>{r.change}</Pill></td>
      <td className="mono leaf-diff">{r.change === 'changed' ? <>{leaves.slice(0, 6).map(l => <div key={l}>{l}</div>)}{leaves.length > 6 && <div className="microcopy">…and {leaves.length - 6} more</div>}</> : r.change === 'added' ? 'new entity' : 'removed from the codeplug'}</td>
      <td><details><summary className="microcopy">Show exact data</summary><div className="entity-json"><pre>{r.before === null || r.before === undefined ? '—' : JSON.stringify(r.before, null, 1)}</pre><pre>{r.after === null || r.after === undefined ? '—' : JSON.stringify(r.after, null, 1)}</pre></div></details></td></tr>; })}
  </tbody></table>{rows.length > ROW_LIMIT && <p className="microcopy">Showing {ROW_LIMIT} of {rows.length} changed entities.</p>}</div>;
}
