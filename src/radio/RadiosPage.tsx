/**
 * My radios: a workspace for one programming session. The left rail holds the connection
 * (cable, model, read, import); the centre holds the results (radio profiles, original-image
 * backups, and the write plan). Safety wording sits next to the action it qualifies.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Download, FileUp, HardDriveDownload, ListTree, LockKeyhole, Radio, RefreshCw, ShieldCheck, Usb, X } from 'lucide-react';
import { ModelPicker } from './ModelPicker';
import { describeError, normalizeError } from '../domain/adapterErrors';
import { ConfirmDialog } from './ConfirmDialog';
import {
  bytesToBase64, downloadBase64, readConfirmationPhrase, WRITE_STAGES,
  type ApprovalReceipt, type WriteOutcome, type BackupMeta, type Candidate, type ChirpStatus, type ExportResult, type ImageIdentity, type ModelInfo, type Preview, type ProfileSummary, type RadioClient,
} from '../services/radio';
import { Badge, Button, Callout, EmptyState, FileButton, IconButton, Progress, Tabs, cx, Resizer, usePaneWidth } from '../ui/kit';

const short = (sha: string) => `${sha.slice(0, 12)}…`;
const fmtBytes = (n: number) => n >= 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${n} B`;
const show = (v: unknown, field?: string) => {
  if (v === null || v === undefined) return '—';
  if (v === '') return field === 'duplex' ? '"" (simplex: transmits on receive frequency)' : '(empty)';
  if (field === 'duplex' && v === 'off') return 'off (receive-only)';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
};
type Tab = 'profiles' | 'backups' | 'plan';
const STAGE_ORDER = ['checking', 'writing', 'verifying'];

export function RadiosPage({ client, onOpenProfile, notify, previewRequest = null, onPreviewHandled, onStatus, onEditProfile, editor = null, onCloseEditor }: {
  client: RadioClient | null; onOpenProfile: (profileId: string) => void; notify: (m: string) => void;
  /** Profile to preview on arrival (the library's "Preview write…" button). */
  previewRequest?: string | null; onPreviewHandled?: () => void;
  /** Reports the CHIRP worker state to the status bar. */
  onStatus?: (s: ChirpStatus) => void;
  /** Opens a radio profile's channels in the editor panel on this page. */
  onEditProfile?: (profileId: string) => void;
  /** The open channel editor: which profile, and the editor itself (the channel library, embedded). */
  editor?: { id: string; name: string; revision: number; model: string | null; node: ReactNode; onPreviewWrite: () => void } | null;
  onCloseEditor?: () => void;
}) {
  const native = client !== null;
  const [railW, setRailW] = usePaneWidth('squawk.rail.w', 300, 240, 480);
  const [status, setStatus] = useState<ChirpStatus | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [backups, setBackups] = useState<BackupMeta[]>([]);
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [ports, setPorts] = useState<Candidate[] | null>(null);
  const [port, setPort] = useState('');
  const [readModel, setReadModel] = useState('');
  const [file, setFile] = useState<{ name: string; b64: string; identity: ImageIdentity | null } | null>(null);
  const [importModel, setImportModel] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; stage?: string } | null>(null);
  /** Read refused because the radio looks like another model: offer a deliberate override. */
  const [readOverride, setReadOverride] = useState(false);
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [approvedAt, setApprovedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [writeOutcome, setWriteOutcome] = useState<WriteOutcome | null>(null);
  /** Result of the last radio read, shown under the Read button. */
  const [readOutcome, setReadOutcome] = useState<{ ok: boolean; text: string; wrongModel?: boolean } | null>(null);
  const [confirmRead, setConfirmRead] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewName, setPreviewName] = useState('');
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [receipt, setReceipt] = useState<ApprovalReceipt | null>(null);
  const [exported, setExported] = useState<ExportResult | null>(null);
  const [tab, setTab] = useState<Tab>('profiles');
  const modelIds = useMemo(() => new Set(models.map(m => m.id)), [models]);

  const refresh = useCallback(async () => {
    if (!client) return;
    try { setBackups(await client.backups()); setProfiles((await client.profiles()).filter(p => p.id.startsWith('radio-'))); } catch (e) { notify(describeError(e)); }
  }, [client, notify]);

  useEffect(() => {
    if (!client) return;
    let live = true;
    (async () => {
      const s = await client.status();
      if (!live) return;
      setStatus(s); onStatus?.(s);
      if (s.ready) setModels(await client.models().catch(() => []));
      await refresh();
    })().catch(e => notify(describeError(e)));
    let unlisten: (() => void) | undefined;
    import('@tauri-apps/api/event').then(({ listen }) => listen<{ done: number; total: number; stage?: string }>('chirp-progress', e => setProgress(e.payload)).then(u => { unlisten = u; })).catch(() => undefined);
    return () => { live = false; unlisten?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, refresh, notify]);

  const editing = editor?.id ?? null;
  const railRef = useRef<HTMLElement>(null);
  // Hidden steps are not focusable or clickable.
  useLayoutEffect(() => { if (editing) railRef.current?.setAttribute('inert', ''); else railRef.current?.removeAttribute('inert'); }, [editing]);
  useEffect(() => { if (!editing) void refresh(); }, [editing, refresh]);

  // The approval window is two minutes; tick so the Write button and countdown stay accurate.
  useEffect(() => {
    if (!approvedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [approvedAt]);

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    try { return await fn(); } catch (e) { notify(`${label} failed: ${describeError(e)}`); return undefined; } finally { setBusy(null); setProgress(null); }
  }

  async function chooseFile(f: File | undefined) {
    setFile(null); setImportModel('');
    if (!f || !client) return;
    if (f.size > 16 * 1024 * 1024) { notify('That file is larger than 16 MiB and is not a radio image.'); return; }
    const b64 = bytesToBase64(new Uint8Array(await f.arrayBuffer()));
    const identity = await run('Identify image', () => client.identifyImage(b64)) ?? null;
    setFile({ name: f.name, b64, identity });
    if (identity?.model) setImportModel(identity.model);
  }

  async function doImport() {
    if (!client || !file) return;
    const r = await run('Import', () => client.importImage(file.b64, importModel));
    if (!r) return;
    notify(`Original image stored as immutable backup ${short(r.backup.sha256)} and decoded into “${r.profile.name}” (${r.profile.channels.length} channels${r.unmapped.length ? `, ${r.unmapped.length} memories kept but not editable` : ''}).`);
    setFile(null); setTab('profiles'); await refresh();
  }

  async function doRead(typed: string) {
    const override = readOverride;
    setConfirmRead(false);
    setReadOutcome(null);
    setReadOverride(false);
    if (!client) return;
    setBusy('Read radio');
    try {
      const r = await client.readRadio(port, readModel, typed, override);
      const msg = `Radio read complete. Original stored as immutable backup ${short(r.backup.sha256)}; editable copy “${r.profile.name}”.`;
      setReadOutcome({ ok: true, text: msg });
      notify(msg);
      setTab('profiles');
      await refresh();
    } catch (e) {
      // Shown next to the Read button and in the activity history.
      setReadOutcome({ ok: false, text: describeError(e), wrongModel: normalizeError(e).code === 'WRONG_MODEL' });
      notify(`Read radio failed: ${describeError(e)}`);
    } finally { setBusy(null); setProgress(null); }
  }

  async function doPreview(profileId: string) {
    if (!client) return;
    setPreview(null); setReceipt(null); setApprovedAt(null); setWriteOutcome(null);
    setPreviewName(profiles.find(p => p.id === profileId)?.name ?? '');
    setTab('plan');
    const p = await run('Write preview', () => client.preview(profileId));
    if (p) setPreview(p);
  }

  useEffect(() => {
    if (!client || !previewRequest) return;
    onPreviewHandled?.();
    void doPreview(previewRequest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, previewRequest]);

  async function doApprove(typed: string) {
    setConfirmApprove(false);
    if (!client || !preview?.plan) return;
    const r = await run('Approve plan', () => client.approve(preview.plan!.id, typed));
    if (r) {
      setReceipt(r); setApprovedAt(Date.now()); setNow(Date.now()); setWriteOutcome(null);
      notify(preview.writesEnabled ? 'Plan approved. You have two minutes to start the write.' : 'Plan approved and recorded in the audit log. Writing is not enabled for this model.');
    }
  }

  /** The only place the UI asks for a radio write. The core re-checks everything. */
  async function doWrite() {
    setConfirmWrite(false);
    if (!client || !preview?.plan) return;
    setWriteOutcome(null);
    setBusy('Write radio');
    try {
      const outcome = await client.execute(preview.plan.id, port);
      setWriteOutcome(outcome);
      notify(outcome.message);
      await refresh();
    } catch (e) {
      notify(`Write refused: ${describeError(e)}`);
      setWriteOutcome({ planId: preview.plan.id, result: 'inconclusive', message: `Nothing was written: ${describeError(e)}`, candidateSha256: preview.plan.candidateSha256,
        readbackSha256: null, readback: null, differing: null, recovery: '' });
    } finally { setBusy(null); setProgress(null); setReceipt(null); setApprovedAt(null); }
  }

  async function doExport(b: BackupMeta) {
    if (!client) return;
    const r = await run('Export backup', () => client.exportBackup(b.id));
    if (r) { downloadBase64(r.fileName, r.imageB64); setExported(r); }
  }

  const errors = preview?.findings.filter(f => f.level === 'error') ?? [];
  const canRead = native && status?.ready && port && modelIds.has(readModel) && !busy;
  const remaining = approvedAt ? Math.max(0, 115 - Math.floor((now - approvedAt) / 1000)) : 0;
  const ready = native && !!status?.ready;

  if (!native) return <div className="work-fill"><EmptyState icon={<Usb size={20} />} title="Radios connect in the desktop app"
    actions={<Button disabled icon={<HardDriveDownload size={14} />}>Read device (native app only)</Button>}>
    Importing, reading and backing up radio images run in the Squawk desktop app, which supervises the CHIRP worker. This browser preview cannot access radios or files.</EmptyState></div>;

  return <div className="split">
    {/* While a profile's channels are open, the connection steps slide away: the radio was read
        earlier, and editing a stored profile needs no cable. They return for the write. */}
    <aside ref={railRef} className={cx('rail', editing && 'is-away')} aria-label="Radio connection" aria-hidden={editing ? true : undefined}
      style={{ width: railW, marginLeft: editing ? -(railW + 1) : 0 }}>
      {status && !status.ready && <div className="rail-section"><Callout tone="amber" role="alert">CHIRP is not set up: {status.missing.join('; ') || status.error?.message || 'worker unavailable'}. Run <code>scripts/chirp-dev-setup.sh</code>, then reopen this page.</Callout></div>}
      <Step n={1} title="Connect the cable" state={port ? 'done' : 'current'}>
        <Button disabled={!ready || !!busy} loading={busy === 'Find ports'} icon={<RefreshCw size={14} />} onClick={async () => { const p = await run('Find ports', () => client.discover()); if (p) { setPorts(p); setPort(p.length === 1 && p[0].permission !== 'denied' ? p[0].port : ''); } }}>{ports ? 'Look again' : 'Find serial ports'}</Button>
        {!ports && <p className="small faint">Plug the programming cable into the computer and the radio, then look for it. Nothing is sent to the radio.</p>}
        {ports && (ports.length === 0 ? <p className="small muted">No serial ports found. Check the cable is pushed fully into the radio, then look again.</p> :
          <div className="stack" style={{ gap: 6 }} role="radiogroup" aria-label="Serial port">{ports.map(p => <button key={p.port} type="button" role="radio" aria-checked={port === p.port} className="port" onClick={() => setPort(p.port)}>
            <Usb size={16} />
            <span className="grow" style={{ minWidth: 0 }}><span className="port-name" style={{ display: 'block' }} data-private>{p.port}</span><span className="port-sub">{p.description}{p.vid !== null ? ` · USB ${p.vid.toString(16).padStart(4, '0')}:${(p.pid ?? 0).toString(16).padStart(4, '0')}` : ''}</span></span>
            {p.permission === 'denied' ? <Badge tone="coral">No permission</Badge> : port === p.port ? <Check size={16} color="var(--accent)" /> : null}
          </button>)}</div>)}
      </Step>

      <Step n={2} title="Choose the radio model" state={modelIds.has(readModel) ? 'done' : port ? 'current' : 'todo'}>
        <ModelPicker id="read-model" label="CHIRP driver" example="UV-5R" models={models} value={readModel} onChange={setReadModel} />
      </Step>

      <Step n={3} title="Read and back up" state={readOutcome?.ok ? 'done' : port && modelIds.has(readModel) ? 'current' : 'todo'} badge={<Badge tone="amber">Experimental</Badge>}>
        <p className="small muted">Reading never changes the radio: the complete original is stored before anything is decoded. Reading radios other than the BF-F8HP is experimental and not verified on hardware.</p>
        <Button variant="primary" disabled={!canRead} loading={busy === 'Read radio'} icon={<HardDriveDownload size={14} />} onClick={() => setConfirmRead(true)}>{busy === 'Read radio' ? 'Reading…' : 'Read radio…'}</Button>
        {busy === 'Read radio' && <div className="stack" style={{ gap: 6 }}>
          <Progress label="Read progress" value={progress?.done} max={progress?.total ?? 1} indeterminate={!progress} />
          <div className="row"><span className="small muted grow">{progress ? `${progress.done} of ${progress.total} blocks` : 'Starting…'} · keep the cable connected</span><Button size="sm" variant="ghost" icon={<X size={13} />} onClick={() => client.cancel()}>Cancel</Button></div>
        </div>}
        {readOutcome && <Callout tone={readOutcome.ok ? 'green' : 'coral'} role={readOutcome.ok ? 'status' : 'alert'}>
          <strong>{readOutcome.ok ? 'Read complete.' : 'Read failed.'}</strong> {readOutcome.text}
          {readOutcome.wrongModel && <div style={{ marginTop: 6 }}><Button size="sm" onClick={() => { setReadOverride(true); setConfirmRead(true); }}>Read it anyway as {readModel}…</Button></div>}
        </Callout>}
      </Step>

      <section className="rail-section" aria-label="Import an image file">
        <h2><FileUp size={15} /> Or import an image file</h2>
        <p className="small muted">A CHIRP .img file is stored unchanged as a backup, then decoded into an editable copy. No radio is contacted.</p>
        <FileButton label={file ? file.name : 'Choose a .img file…'} accept=".img,application/octet-stream" disabled={!ready || !!busy} onFile={chooseFile} icon={<FileUp size={15} />} />
        {file && <>
          <p className="small muted">{file.identity?.model ? <>CHIRP suggests <strong>{file.identity.model}</strong>{file.identity.hasMetadata ? ' (from file metadata)' : ' (by image matching)'}. Confirm the exact model.</> : 'CHIRP could not identify this file; choose the model.'}</p>
          <ModelPicker id="import-model" label="Radio model (CHIRP driver)" example="UV-5R" models={models} value={importModel} onChange={setImportModel} />
          <Button variant="primary" disabled={!modelIds.has(importModel) || !!busy} loading={busy === 'Import'} icon={<FileUp size={14} />} onClick={doImport}>Import and back up</Button>
        </>}
      </section>

      {status?.ready && <div className="rail-section rail-foot"><p className="faint small">Using {status.upstream?.name} {status.upstream?.version?.slice(0, 7)} ({status.upstream?.license}) through the supervised worker, contract v{status.contract}. {models.length} models known to CHIRP; support in CHIRP is not Squawk verification.</p></div>}
    </aside>
    {!editing && <Resizer pane="before" value={railW} onChange={setRailW} min={240} max={480} initial={300} label="Resize the side panel" />}

    <section className="center" aria-label="Radio results">
      {editor && <ChannelEditorPanel editor={editor} onClose={() => onCloseEditor?.()} onOpenInLibrary={() => onOpenProfile(editor.id)} />}
      <Tabs label="Radio results" value={tab} onChange={setTab} tabs={[
          { id: 'profiles', label: 'Profiles', count: profiles.length },
          { id: 'backups', label: 'Backups', count: backups.length },
          { id: 'plan', label: 'Write review', count: preview?.plan ? preview.changedMemories : undefined },
      ]} />
      <div className="center-pad">
        {tab === 'profiles' && (profiles.length === 0
          ? <EmptyState icon={<Radio size={20} />} title="No radio profiles yet">Read a radio or import an image file. Each one becomes an editable profile bound to its original image.</EmptyState>
          : <div className="table-wrap framed"><table className="table">
            <thead><tr><th>Profile</th><th className="num">Revision</th><th>Updated</th><th /></tr></thead>
            <tbody>{profiles.map(p => <tr key={p.id} className="row-link" tabIndex={0} title="Open its channels here to edit them"
              onClick={() => onEditProfile ? onEditProfile(p.id) : onOpenProfile(p.id)}
              onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); if (onEditProfile) onEditProfile(p.id); else onOpenProfile(p.id); } }}>
              <td className="wrap"><strong>{p.name}</strong></td><td className="num">{p.headRevision}</td><td className="muted tabular">{new Date(p.updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
              <td style={{ textAlign: 'right' }} onClick={e => e.stopPropagation()}><div className="row" style={{ justifyContent: 'flex-end' }}>
                <Button size="sm" icon={<ListTree size={14} />} onClick={() => onEditProfile ? onEditProfile(p.id) : onOpenProfile(p.id)}>Edit channels</Button>
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => doPreview(p.id)}>Preview write</Button></div></td>
            </tr>)}</tbody></table></div>)}
        {tab === 'profiles' && profiles.length > 0 && <p className="next-hint"><strong>Next:</strong> click a profile to edit its channels here, then choose <strong>Preview write</strong> to compare every change with the radio's original image. Nothing is written until you approve it here.</p>}

        {tab === 'backups' && <>
          {backups.length === 0
            ? <EmptyState icon={<ShieldCheck size={20} />} title="No original images backed up yet">Every read and import stores the radio's complete original image here, checksummed and never modified.</EmptyState>
            : <div className="table-wrap framed"><table className="table">
              <thead><tr><th>Created</th><th>Model</th><th>Source</th><th className="num">Size</th><th>SHA-256</th><th /></tr></thead>
              <tbody>{backups.map(b => <tr key={b.id}><td className="tabular">{new Date(b.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>{b.model}</td><td><Badge>{b.source}</Badge></td><td className="num">{fmtBytes(b.sizeBytes)}</td><td className="mono" title={b.sha256}>{short(b.sha256)}</td>
                <td style={{ textAlign: 'right' }}><Button size="sm" variant="ghost" disabled={!!busy} icon={<Download size={13} />} onClick={() => doExport(b)}>{b.adapterId === 'qdmr' ? 'Export QDMR YAML' : 'Export .img'}</Button></td></tr>)}</tbody></table></div>}
          <p className="faint small">Backups are immutable and mirrored as read-only files. Export one to restore it with upstream CHIRP or QDMR.</p>
          {exported && <Callout tone="teal" icon={<ShieldCheck size={15} />}><strong>Exported {exported.fileName}.</strong><pre className="restore">{exported.restoreInstructions}</pre></Callout>}
        </>}

        {tab === 'plan' && <>
          {!preview && busy !== 'Write preview' && <EmptyState icon={<LockKeyhole size={20} />} title="No write plan open">Choose “Preview write” on a radio profile. The preview shows every change before anything can be approved; nothing is written.</EmptyState>}
          {!preview && busy === 'Write preview' && <Progress label="Building the write preview" indeterminate />}
          {preview && <>
            <WriteFlow preview={preview} receipt={!!receipt} writing={busy === 'Write radio'} outcome={writeOutcome} blocked={errors.length > 0} />
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <div className="grow">
                <h2 style={{ font: '600 var(--fs-lg)/1.3 var(--font-display)' }}>{preview.plan ? `${preview.changedMemories} ${preview.diff.entities ? 'codeplug entities' : 'memories'} would change` : 'No plan created'}{previewName ? <span className="muted" style={{ fontWeight: 400 }}> · {previewName}</span> : null}</h2>
                {preview.plan && <p className="mono faint small" style={{ marginTop: 4 }}>plan {preview.plan.id} · original {short(preview.plan.baseSha256)} · candidate {short(preview.plan.candidateSha256)} · revision {preview.plan.profileRevision}</p>}
              </div>
              <Badge tone="teal">Preview · nothing written</Badge>
              {errors.length ? <Badge tone="coral" dot>Blocked</Badge> : preview.plan ? <Badge tone="green" dot>Checks passed</Badge> : null}
            </div>

            {preview.findings.length > 0 && <div className="stack" style={{ gap: 6 }}>{preview.findings.map((f, i) => <Callout key={i} tone={f.level === 'error' ? 'coral' : f.level === 'warning' ? 'amber' : 'neutral'}>
              {f.number !== null ? <strong>Memory {f.number}: </strong> : null}{f.text}</Callout>)}</div>}

            {preview.diff.memories && preview.diff.memories.length > 0 && <div className="table-wrap framed"><table className="table diff-table">
              <thead><tr><th className="num">Memory</th><th>Field</th><th>On the radio now</th><th>After the write</th></tr></thead>
              <tbody>{preview.diff.memories.map((r, i) => <tr key={i}><td className="num">{r.number}</td><td className="mono">{r.field}</td><td className="mono before">{show(r.before, r.field)}</td><td className="mono after">{show(r.after, r.field)}</td></tr>)}</tbody>
            </table></div>}
            {preview.diff.bytes && 'changedBytes' in preview.diff.bytes && !preview.diff.entities && <p className="small muted">{preview.diff.bytes.changedBytes} bytes differ in {preview.diff.bytes.rangesTotal} range(s). Every memory you did not edit was verified identical after an independent decode of the candidate image.</p>}
            {preview.diff.entities && <p className="small muted">This is a DMR codeplug: open it in the Digital studio to review each changed entity. Every entity you did not edit was verified identical after an independent decode of the candidate.</p>}

            {preview.plan && <div className="pane"><div className="pane-body stack">
              <Callout tone={preview.writesEnabled ? 'teal' : 'amber'} icon={<ShieldCheck size={15} />}>
                <strong>Radio writes are limited.</strong> Squawk writes only to models on its allowlist (currently the Baofeng BF-F8HP, under supervised test), after your typed approval and a fresh check that the radio still matches your backup, and it always reads back to verify. {preview.writesEnabled ? 'This model is on the allowlist.' : 'This model is not: you can approve the plan to record your review, then use the exported original with upstream CHIRP.'}
              </Callout>
              <div className="row">
                <Button disabled={!preview.confirmationPhrase || !!receipt} icon={receipt ? <Check size={14} /> : <LockKeyhole size={14} />} onClick={() => setConfirmApprove(true)}>{receipt ? 'Approved' : 'Approve plan…'}</Button>
                {preview.writesEnabled
                  ? <Button variant="primary" disabled={!receipt || !port || !!busy || !approvedAt || now - approvedAt > 115_000} icon={<HardDriveDownload size={14} />} onClick={() => setConfirmWrite(true)}>Write to radio…</Button>
                  : <Button variant="primary" disabled title="Writing is not enabled for this model" icon={<HardDriveDownload size={14} />}>Write to radio (not enabled for this model)</Button>}
                {receipt && preview.writesEnabled && <span className="small muted tabular">{remaining > 0 ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')} left to start` : 'Approval expired: approve again'}</span>}
              </div>
              {receipt && (preview.writesEnabled
                ? <p className="small muted">Approved (binding {short(receipt.bindingSha256)}). {port ? <>The write goes to <code className="mono" data-private>{port}</code>.</> : <>Choose the radio's serial port in the left rail (Find serial ports) before writing.</>}</p>
                : <p className="small muted">Approval recorded (binding {short(receipt.bindingSha256)}). Writing is enabled only for radio models that passed Squawk's supervised write and read-back test. To change this radio, use the exported original and upstream CHIRP.</p>)}
              {busy === 'Write radio' && <div className="stack" style={{ gap: 8 }}>
                <div className="stage-list" aria-label="Write stages">{STAGE_ORDER.map(s => {
                  const at = STAGE_ORDER.indexOf(progress?.stage ?? 'checking');
                  const me = STAGE_ORDER.indexOf(s);
                  return <span key={s} className={cx('stage', me === at && 'is-active', me < at && 'is-done')}>{me < at ? <Check size={12} /> : null}{WRITE_STAGES[s]}</span>;
                })}</div>
                <Progress label="Write progress" value={progress?.done} max={progress?.total ?? 1} indeterminate={!progress} />
                <p className="small muted">{WRITE_STAGES[progress?.stage ?? 'checking'] ?? 'Working'}… Do not unplug the cable or touch the radio.</p>
              </div>}
              {writeOutcome && <Callout tone={writeOutcome.result === 'verified' ? 'green' : 'coral'} role={writeOutcome.result === 'verified' ? 'status' : 'alert'}>
                <strong>{writeOutcome.result === 'verified' ? 'Write verified.' : writeOutcome.result === 'mismatch' ? 'Read-back mismatch.' : 'Write not confirmed.'}</strong> {writeOutcome.message}
                {writeOutcome.readback && <div style={{ marginTop: 6 }}><Button size="sm" onClick={() => onOpenProfile(writeOutcome.readback!.profile.id)}>Open the radio's new profile</Button></div>}
                {writeOutcome.recovery && <details open={writeOutcome.result !== 'verified'} style={{ marginTop: 6 }}><summary>How to put the original back with CHIRP</summary><pre className="restore">{writeOutcome.recovery}</pre></details>}
              </Callout>}
            </div></div>}
          </>}
        </>}
      </div>
    </section>

    {confirmRead && <ConfirmDialog title={readOverride ? 'Read anyway?' : 'Read from radio'} mode="click" phrase={readConfirmationPhrase(readModel, port)} confirmLabel={readOverride ? 'Read anyway' : 'Read radio'} onCancel={() => { setConfirmRead(false); setReadOverride(false); }} onConfirm={doRead}>
      {readOverride && <Callout tone="amber">The radio's memory looks like a different model. Reading it as <strong>{readModel}</strong> stores it for viewing only: Squawk will never write a backup that looks like another model.</Callout>}
      <p>Squawk will send CHIRP's <strong>{readModel}</strong> clone-download commands to <code className="mono" data-private>{port}</code>. This reads the radio's memory and does not change it. The complete original is stored before anything is decoded.</p>
      <p className="small muted">Experimental: this model may not have been verified with Squawk on physical hardware. Use the cable and settings you would use with CHIRP. Do not disconnect during the read.</p>
    </ConfirmDialog>}
    {confirmApprove && preview?.plan && preview.confirmationPhrase && <ConfirmDialog title="Approve write plan" phrase={preview.confirmationPhrase} confirmLabel="Approve plan" onCancel={() => setConfirmApprove(false)} onConfirm={doApprove}>
      <p>You are approving plan <code className="mono">{preview.plan.id}</code> for <strong>{preview.plan.model}</strong>, bound to original {short(preview.plan.baseSha256)}, candidate {short(preview.plan.candidateSha256)} and profile revision {preview.plan.profileRevision}. Any change to these invalidates the approval. It expires after two minutes.</p>
      <p className="small muted">{preview.writesEnabled ? 'Approving allows one write of exactly this plan, within two minutes. You will confirm once more before anything is sent to the radio.' : 'Writing is not enabled for this model; approving records your review in the audit log.'}</p>
    </ConfirmDialog>}
    {confirmWrite && preview?.plan && <ConfirmDialog title="Write to radio" mode="click" phrase={preview.plan.id} confirmLabel="Write to radio" onCancel={() => setConfirmWrite(false)} onConfirm={doWrite}>
      <p>Squawk will write plan <code className="mono">{preview.plan.id}</code> ({preview.changedMemories} memories) to the <strong>{preview.plan.model}</strong> on <code className="mono" data-private>{port}</code>. It takes about a minute:</p>
      <ol className="write-steps"><li>Read the radio and check it still matches your backup {short(preview.plan.baseSha256)}. If not, nothing is written.</li><li>Write the approved image once (no automatic retry).</li><li>Read it back and compare with what you approved.</li></ol>
      <Callout tone="amber"><strong>Before you click:</strong> antenna or dummy load attached, radio on, cable pushed fully in. Don't press PTT or unplug anything until Squawk says it's done. Your original backup stays stored; restore instructions are shown if anything goes wrong.</Callout>
    </ConfirmDialog>}
  </div>;
}

/** One step of the read sequence in the rail; its state comes from what has actually happened. */
function Step({ n, title, state, badge, children }: { n: number; title: string; state: 'done' | 'current' | 'todo'; badge?: ReactNode; children: ReactNode }) {
  return <section className={cx('rail-section step', `step-${state}`)} aria-label={`Step ${n}: ${title}${state === 'done' ? ' (done)' : ''}`}>
    <h2><span className="step-num" aria-hidden="true">{state === 'done' ? <Check size={13} strokeWidth={3} /> : n}</span>{title}{badge}</h2>
    {children}
  </section>;
}

/** Review → approve → write → verify, drawn from the plan's real state (never from a guess). */
function WriteFlow({ preview, receipt, writing, outcome, blocked }: { preview: Preview; receipt: boolean; writing: boolean; outcome: WriteOutcome | null; blocked: boolean }) {
  type S = 'done' | 'active' | 'todo' | 'off' | 'failed';
  const writable = preview.writesEnabled;
  const verified = outcome?.result === 'verified';
  const steps: [string, S][] = [
    ['Review changes', !preview.plan || blocked ? 'failed' : 'done'],
    ['Approve (typed)', receipt || outcome ? 'done' : preview.plan && !blocked ? 'active' : 'todo'],
    ...(writable ? [
      ['Write once', outcome ? (outcome.readbackSha256 || verified ? 'done' : 'failed') : writing || receipt ? 'active' : 'todo'],
      ['Read back and verify', outcome ? (verified ? 'done' : 'failed') : 'todo'],
    ] as [string, S][] : [['Write and verify: not enabled for this model', 'off'] as [string, S]]),
  ];
  return <ol className="flow" aria-label="Write steps">{steps.map(([label, st]) => <li key={label} className={`flow-${st}`}>
    <span className="flow-dot" aria-hidden="true">{st === 'done' ? <Check size={12} strokeWidth={3} /> : st === 'failed' ? <X size={12} strokeWidth={3} /> : null}</span>
    <span>{label}</span>
  </li>)}</ol>;
}

/**
 * The channels of one radio profile, edited in place on My radios. It is the channel library
 * itself (the same grid, validation, undo and autosave), shown in a panel over the results.
 */
function ChannelEditorPanel({ editor, onClose, onOpenInLibrary }: { editor: NonNullable<Parameters<typeof RadiosPage>[0]['editor']>; onClose: () => void; onOpenInLibrary: () => void }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus(); }, [editor.id]);
  return <div className="radio-editor" role="region" aria-label={`Channels of ${editor.name}`}
    onKeyDown={e => {
      // Esc closes the panel, unless it belongs to something inside it (the grid, a field or an open menu).
      if (e.key !== 'Escape' || document.querySelector('.menu')) return;
      if ((e.target as HTMLElement).closest('.library-body, input, select, textarea')) return;
      e.preventDefault(); onClose();
    }}>
    <div className="radio-editor-head">
      <div className="dev-icon"><Radio size={16} /></div>
      <div className="grow" style={{ minWidth: 0 }}>
        <h2 ref={head} tabIndex={-1} className="radio-editor-title">{editor.name}</h2>
        <div className="faint small radio-editor-sub" title="Edits are saved in Squawk's database straight away. They reach the radio only through a write plan you review and approve.">{editor.model ? `${editor.model} · ` : ''}revision {editor.revision} · saved automatically</div>
      </div>
      <Button size="sm" variant="ghost" onClick={onOpenInLibrary} title="Open these channels in the full Channel library page">Open in library</Button>
      <Button size="sm" variant="primary" icon={<ShieldCheck size={14} />} onClick={editor.onPreviewWrite} title="Compare every change with the radio's original image. Nothing is written until you approve it.">Preview write…</Button>
      <IconButton label="Close (Esc)" icon={<X size={16} />} onClick={onClose} />
    </div>
    <div className="radio-editor-body">{editor.node}</div>
  </div>;
}
