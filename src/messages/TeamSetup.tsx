/**
 * Team setup (ADR-010): one set of channels and radio settings for many radios, for example an
 * emergency response team. Create the team once; then plug radios in one after another. Each
 * radio shows its exact change (channels, radio settings, its new name), and one click backs it
 * up, writes, waits for the restart and checks it. Phones can join with the team's QR code.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { AlertTriangle, CheckCircle2, Plug, Plus, QrCode as QrIcon, Trash2, Usb, UsersRound } from 'lucide-react';
import { describeError } from '../domain/adapterErrors';
import {
  freqText, GROUP_NAME_LIMIT_BYTES, presetName, utf8Bytes,
  type ApplyOutcome, type ConfigPlan, type MeshClient, type MeshStatus, type PortInfo, type TeamInfo, type TeamLink, type TeamSpec,
} from '../services/mesh';
import { Badge, Button, Callout, Checkbox, Dialog, Field, Input, Progress, Segmented, Select } from '../ui/kit';
import { PrivacyBadge } from './GroupDialogs';
import { PlanView } from './NodeSettings';
import { QrCode } from './QrCode';

type Notify = (m: string, kind?: 'info' | 'success' | 'error') => void;
type View = { kind: 'list' } | { kind: 'create' } | { kind: 'team'; file: string } | { kind: 'qr'; file: string } | { kind: 'setup'; file: string };

const REGIONS = ['US', 'EU_868', 'EU_433', 'ANZ', 'ANZ_433', 'NZ_865', 'CN', 'JP', 'KR', 'TW', 'IN', 'TH', 'RU', 'UA_433', 'UA_868', 'MY_433', 'MY_919',
  'SG_923', 'PH_433', 'PH_868', 'PH_915', 'KZ_433', 'KZ_863', 'NP_865', 'BR_902', 'LORA_24'];
/** Regions where Squawk knows the public mesh's frequency (worker REGION_BANDS). */
const PUBLIC_KNOWN = new Set(['US', 'EU_868', 'EU_433', 'ANZ']);
const LOCATION_TEXT = { exact: 'Exact', approximate: 'Approximate (about 1.5 km)', off: 'Not shared' } as const;

export function TeamDialog({ client, status, notify, connect, lastPort, onChanged, onClose }: {
  client: MeshClient; status: MeshStatus | null; notify: Notify;
  /** Connect a USB port the way the Messages page does (it remembers the port). */
  connect: (transport: 'serial' | 'simulator', port?: string) => Promise<boolean>;
  lastPort: string | null; onChanged: () => void; onClose: () => void;
}) {
  const [teams, setTeams] = useState<TeamInfo[] | null>(null);
  const [view, setView] = useState<View>({ kind: 'list' });
  const load = useCallback(() => client.teams().then(t => { setTeams(t); return t; }), [client]);
  useEffect(() => { load().then(t => { if (!t.length) setView({ kind: 'create' }); }, e => notify(describeError(e), 'error')); }, [load, notify]);
  const team = 'file' in view ? teams?.find(t => t.file === view.file) ?? null : null;
  const busyRef = useRef(false);

  const title = view.kind === 'create' ? 'New team' : view.kind === 'list' ? 'Teams' : view.kind === 'qr' ? `Set up phones for ${team?.name ?? 'the team'}`
    : view.kind === 'setup' ? `Set up radios for ${team?.name ?? 'the team'}` : team?.name ?? 'Team';
  return <Dialog width={720} title={title} onClose={() => { if (!busyRef.current) onClose(); }}
    footer={view.kind === 'list' ? <><Button onClick={onClose}>Close</Button><Button variant="primary" icon={<Plus size={14} />} onClick={() => setView({ kind: 'create' })}>New team</Button></>
      : view.kind === 'team' ? <><Button onClick={() => setView({ kind: 'list' })}>All teams</Button><Button onClick={onClose}>Close</Button></> : undefined}>
    {view.kind === 'list' && (teams === null ? <Progress label="Loading teams" indeterminate /> : <TeamList teams={teams} onOpen={file => setView({ kind: 'team', file })} />)}
    {view.kind === 'create' && <CreateTeam client={client} status={status} notify={notify} onCancel={() => teams?.length ? setView({ kind: 'list' }) : onClose()}
      onCreated={t => { void load(); setView({ kind: 'team', file: t.file }); }} />}
    {view.kind === 'team' && team && <TeamView team={team} onSetup={() => setView({ kind: 'setup', file: team.file })} onQr={() => setView({ kind: 'qr', file: team.file })}
      onDelete={async () => { try { await client.teamDelete(team.file); notify(`Deleted “${team.name}” from this computer.`, 'success'); await load(); setView({ kind: 'list' }); } catch (e) { notify(describeError(e), 'error'); } }} />}
    {view.kind === 'qr' && team && <TeamQr client={client} team={team} onBack={() => setView({ kind: 'team', file: team.file })} />}
    {view.kind === 'setup' && team && <SetupRadios client={client} status={status} team={team} notify={notify} connect={connect} lastPort={lastPort} busyRef={busyRef}
      onChanged={() => { onChanged(); void load(); }} onDone={() => setView({ kind: 'team', file: team.file })} />}
  </Dialog>;
}

