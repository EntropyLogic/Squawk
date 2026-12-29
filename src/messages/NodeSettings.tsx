/**
 * Node settings (ADR-010): what the node is set to, and changes made the safe way.
 * Every change shows the exact plan first (channels, radio settings, frequency before and
 * after). It is written only after the user approves that plan; the core refuses it if the node
 * changed since. Squawk saves a backup file first, writes in one transaction, waits for the node
 * to restart and reads it back. Restore puts a backup back the same way.
 */
import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, Globe, History, RefreshCw, SlidersHorizontal, Trash2 } from 'lucide-react';
import { describeError } from '../domain/adapterErrors';
import {
  channelTitle, duplicateOf, freqText, onPublicMesh, presetName,
  type ApplyOutcome, type BackupInfo, type ChannelSide, type ConfigPlan, type MeshClient, type MeshStatus,
} from '../services/mesh';
import { Badge, Button, Callout, Checkbox, Dialog, Progress } from '../ui/kit';
import { PrivacyBadge } from './GroupDialogs';

type View =
  | { kind: 'overview' }
  | { kind: 'public' }
  | { kind: 'backups' }
  | { kind: 'restore'; file: string }
  | { kind: 'remove'; index: number }
  | { kind: 'working'; what: What }
  | { kind: 'done'; what: What; outcome: ApplyOutcome; label?: string };
type What = 'public' | 'restore' | 'remove';

const nodeLabel = (s: MeshStatus) => s.device?.shortName ?? s.device?.longName ?? 'your node';
const currentFreq = (s: MeshStatus) => s.lora?.frequencyMhz != null ? { slot: s.lora.slot ?? null, mhz: s.lora.frequencyMhz } : null;

export function NodeSettingsDialog({ client, status, notify, onChanged, onClose, start = 'overview' }: {
  client: MeshClient; status: MeshStatus; notify: (m: string, kind?: 'info' | 'success' | 'error') => void;
  onChanged: () => void; onClose: () => void; start?: 'overview' | 'public';
}) {
  const [view, setView] = useState<View>({ kind: start });
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const device = status.device;
  const loadBackups = useCallback(() => { client.backups().then(b => setBackups(b.filter(x => x.deviceId === device?.id)), () => setBackups([])); }, [client, device?.id]);
  useEffect(loadBackups, [loadBackups]);
  const busy = view.kind === 'working';

  async function run(what: What, apply: () => Promise<ApplyOutcome>, label?: string) {
    setView({ kind: 'working', what });
    try {
      const outcome = await apply();
      setView({ kind: 'done', what, outcome, label });
      onChanged();
      loadBackups();
      notify(outcome.verified ? 'Node settings changed and checked.' : 'The node was changed, but the check found differences.', outcome.verified ? 'success' : 'error');
    } catch (e) {
      onChanged();
      loadBackups();
      notify(describeError(e), 'error');
      setView(what === 'public' ? { kind: 'public' } : what === 'remove' ? { kind: 'overview' } : { kind: 'backups' });
    }
  }

  const title = view.kind === 'public' ? 'Join the public mesh' : view.kind === 'backups' ? 'Node backups' : view.kind === 'restore' ? 'Restore a backup' : view.kind === 'remove' ? 'Remove a channel'
    : view.kind === 'working' ? 'Changing node settings' : view.kind === 'done' ? 'Node settings changed' : 'Node settings';
  return <Dialog width={600} title={title} onClose={busy ? () => undefined : onClose}
    footer={view.kind === 'overview' ? <Button onClick={onClose}>Close</Button> : view.kind === 'done' ? <Button variant="primary" onClick={onClose}>Done</Button>
      : view.kind === 'backups' ? <><Button onClick={() => setView({ kind: 'overview' })}>Back</Button><Button onClick={onClose}>Close</Button></> : undefined}>
    {view.kind === 'overview' && <Overview status={status} backups={backups.length} onPublic={() => setView({ kind: 'public' })} onBackups={() => setView({ kind: 'backups' })}
      onRemove={index => setView({ kind: 'remove', index })} />}
    {view.kind === 'remove' && device && <PlanStep key={`rm${view.index}`} status={status} what="remove"
      load={() => client.configPlan({ recipe: 'remove_channel', index: view.index })}
      apply={plan => void run('remove', () => client.configApply(device.id, { recipe: 'remove_channel', index: view.index }, plan.digest), channelLabel(status, view.index))}
      onBack={() => setView({ kind: 'overview' })} />}
    {view.kind === 'public' && device && <PlanStep key="public" status={status} what="public"
      load={keep => client.configPlan({ recipe: 'public_longfast', keepOldPrimary: keep })}
      apply={(plan, keep) => void run('public', () => client.configApply(device.id, { recipe: 'public_longfast', keepOldPrimary: keep }, plan.digest))}
      onBack={() => setView({ kind: 'overview' })} />}
    {view.kind === 'backups' && <BackupList backups={backups} onPick={file => setView({ kind: 'restore', file })} />}
    {view.kind === 'restore' && device && <PlanStep key={view.file} status={status} what="restore" file={view.file}
      load={() => client.restorePlan(view.file)}
      apply={plan => void run('restore', () => client.restoreApply(device.id, view.file, plan.digest))}
      onBack={() => setView({ kind: 'backups' })} />}
    {view.kind === 'working' && <div className="stack">
      <Progress label="Changing node settings" indeterminate />
      <p>Saving a backup, writing the change, waiting for {nodeLabel(status)} to restart and reading its settings back.</p>
      <p className="small muted">This takes up to a minute and a half. Leave the cable plugged in. Your phone's Bluetooth connection to the node drops while it restarts.</p>
    </div>}
    {view.kind === 'done' && <Done status={status} what={view.what} label={view.label} outcome={view.outcome} onRestore={file => setView({ kind: 'restore', file })} />}
  </Dialog>;
}

