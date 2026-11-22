import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CircleAlert, Download, FileUp, HardDriveDownload, LockKeyhole, Radio, RefreshCw, ShieldCheck, Usb, X } from 'lucide-react';
import { ModelPicker } from './ModelPicker';
import { describeError, normalizeError } from '../domain/adapterErrors';
import { RADIO_REFERENCES } from '../domain/fixtures';
import { ConfirmDialog } from './ConfirmDialog';
import {
  bytesToBase64, downloadBase64, readConfirmationPhrase, WRITE_STAGES,
  type ApprovalReceipt, type WriteOutcome, type BackupMeta, type Candidate, type ChirpStatus, type ExportResult, type ImageIdentity, type ModelInfo, type Preview, type ProfileSummary, type RadioClient,
} from '../services/radio';

type Tone = 'muted' | 'teal' | 'green' | 'amber' | 'red';
const Pill = ({ children, tone = 'muted' }: { children: ReactNode; tone?: Tone }) => <span className={`pill pill-${tone}`}>{children}</span>;
const short = (sha: string) => `${sha.slice(0, 12)}…`;
const fmtBytes = (n: number) => n >= 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${n} B`;
const show = (v: unknown, field?: string) => {
  if (v === null || v === undefined) return '—';
  if (v === '') return field === 'duplex' ? '"" (simplex: transmits on receive frequency)' : '(empty)';
  if (field === 'duplex' && v === 'off') return 'off (receive-only)';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
};

export function RadiosPage({ client, onOpenProfile, notify, previewRequest = null, onPreviewHandled }: {
  client: RadioClient | null; onOpenProfile: (profileId: string) => void; notify: (m: string) => void;
  /** Profile to preview on arrival (the library's "Preview write…" button). */
  previewRequest?: string | null; onPreviewHandled?: () => void;
}) {
  const native = client !== null;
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
  const [writeOutcome, setWriteOutcome] = useState<WriteOutcome | null>(null);
  /** Result of the last radio read, shown in the Read panel. */
  const [readOutcome, setReadOutcome] = useState<{ ok: boolean; text: string; wrongModel?: boolean } | null>(null);
  const [confirmRead, setConfirmRead] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [receipt, setReceipt] = useState<ApprovalReceipt | null>(null);
  const [exported, setExported] = useState<ExportResult | null>(null);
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
      setStatus(s);
      if (s.ready) setModels(await client.models().catch(() => []));
      await refresh();
    })().catch(e => notify(describeError(e)));
    let unlisten: (() => void) | undefined;
    import('@tauri-apps/api/event').then(({ listen }) => listen<{ done: number; total: number; stage?: string }>('chirp-progress', e => setProgress(e.payload)).then(u => { unlisten = u; })).catch(() => undefined);
    return () => { live = false; unlisten?.(); };
  }, [client, refresh, notify]);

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
    setFile(null); await refresh();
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
      await refresh();
    } catch (e) {
      // Shown next to the Read button (the page-top notice can be out of view) and in the notice bar.
      setReadOutcome({ ok: false, text: describeError(e), wrongModel: normalizeError(e).code === 'WRONG_MODEL' });
      notify(`Read radio failed: ${describeError(e)}`);
    } finally { setBusy(null); setProgress(null); }
  }

  async function doPreview(profileId: string) {
    if (!client) return;
    setPreview(null); setReceipt(null);
    const p = await run('Write preview', () => client.preview(profileId));
    if (p) setPreview(p);
  }

  useEffect(() => {
    if (!client || !previewRequest) return;
    onPreviewHandled?.();
    void doPreview(previewRequest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, previewRequest]);
  const previewPanel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (preview) previewPanel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [preview]);

  async function doApprove(typed: string) {
    setConfirmApprove(false);
    if (!client || !preview?.plan) return;
    const r = await run('Approve plan', () => client.approve(preview.plan!.id, typed));
    if (r) {
      setReceipt(r); setApprovedAt(Date.now()); setWriteOutcome(null);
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

  return <>
    <div className="dev-banner warn-banner"><ShieldCheck size={18} /><span><strong>Radio writes are limited.</strong> Squawk writes only to radio models on its allowlist (currently the Baofeng BF-F8HP, under supervised test), after your approval and a fresh check that the radio still matches your backup, and it always reads back to verify. Every other model: back up, inspect and plan only. Reading from other radios is <strong>experimental and not verified on hardware</strong>.</span></div>
    {!native && <div className="panel"><h3>Native app required</h3><p>Importing, reading and backing up radio images run in the Squawk desktop app, which supervises the CHIRP worker. This browser preview cannot access radios or files.</p><button className="secondary" disabled><HardDriveDownload size={16} /> Read device (native app only)</button></div>}
    {native && status && !status.ready && <div className="inline-warning"><CircleAlert size={17} /> CHIRP is not set up: {status.missing.join('; ') || status.error?.message || 'worker unavailable'}. Run <code>scripts/chirp-dev-setup.sh</code>, then reopen this page.</div>}
    {native && status?.ready && <p className="microcopy">Using {status.upstream?.name} {status.upstream?.version?.slice(0, 7)} ({status.upstream?.license}) via the supervised worker, contract v{status.contract}. {models.length} radio models known to CHIRP; support in CHIRP is not Squawk verification.</p>}

    <div className="two-columns">
      <div className="panel">
        <div className="panel-header"><div><div className="eyebrow">STEP 1 · OFFLINE</div><h3>Import a CHIRP image file</h3><p>Stores the file unchanged as an immutable backup, then decodes an editable copy. No radio is contacted.</p></div><FileUp className="muted-icon" size={20} /></div>
        <input type="file" accept=".img,application/octet-stream" disabled={!native || !status?.ready || !!busy} aria-label="CHIRP image file" onChange={e => chooseFile(e.target.files?.[0])} />
        {file && <div className="stack">
          <p className="microcopy">{file.name}: {file.identity?.model ? <>CHIRP suggests <strong>{file.identity.model}</strong>{file.identity.hasMetadata ? ' (from file metadata)' : ' (by image matching)'}. Confirm the exact model.</> : 'CHIRP could not identify this file; choose the model.'}</p>
          <ModelPicker id="import-model" label="Radio model (CHIRP driver)" example="UV-5R" models={models} value={importModel} onChange={setImportModel} />
          <button className="primary" disabled={!modelIds.has(importModel) || !!busy} onClick={doImport}><FileUp size={16} /> Import and back up</button>
        </div>}
      </div>
      <div className="panel">
        <div className="panel-header"><div><div className="eyebrow">STEP 1 · EXPERIMENTAL</div><h3>Read from a radio</h3><p>Downloads the radio's memory with CHIRP's driver. Read-only. Unverified on hardware.</p></div><Usb className="muted-icon" size={20} /></div>
        <div className="input-action"><button className="secondary" disabled={!native || !status?.ready || !!busy} onClick={async () => { const p = await run('Find ports', () => client!.discover()); if (p) { setPorts(p); setPort(''); } }}><RefreshCw size={16} /> Find serial ports</button></div>
        {ports && (ports.length === 0 ? <p className="microcopy">No serial ports found. Connect the programming cable and try again.</p> :
          <div className="radio-list" role="radiogroup" aria-label="Serial port">{ports.map(p => <label key={p.port} className={`port-option ${port === p.port ? 'selected' : ''}`}><input type="radio" name="port" value={p.port} checked={port === p.port} onChange={() => setPort(p.port)} /><span><strong className="mono">{p.port}</strong><small>{p.description}{p.vid !== null ? ` · USB ${p.vid.toString(16).padStart(4, '0')}:${(p.pid ?? 0).toString(16).padStart(4, '0')}` : ''}</small></span>{p.permission === 'denied' ? <Pill tone="red">No permission</Pill> : null}</label>)}</div>)}
        <ModelPicker id="read-model" label="Radio model (CHIRP driver)" example="UV-5R" models={models} value={readModel} onChange={setReadModel} />
        <button className="primary" disabled={!canRead} onClick={() => setConfirmRead(true)}><HardDriveDownload size={16} /> Read radio…</button>
        {busy === 'Read radio' && <div className="progress-row"><progress max={progress?.total ?? 1} value={progress?.done ?? 0} aria-label="Read progress" /><button className="subtle-button" onClick={() => client?.cancel()}><X size={15} /> Cancel</button></div>}
        {readOutcome && <div className={readOutcome.ok ? 'read-result ok' : 'inline-warning read-result'} role={readOutcome.ok ? 'status' : 'alert'}>{readOutcome.ok ? <ShieldCheck size={17} /> : <CircleAlert size={17} />}<span><strong>{readOutcome.ok ? 'Read complete.' : 'Read failed.'}</strong> {readOutcome.text}{readOutcome.wrongModel && <> <button className="link-button" onClick={() => { setReadOverride(true); setConfirmRead(true); }}>Read it anyway as {readModel}…</button></>}</span></div>}
      </div>
    </div>

    <div className="panel">
      <div className="panel-header"><div><div className="eyebrow">STEP 2</div><h3>Original image backups</h3><p>Immutable, checksummed, and mirrored as read-only files. Export one to restore it with upstream CHIRP or QDMR.</p></div></div>
      {backups.length === 0 ? <p className="microcopy">No radio images backed up yet.</p> :
        <div className="table-scroll"><table className="data-table"><thead><tr><th>CREATED</th><th>MODEL</th><th>SOURCE</th><th>SIZE</th><th>SHA-256</th><th /></tr></thead><tbody>
          {backups.map(b => <tr key={b.id}><td>{b.createdAt.replace('T', ' ').slice(0, 19)}</td><td>{b.model}</td><td><span className="source-tag">{b.source}</span></td><td>{fmtBytes(b.sizeBytes)}</td><td className="mono" title={b.sha256}>{short(b.sha256)}</td><td><button className="subtle-button" disabled={!!busy} onClick={() => doExport(b)}><Download size={15} /> {b.adapterId === 'qdmr' ? 'Export QDMR YAML' : 'Export .img'}</button></td></tr>)}
        </tbody></table></div>}
      {exported && <div className="inline-warning"><ShieldCheck size={17} /><pre className="restore">{exported.restoreInstructions}</pre></div>}
    </div>

    <div className="panel">
      <div className="panel-header"><div><div className="eyebrow">STEP 3</div><h3>Radio profiles</h3><p>Editable copies bound to their original image. Edit in the channel library, then preview the changes.</p></div></div>
      {profiles.length === 0 ? <p className="microcopy">Import or read a radio to create one.</p> : profiles.map(p => <div className="detail-row" key={p.id}><div className="mini-icon"><Radio size={17} /></div><div><strong>{p.name}</strong><span>revision {p.headRevision}</span></div><div className="header-actions"><button className="subtle-button" onClick={() => onOpenProfile(p.id)}>Edit in library</button><button className="secondary" disabled={!!busy} onClick={() => doPreview(p.id)}>Preview write</button></div></div>)}
    </div>

    {preview && <div className="panel" ref={previewPanel}>
      <div className="panel-header"><div><div className="eyebrow">WRITE PREVIEW · NOTHING IS WRITTEN</div><h3>{preview.plan ? `${preview.changedMemories} ${preview.diff.entities ? 'codeplug entities' : 'memories'} would change` : 'No plan created'}</h3>{preview.plan && <p className="mono">plan {preview.plan.id} · original {short(preview.plan.baseSha256)} · candidate {short(preview.plan.candidateSha256)} · revision {preview.plan.profileRevision}</p>}</div>{errors.length ? <Pill tone="red">Blocked</Pill> : preview.plan ? <Pill tone="green">Checks passed</Pill> : null}</div>
      {preview.findings.map((f, i) => <div key={i} className="validation-row"><CircleAlert size={16} /><span>{f.number !== null ? `Memory ${f.number}: ` : ''}{f.text}</span><Pill tone={f.level === 'error' ? 'red' : f.level === 'warning' ? 'amber' : 'muted'}>{f.level}</Pill></div>)}
      {preview.diff.memories && preview.diff.memories.length > 0 && <div className="table-scroll"><table className="data-table"><thead><tr><th>MEMORY</th><th>FIELD</th><th>ON RADIO NOW</th><th>AFTER WRITE</th></tr></thead><tbody>
        {preview.diff.memories.map((r, i) => <tr key={i}><td>{r.number}</td><td className="mono">{r.field}</td><td className="mono">{show(r.before, r.field)}</td><td className="mono">{show(r.after, r.field)}</td></tr>)}
      </tbody></table></div>}
      {preview.diff.bytes && 'changedBytes' in preview.diff.bytes && !preview.diff.entities && <p className="microcopy">{preview.diff.bytes.changedBytes} bytes differ in {preview.diff.bytes.rangesTotal} range(s). Every memory you did not edit was verified identical after an independent decode of the candidate image.</p>}
      {preview.diff.entities && <p className="microcopy">This is a DMR codeplug: open it in the Digital studio to review each changed entity. Every entity you did not edit was verified identical after an independent decode of the candidate.</p>}
      {preview.plan && <div className="review-actions">
        <button className="secondary" disabled={!preview.confirmationPhrase || !!receipt} onClick={() => setConfirmApprove(true)}><LockKeyhole size={16} /> {receipt ? 'Approved' : 'Approve plan…'}</button>
        {preview.writesEnabled
          ? <button className="primary" disabled={!receipt || !port || !!busy || !approvedAt || Date.now() - approvedAt > 115_000} onClick={() => setConfirmWrite(true)}><HardDriveDownload size={16} /> Write to radio…</button>
          : <button className="primary" disabled title="Writing is not enabled for this model"><HardDriveDownload size={16} /> Write to radio (not enabled for this model)</button>}
      </div>}
      {receipt && (preview.writesEnabled
        ? <p className="microcopy">Approved (binding {short(receipt.bindingSha256)}). Start the write within two minutes{port ? <> on <code className="mono">{port}</code></> : <>: first choose the radio's port under “Read from a radio” (Find serial ports)</>}. If it runs out, approve again.</p>
        : <p className="microcopy">Approval recorded (binding {short(receipt.bindingSha256)}). Writing is enabled only for radio models that passed Squawk's supervised write and read-back test. To change this radio, use the exported original and upstream CHIRP.</p>)}
      {busy === 'Write radio' && <div className="progress-row"><progress max={progress?.total ?? 1} value={progress?.done ?? 0} aria-label="Write progress" /><span className="microcopy">{WRITE_STAGES[progress?.stage ?? 'checking'] ?? 'Working'}… Do not unplug the cable or touch the radio.</span></div>}
      {writeOutcome && <div className={writeOutcome.result === 'verified' ? 'read-result ok' : 'inline-warning read-result'} role={writeOutcome.result === 'verified' ? 'status' : 'alert'}>
        {writeOutcome.result === 'verified' ? <ShieldCheck size={17} /> : <CircleAlert size={17} />}
        <span><strong>{writeOutcome.result === 'verified' ? 'Write verified.' : writeOutcome.result === 'mismatch' ? 'Read-back mismatch.' : 'Write not confirmed.'}</strong> {writeOutcome.message}
          {writeOutcome.readback && <> <button className="link-button" onClick={() => onOpenProfile(writeOutcome.readback!.profile.id)}>Open the radio's new profile</button></>}
          {writeOutcome.recovery && <details open={writeOutcome.result !== 'verified'}><summary>How to put the original back with CHIRP</summary><pre className="restore">{writeOutcome.recovery}</pre></details>}
        </span></div>}
    </div>}

    <div className="panel"><div className="panel-header"><div><h3>Reference devices</h3><p>Upstream support is not Squawk verification.</p></div></div><div className="radio-card-grid">{RADIO_REFERENCES.map(r => <div key={r.id} className="radio-card"><div className="radio-icon"><Radio size={25} /></div><strong>{r.vendor} {r.model}</strong><span>{r.kind.toUpperCase()} · {r.upstream}</span><Pill tone="amber">Unverified</Pill></div>)}</div></div>

    {confirmRead && <ConfirmDialog title={readOverride ? 'Read anyway?' : 'Read from radio'} mode="click" phrase={readConfirmationPhrase(readModel, port)} confirmLabel={readOverride ? 'Read anyway' : 'Read radio'} onCancel={() => { setConfirmRead(false); setReadOverride(false); }} onConfirm={doRead}>
      {readOverride && <p className="inline-warning">The radio's memory looks like a different model. Reading it as <strong>{readModel}</strong> stores it for viewing only: Squawk will never write a backup that looks like another model.</p>}
      <p>Squawk will send CHIRP's <strong>{readModel}</strong> clone-download commands to <code className="mono">{port}</code>. This reads the radio's memory and does not change it. The complete original is stored before anything is decoded.</p>
      <p className="microcopy">Experimental: this model has not been verified with Squawk on physical hardware. Use the cable and settings you would use with CHIRP. Do not disconnect during the read.</p>
    </ConfirmDialog>}
    {confirmApprove && preview?.plan && preview.confirmationPhrase && <ConfirmDialog title="Approve write plan" phrase={preview.confirmationPhrase} confirmLabel="Approve plan" onCancel={() => setConfirmApprove(false)} onConfirm={doApprove}>
      <p>You are approving plan <code className="mono">{preview.plan.id}</code> for <strong>{preview.plan.model}</strong>, bound to original {short(preview.plan.baseSha256)}, candidate {short(preview.plan.candidateSha256)} and profile revision {preview.plan.profileRevision}. Any change to these invalidates the approval. It expires after two minutes.</p>
      <p className="microcopy">{preview.writesEnabled ? 'Approving allows one write of exactly this plan, within two minutes. You will confirm once more before anything is sent to the radio.' : 'Writing is not enabled for this model; approving records your review in the audit log.'}</p>
    </ConfirmDialog>}
    {confirmWrite && preview?.plan && <ConfirmDialog title="Write to radio" mode="click" phrase={preview.plan.id} confirmLabel="Write to radio" onCancel={() => setConfirmWrite(false)} onConfirm={doWrite}>
      <p>Squawk will write plan <code className="mono">{preview.plan.id}</code> ({preview.changedMemories} memories) to the <strong>{preview.plan.model}</strong> on <code className="mono">{port}</code>. It takes about a minute:</p>
      <ol className="write-steps"><li>Read the radio and check it still matches your backup {short(preview.plan.baseSha256)}. If not, nothing is written.</li><li>Write the approved image once (no automatic retry).</li><li>Read it back and compare with what you approved.</li></ol>
      <p className="microcopy"><strong>Before you click:</strong> antenna or dummy load attached, radio on, cable pushed fully in. Don't press PTT or unplug anything until Squawk says it's done. Your original backup stays stored; restore instructions are shown if anything goes wrong.</p>
    </ConfirmDialog>}
  </>;
}