function TeamList({ teams, onOpen }: { teams: TeamInfo[]; onOpen: (file: string) => void }) {
  if (!teams.length) return <p className="muted">No teams yet.</p>;
  return <div className="stack" style={{ gap: 6 }}>{teams.map(t => <button key={t.file} type="button" className="port-row team-row" onClick={() => onOpen(t.file)}>
    <UsersRound size={16} aria-hidden="true" />
    <span className="grow" style={{ minWidth: 0, textAlign: 'left' }}><strong>{t.name}</strong>
      <span className="small faint"> · {t.members.length} radio{t.members.length === 1 ? '' : 's'} set up · {t.region} · {freqText(t.frequency)}</span></span>
  </button>)}</div>;
}

function CreateTeam({ client, status, notify, onCancel, onCreated }: { client: MeshClient; status: MeshStatus | null; notify: Notify; onCancel: () => void; onCreated: (t: TeamInfo) => void }) {
  const nodeRegion = status?.lora?.region && status.lora.region !== 'UNSET' ? status.lora.region : null;
  const [name, setName] = useState('');
  const [extra, setExtra] = useState('');
  const [region, setRegion] = useState(nodeRegion ?? 'US');
  const [frequency, setFrequency] = useState<'public' | 'separate'>('public');
  const [prefix, setPrefix] = useState('');
  const [location, setLocation] = useState<TeamSpec['location']>('exact');
  const [publicChannel, setPublicChannel] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const trimmed = name.trim();
  const autoPrefix = trimmed.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'Team';
  const usedPrefix = (prefix.trim() || autoPrefix);
  const extraName = extra.trim();
  const nameBad = !trimmed || utf8Bytes(trimmed) > GROUP_NAME_LIMIT_BYTES;
  const extraBad = !!extraName && (utf8Bytes(extraName) > GROUP_NAME_LIMIT_BYTES || extraName.toLowerCase() === trimmed.toLowerCase());
  const prefixBad = !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,11}$/.test(usedPrefix);
  const publicOk = PUBLIC_KNOWN.has(region);
  const freq = publicOk ? frequency : 'separate';

  async function create() {
    setBusy(true); setProblem(null);
    try {
      const t = await client.teamCreate({ name: trimmed, extraChannels: extraName ? [extraName] : [], region, frequency: freq, prefix: usedPrefix, location,
        publicChannel: freq === 'public' && publicChannel });
      notify(`Created the team “${t.name}”. Its keys are saved privately on this computer.`, 'success');
      onCreated(t);
    } catch (e) { setProblem(describeError(e)); } finally { setBusy(false); }
  }

  return <div className="stack">
    <p className="small muted">Every radio set up from a team gets the same private channels and radio settings, so they can all talk to each other. Squawk keeps the team's keys in a private file on this computer, so you can add radios later.</p>
    <div className="team-form">
      <Field label="Team name" htmlFor="team-name" hint={`The team's main channel · ${utf8Bytes(trimmed)}/${GROUP_NAME_LIMIT_BYTES} bytes`} error={trimmed && nameBad ? 'Too long for a Meshtastic channel name.' : undefined}>
        <Input id="team-name" value={name} maxLength={24} placeholder="ERT" autoFocus onChange={e => setName(e.target.value)} />
      </Field>
      <Field label="Extra private channel (optional)" htmlFor="team-extra" hint="For example Command or Medical" error={extraBad ? 'Use a different short name.' : undefined}>
        <Input id="team-extra" value={extra} maxLength={24} placeholder="Command" onChange={e => setExtra(e.target.value)} />
      </Field>
      <Field label="Region" htmlFor="team-region" hint={nodeRegion ? `Your connected radio uses ${nodeRegion}.` : 'Where the team operates. It sets the legal frequencies.'}>
        <Select id="team-region" value={region} onChange={e => setRegion(e.target.value)}>{REGIONS.map(r => <option key={r} value={r}>{r}</option>)}</Select>
      </Field>
      <Field label="Radio names" htmlFor="team-prefix" hint={`Radios become ${usedPrefix}-01, ${usedPrefix}-02, …`} error={prefixBad ? 'Start with a letter or digit; up to 12 characters.' : undefined}>
        <Input id="team-prefix" value={prefix} maxLength={12} placeholder={autoPrefix} onChange={e => setPrefix(e.target.value)} />
      </Field>
    </div>
    <div className="stack" style={{ gap: 6 }}>
      <span className="field-label">Frequency</span>
      <div className="privacy-choice" role="radiogroup" aria-label="Frequency">
        <button type="button" role="radio" aria-checked={freq === 'public'} disabled={!publicOk} className="choice" onClick={() => setFrequency('public')}>
          <span><strong>Same as the public mesh</strong><span className="small muted">{publicOk ? 'LongFast’s frequency. Team radios can also hear and relay through public nodes.' : `Squawk doesn't know the public frequency for ${region} yet.`}</span></span>
        </button>
        <button type="button" role="radio" aria-checked={freq === 'separate'} className="choice" onClick={() => setFrequency('separate')}>
          <span><strong>A separate frequency</strong><span className="small muted">Quieter, but only team radios are on it: no help from public relays.</span></span>
        </button>
      </div>
    </div>
    <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
      <span className="field-label">Location on the team's channels</span>
      <Segmented label="Location on the team's channels" value={location} onChange={setLocation}
        options={(['exact', 'approximate', 'off'] as const).map(id => ({ id, label: LOCATION_TEXT[id] }))} />
    </div>
    {freq === 'public' && <Checkbox label="Also keep the public LongFast channel on team radios" checked={publicChannel} onChange={e => setPublicChannel(e.target.checked)} />}
    {problem && <Callout tone="coral">{problem}</Callout>}
    <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
      <Button onClick={onCancel}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={busy || nameBad || extraBad || prefixBad} onClick={() => void create()}>Create team</Button>
    </div>
  </div>;
}