const channelLabel = (s: MeshStatus, index: number) => channelTitle(s.channels.find(c => c.index === index)?.name ?? '', s.lora);

function Overview({ status, backups, onPublic, onBackups, onRemove }: { status: MeshStatus; backups: number; onPublic: () => void; onBackups: () => void; onRemove: (index: number) => void }) {
  const l = status.lora;
  const main = status.channels.find(c => c.index === 0);
  const pub = onPublicMesh(status);
  const live = status.channels.filter(c => c.role !== 'DISABLED').sort((a, b) => a.index - b.index);
  const dups = duplicateOf(status.channels, l);
  return <div className="stack">
    <dl className="kv node-kv">
      <dt>Node</dt><dd>{status.device?.longName ?? status.device?.id}{status.device?.shortName ? ` (${status.device.shortName})` : ''}</dd>
      <dt>Region</dt><dd>{l?.region ?? '–'}</dd>
      <dt>Modem preset</dt><dd>{l?.usePreset === false ? 'Custom' : presetName(l?.modemPreset)}</dd>
      <dt>Frequency</dt><dd>{freqText(currentFreq(status))}{l?.channelNum ? '' : <span className="faint"> (from the main channel's name)</span>}</dd>
      <dt>Hop limit</dt><dd>{l?.hopLimit ?? '–'}</dd>
      <dt>Transmit</dt><dd>{l?.txEnabled === false ? 'Off' : 'On'}</dd>
    </dl>
    {pub
      ? <Callout tone="green" icon={<Globe size={15} />}>On the public mesh: the LongFast channel on {freqText(currentFreq(status))}. Anyone with Meshtastic nearby can read it.</Callout>
      : <Callout icon={<Globe size={15} />}>
          <p><strong>Not on the public mesh.</strong> Most Meshtastic users talk on the public LongFast channel. This node's main channel{main?.name ? <> (“{main.name}”)</> : null} and settings put it on {freqText(currentFreq(status))}, so it can't hear them.</p>
          <div className="row" style={{ marginTop: 8 }}><Button size="sm" variant="primary" icon={<Globe size={14} />} onClick={onPublic}>Join the public mesh…</Button></div>
        </Callout>}
    <div className="stack" style={{ gap: 6 }} aria-label="Channels">
      <h3 className="node-h">Channels</h3>
      {live.map(c => <div key={c.index} className="port-row">
        <span className="faint small node-slot">Slot {c.index}{c.index === 0 ? ' · main' : ''}</span>
        <span className="grow" style={{ minWidth: 0 }}><strong>{channelTitle(c.name, l)}</strong> <PrivacyBadge privacy={c.privacy} />
          {dups.has(c.index) && <span className="small node-dup"> Same public channel as slot {dups.get(c.index)}: a duplicate.</span>}</span>
        {c.index > 0 && <Button size="sm" variant={dups.has(c.index) ? 'primary' : 'secondary'} icon={<Trash2 size={13} />} onClick={() => onRemove(c.index)}>Remove…</Button>}
      </div>)}
    </div>
    <div className="row node-backups">
      <History size={15} aria-hidden="true" />
      <span className="grow small">{backups ? `${backups} backup${backups === 1 ? '' : 's'} of this node on this computer.` : 'No backups of this node yet. Squawk makes one before every change.'}</span>
      <Button size="sm" disabled={!backups} onClick={onBackups}>Restore a backup…</Button>
    </div>
    <p className="faint small">Radio settings are shared by every group on the node, and everyone in a group needs the same ones. More settings are coming to this window.</p>
  </div>;
}

/** Load a plan, show it, take the user's approval, apply. */
function PlanStep({ status, what, file, load, apply, onBack }: {
  status: MeshStatus; what: What; file?: string;
  load: (keep: boolean) => Promise<ConfigPlan>; apply: (plan: ConfigPlan, keep: boolean) => void; onBack: () => void;
}) {
  const [keep, setKeep] = useState(true);
  const [plan, setPlan] = useState<ConfigPlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [approved, setApproved] = useState(false);
  const refresh = useCallback(() => {
    setPlan(null); setProblem(null); setApproved(false);
    load(keep).then(setPlan, e => setProblem(describeError(e)));
  }, [load, keep]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { refresh(); }, [keep]); // eslint-disable-line react-hooks/exhaustive-deps
  const main = status.channels.find(c => c.index === 0);
  const movesMain = what === 'public' && !!main?.name;
  const ready = !!plan && !plan.blockers.length && !plan.nothingToDo;
  return <div className="stack">
    {what === 'public' && <p>Switches {nodeLabel(status)} to the public LongFast channel and frequency, the ones most Meshtastic users are on.</p>}
    {what === 'restore' && file && <p>Puts back the settings saved in <span className="mono small">{file}</span>.</p>}
    {what === 'remove' && <p>Removes the channel from {nodeLabel(status)}. Channels after it move up a slot, keeping their keys.</p>}
    {movesMain && <Checkbox label={<>Keep “{main?.name}” as an extra group (same key)</>} checked={keep} onChange={e => setKeep(e.target.checked)} />}
    {problem && <Callout tone="coral"><p>{problem}</p><Button size="sm" icon={<RefreshCw size={13} />} onClick={refresh}>Try again</Button></Callout>}
    {!plan && !problem && <Progress label="Working out the change" indeterminate />}
    {plan && <PlanView plan={plan} defaultName={what === 'public' ? 'LongFast' : channelTitle('', status.lora)} />}
    {ready && <Checkbox label={<>I approve this change to {nodeLabel(status)}. Squawk saves a backup first.</>} checked={approved} onChange={e => setApproved(e.target.checked)} />}
    <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
      <Button onClick={onBack}>Back</Button>
      <Button variant="primary" disabled={!ready || !approved} onClick={() => plan && apply(plan, keep)}>Back up and change {nodeLabel(status)}</Button>
    </div>
  </div>;
}

function ChannelLabel({ side, defaultName }: { side: ChannelSide | null; defaultName: string }) {
  if (!side) return <span className="muted">Empty</span>;
  return <span><strong>{side.name || defaultName}</strong> <PrivacyBadge privacy={side.privacy} /></span>;
}

export function PlanView({ plan, defaultName }: { plan: ConfigPlan; defaultName: string }) {
  const f = plan.frequency;
  const freqChanges = freqText(f.before) !== freqText(f.after);
  return <div className="stack" style={{ gap: 10 }}>
    {plan.blockers.map(b => <Callout key={b} tone="coral">{b}</Callout>)}
    {plan.nothingToDo
      ? <Callout tone="green">Nothing to change: the node already has these settings.</Callout>
      : <>
        <div className="change-list" aria-label="What changes">
          {plan.channels.map(c => <div key={`c${c.slot}`} className="change-row">
            <span className="faint small">Slot {c.slot}{c.slot === 0 ? ' · main' : ''}</span>
            <ChannelLabel side={c.before} defaultName={defaultName} />
            <ArrowRight size={14} aria-hidden="true" />
            <span><ChannelLabel side={c.after} defaultName={defaultName} />{c.key && <span className="faint small"> · {c.key}</span>}</span>
          </div>)}
          {plan.settings.map(s => <div key={s.label} className="change-row">
            <span className="faint small">{s.label}</span><span className="muted">{s.before}</span><ArrowRight size={14} aria-hidden="true" /><strong>{s.after}</strong>
          </div>)}
          <div className="change-row">
            <span className="faint small">Frequency</span><span className="muted">{freqText(f.before)}</span><ArrowRight size={14} aria-hidden="true" />
            <strong>{freqChanges ? freqText(f.after) : 'unchanged'}</strong>
          </div>
          {plan.region && !plan.settings.some(x => x.label === 'Region') && <div className="change-row"><span className="faint small">Region</span><span className="muted">{plan.region}</span><span /><span className="faint small">unchanged</span></div>}
        </div>
        {plan.notes.length > 0 && <ul className="plan-notes small">{plan.notes.map(n => <li key={n}>{n}</li>)}</ul>}
        {plan.restart && <p className="small muted"><SlidersHorizontal size={12} aria-hidden="true" /> The node restarts to apply this, then Squawk reads its settings back to check them.</p>}
      </>}
  </div>;
}

function BackupList({ backups, onPick }: { backups: BackupInfo[]; onPick: (file: string) => void }) {
  if (!backups.length) return <p className="muted">No backups of this node on this computer yet.</p>;
  return <div className="stack" style={{ gap: 6 }}>
    <p className="small muted">Squawk saves one before every change. They hold the node's channel keys and stay on this computer.</p>
    {backups.map(b => <div key={b.file} className="port-row">
      <History size={16} aria-hidden="true" />
      <span className="grow" style={{ minWidth: 0 }}><strong>{new Date(b.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</strong><span className="mono small faint port-path">{b.file}</span></span>
      <Button size="sm" onClick={() => onPick(b.file)}>Review restore…</Button>
    </div>)}
  </div>;
}

function Done({ status, what, label, outcome, onRestore }: { status: MeshStatus; what: What; label?: string; outcome: ApplyOutcome; onRestore: (file: string) => void }) {
  const s = outcome.status;
  return <div className="stack">
    {outcome.verified
      ? <Callout tone="green" icon={<CheckCircle2 size={15} />}>
          <strong>Done and checked.</strong> {what === 'public'
            ? <>{nodeLabel(status)} is on the public mesh: LongFast on {freqText(currentFreq(s))}.</>
            : what === 'remove' ? <>“{label}” was removed from {nodeLabel(status)}.</> : <>{nodeLabel(status)} is back to the backup's settings.</>}
        </Callout>
      : <Callout tone="amber">
          <p><strong>The node was changed, but reading it back found differences:</strong></p>
          <ul className="small">{outcome.problems.map(p => <li key={p}>{p}</li>)}</ul>
          {outcome.backup && <Button size="sm" onClick={() => onRestore(outcome.backup!.file)}>Review restoring the backup…</Button>}
        </Callout>}
    {outcome.backup && <p className="small muted">Backup saved on this computer before the change: <span className="mono">{outcome.backup.file}</span>. Restore it any time from Node settings.</p>}
    {what === 'public' && outcome.verified && <p className="small">Messages on the public channel appear under <Badge tone="amber">LongFast</Badge> in the list. Anyone nearby can read them.</p>}
  </div>;
}