function TeamSummary({ team }: { team: TeamInfo }) {
  return <dl className="kv node-kv">
    <dt>Channels</dt><dd className="row" style={{ gap: 6, flexWrap: 'wrap' }}>{team.channels.map((c, i) => <span key={i}><strong>{c.name || 'LongFast'}</strong> <PrivacyBadge privacy={c.privacy} /></span>)}</dd>
    <dt>Radio settings</dt><dd>{team.region} · {presetName(team.modemPreset)} · {freqText(team.frequency)} · {team.hopLimit} hops</dd>
    <dt>Location</dt><dd>{LOCATION_TEXT[team.location]} on the team's channels</dd>
    <dt>Radio names</dt><dd>{team.prefix}-01, {team.prefix}-02, …</dd>
  </dl>;
}

function TeamView({ team, onSetup, onQr, onDelete }: { team: TeamInfo; onSetup: () => void; onQr: () => void; onDelete: () => void }) {
  const [confirm, setConfirm] = useState(false);
  return <div className="stack">
    <TeamSummary team={team} />
    {team.notes.map(n => <Callout key={n}>{n}</Callout>)}
    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      <Button variant="primary" icon={<Usb size={14} />} onClick={onSetup}>Set up radios…</Button>
      <Button icon={<QrIcon size={14} />} onClick={onQr}>QR code for phones…</Button>
    </div>
    <div className="stack" style={{ gap: 6 }}>
      <h3 className="node-h">Radios set up ({team.members.length})</h3>
      {!team.members.length && <p className="small muted">None yet. Plug a radio into this computer and choose Set up radios.</p>}
      {team.members.map(m => <div key={m.deviceId} className="port-row">
        {m.verified ? <CheckCircle2 size={16} className="ok-icon" aria-label="Checked" /> : <AlertTriangle size={16} className="warn-icon" aria-label="Not checked" />}
        <span className="grow" style={{ minWidth: 0 }}><strong>{m.longName}</strong> <span className="small faint">({m.shortName}) · <span className="mono">{m.deviceId}</span> · {new Date(m.setUpAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span></span>
        <span className="small">{m.verified ? 'Checked' : 'Differences found'}</span>
      </div>)}
    </div>
    <div className="row node-backups">
      <Trash2 size={15} aria-hidden="true" />
      <span className="grow small">Deleting the team removes its keys from this computer. Radios already set up keep working.</span>
      {confirm ? <><Button size="sm" onClick={() => setConfirm(false)}>Keep it</Button><Button size="sm" variant="danger" onClick={onDelete}>Delete “{team.name}”</Button></>
        : <Button size="sm" onClick={() => setConfirm(true)}>Delete team…</Button>}
    </div>
  </div>;
}

function TeamQr({ client, team, onBack }: { client: MeshClient; team: TeamInfo; onBack: () => void }) {
  const [link, setLink] = useState<TeamLink | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { client.teamLink(team.file).then(setLink, e => setProblem(describeError(e))); }, [client, team.file]);
  return <div className="stack">
    {problem && <Callout tone="coral">{problem}</Callout>}
    {!link && !problem && <Progress label="Building the team's code" indeterminate />}
    {link && <div className="invite">
      <QrCode text={link.url} label={`Setup code for ${team.name}`} />
      <div className="stack" style={{ gap: 8 }}>
        <p>In the Meshtastic app, a member opens their radio's channel settings and scans this code. Their radio gets the team's channels and radio settings.</p>
        <Callout tone="amber">This code carries the team's keys. Anyone who scans it can read and post in the team's channels. Show it only to team members.</Callout>
        <p className="small muted">Scanning replaces the radio's channels. Members name their radio themselves in the app; radios set up here are named for you.</p>
      </div>
    </div>}
    <div className="row" style={{ justifyContent: 'flex-end' }}><Button onClick={onBack}>Back</Button></div>
  </div>;
}

type Stage = { kind: 'waiting' } | { kind: 'connecting'; port: string } | { kind: 'ready' } | { kind: 'working' } | { kind: 'done'; outcome: ApplyOutcome; name: string } | { kind: 'unplug'; port: string | null; name: string };

/** One radio after another: plug in, review, one click, unplug, next. */
function SetupRadios({ client, status, team, notify, connect, lastPort, busyRef, onChanged, onDone }: {
  client: MeshClient; status: MeshStatus | null; team: TeamInfo; notify: Notify; connect: (t: 'serial' | 'simulator', port?: string) => Promise<boolean>;
  lastPort: string | null; busyRef: MutableRefObject<boolean>; onChanged: () => void; onDone: () => void;
}) {
  const connected = !!status?.connected;
  const device = status?.device ?? null;
  const [stage, setStage] = useState<Stage>(connected ? { kind: 'ready' } : { kind: 'waiting' });
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const member = device ? team.members.find(m => m.deviceId === device.id) : undefined;
  const [longName, setLongName] = useState('');
  const [shortName, setShortName] = useState('');
  const [plan, setPlan] = useState<ConfigPlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const declined = useRef(new Set<string>());
  const connectRef = useRef(connect);
  connectRef.current = connect;

  // Names: the radio's own if it is already on the roster, otherwise the team's next name.
  useEffect(() => {
    if (!device) return;
    setLongName(member?.longName ?? team.nextName.longName);
    setShortName(member?.shortName ?? team.nextName.shortName);
  }, [device?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A radio is connected: what would change?
  useEffect(() => {
    if (stage.kind !== 'ready' || !connected || !longName.trim() || !shortName.trim()) return;
    setPlan(null); setProblem(null);
    const t = setTimeout(() => {
      client.configPlan({ recipe: 'apply_team', team: team.file, longName: longName.trim(), shortName: shortName.trim() }).then(setPlan, e => setProblem(describeError(e)));
    }, 300);
    return () => clearTimeout(t);
  }, [stage.kind, connected, device?.id, longName, shortName, client, team.file]);

  useEffect(() => { if (connected && (stage.kind === 'waiting' || stage.kind === 'connecting')) setStage({ kind: 'ready' }); }, [connected, stage.kind]);
  useEffect(() => { if (!connected && stage.kind === 'ready') setStage({ kind: 'waiting' }); }, [connected, stage.kind]);

  // Waiting: look for a radio every two seconds (listing ports opens nothing), and connect to it.
  // After a radio is done, wait until its port is gone (unplugged) first.
  useEffect(() => {
    if (stage.kind !== 'waiting' && stage.kind !== 'unplug') return;
    let stop = false;
    const tick = async () => {
      const found = await client.discover().catch(() => [] as PortInfo[]);
      if (stop) return;
      setPorts(found);
      for (const p of declined.current) if (!found.some(f => f.port === p)) declined.current.delete(p);   // replugged: try it again
      if (stage.kind === 'unplug') {
        if (!stage.port || !found.some(p => p.port === stage.port)) setStage({ kind: 'waiting' });
        return;
      }
      const next = found.find(p => p.likely && !declined.current.has(p.port));
      if (next) {
        setStage({ kind: 'connecting', port: next.port });
        if (!(await connectRef.current('serial', next.port))) { declined.current.add(next.port); setStage({ kind: 'waiting' }); }
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 2000);
    return () => { stop = true; clearInterval(id); };
  }, [stage, client]);

  async function apply() {
    if (!plan || !device) return;
    const name = longName.trim();
    setStage({ kind: 'working' }); busyRef.current = true;
    try {
      const outcome = await client.configApply(device.id, { recipe: 'apply_team', team: team.file, longName: name, shortName: shortName.trim() }, plan.digest);
      setStage({ kind: 'done', outcome, name });
      notify(outcome.verified ? `${name} is set up and checked.` : `${name} was changed, but the check found differences.`, outcome.verified ? 'success' : 'error');
    } catch (e) {
      notify(describeError(e), 'error'); setProblem(describeError(e)); setStage(connected ? { kind: 'ready' } : { kind: 'waiting' });
    } finally { busyRef.current = false; onChanged(); }
  }

  async function next(name: string) {
    await client.disconnect().catch(() => undefined);
    onChanged();
    setStage({ kind: 'unplug', port: lastPort, name });
  }

  const done = team.members.length;
  return <div className="stack">
    <div className="row team-progress"><UsersRound size={15} aria-hidden="true" /><span className="grow small">{done} radio{done === 1 ? '' : 's'} set up for {team.name} so far.</span>
      <Button size="sm" onClick={onDone}>Finish</Button></div>

    {stage.kind === 'waiting' && <div className="team-plug">
      <Plug size={22} aria-hidden="true" />
      <div className="stack" style={{ gap: 4 }}>
        <strong>Plug in a radio</strong>
        <span className="small muted">Use a USB data cable. Squawk connects as soon as it sees a Meshtastic radio; connecting only reads its settings.</span>
        {ports.length > 0 && !ports.some(p => p.likely) && <span className="small faint">Seen: {ports.map(p => p.description || p.port).join(', ')} (not a Meshtastic radio).</span>}
      </div>
      <Progress label="Looking for a radio" indeterminate />
    </div>}
    {stage.kind === 'connecting' && <Progress label={`Connecting to ${stage.port.replace(/^\/dev\//, '')}`} indeterminate />}
    {stage.kind === 'unplug' && <Callout tone="green" icon={<CheckCircle2 size={15} />}><strong>{stage.name} is done.</strong> Unplug it, then plug in the next radio.</Callout>}

    {stage.kind === 'ready' && device && <>
      <div className="row" style={{ gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <strong>{device.longName ?? device.id}</strong><span className="small faint mono">{device.id}</span>
        {device.simulated && <Badge tone="amber">Simulated</Badge>}
        {member && <Badge tone={member.verified ? 'green' : 'amber'}>{member.verified ? `Already set up as ${member.longName}` : 'Set up before, with differences'}</Badge>}
      </div>
      <div className="team-form">
        <Field label="Radio name" htmlFor="radio-long"><Input id="radio-long" value={longName} maxLength={39} onChange={e => setLongName(e.target.value)} /></Field>
        <Field label="Short name" htmlFor="radio-short" hint="Up to 4 characters"><Input id="radio-short" value={shortName} maxLength={4} onChange={e => setShortName(e.target.value)} /></Field>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        {plan?.nothingToDo
          ? <Button variant="primary" onClick={() => void next(longName.trim())}>Next radio</Button>
          : <><Button onClick={() => void next(device.longName ?? device.id)}>Skip this radio</Button>
            <Button variant="primary" disabled={!plan || !!plan.blockers.length} onClick={() => void apply()}>Back up and set up as {longName.trim() || '…'}</Button></>}
      </div>
      {problem && <Callout tone="coral">{problem}</Callout>}
      {!plan && !problem && <Progress label="Working out the change" indeterminate />}
      {plan && <><h3 className="node-h">What changes on this radio</h3><PlanView plan={plan} defaultName="LongFast" /></>}
    </>}

    {stage.kind === 'working' && <div className="stack">
      <Progress label="Setting up the radio" indeterminate />
      <p>Saving a backup, writing the team's settings, waiting for the radio to restart and checking it. Leave it plugged in; this takes up to a minute and a half.</p>
    </div>}

    {stage.kind === 'done' && <div className="stack">
      {stage.outcome.verified
        ? <Callout tone="green" icon={<CheckCircle2 size={15} />}><strong>{stage.name} is set up and checked.</strong> It is on {team.name}'s channels at {freqText(stage.outcome.status.lora?.frequencyMhz != null ? { slot: stage.outcome.status.lora.slot ?? null, mhz: stage.outcome.status.lora.frequencyMhz } : null)}.</Callout>
        : <Callout tone="amber"><p><strong>{stage.name} was changed, but the check found differences:</strong></p><ul className="small">{stage.outcome.problems.map(p => <li key={p}>{p}</li>)}</ul>
            <p className="small">Its backup is in Node settings, Restore a backup.</p></Callout>}
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        <Button onClick={onDone}>Finish</Button>
        <Button variant="primary" icon={<Usb size={14} />} onClick={() => void next(stage.name)}>Next radio</Button>
      </div>
    </div>}
  </div>;
}
