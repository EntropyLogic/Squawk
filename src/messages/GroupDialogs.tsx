/**
 * Groups, made simple: a group is a Meshtastic channel. The wizard asks for a name and who can
 * read it, picks a free slot, shows the exact change, and writes it only after the user
 * approves. Invites carry the group's key, so they are shown only here and never stored.
 * Joining never changes the radio-wide settings (region, preset, frequency slot); when they
 * differ, Squawk explains and changes nothing.
 */
import { useEffect, useState } from 'react';
import { Check, Copy, Globe, Link2, Lock, ShieldAlert, Users } from 'lucide-react';
import { describeError } from '../domain/adapterErrors';
import { GROUP_NAME_LIMIT_BYTES, PRIVACY_TEXT, presetName, utf8Bytes, type InviteLink, type InvitePreview, type MeshClient, type MeshStatus } from '../services/mesh';
import { Badge, Button, Callout, Checkbox, Dialog, Field, Input, Progress, Textarea } from '../ui/kit';
import { QrCode } from './QrCode';

const deviceName = (s: MeshStatus) => s.device?.longName ?? s.device?.shortName ?? s.device?.id ?? 'your node';

export function PrivacyBadge({ privacy }: { privacy: 'public' | 'private' | 'unencrypted' | null }) {
  if (!privacy) return null;
  return privacy === 'private'
    ? <Badge tone="teal" title={PRIVACY_TEXT.private.detail}><Lock size={11} aria-hidden="true" />Private</Badge>
    : <Badge tone="amber" title={PRIVACY_TEXT[privacy].detail}><Globe size={11} aria-hidden="true" />{privacy === 'public' ? 'Public · not private' : 'Not encrypted'}</Badge>;
}

function radioLine(s: MeshStatus) {
  const l = s.lora;
  if (!l) return null;
  return `${l.region ?? '?'} · ${l.usePreset === false ? 'custom modem settings' : presetName(l.modemPreset)} · frequency slot ${l.channelNum ?? 0}`;
}

export function GroupWizard({ client, status, onClose, onCreated, notify, initial }: {
  client: MeshClient; status: MeshStatus; onClose: () => void; onCreated: (index: number) => void; notify: (m: string, kind?: 'info' | 'success' | 'error') => void;
  /** Filled in from the assistant's suggestion; the user still reviews and approves the change. */
  initial?: { name: string; privacy: 'private' | 'public' };
}) {
  const [step, setStep] = useState<'about' | 'review' | 'invite'>('about');
  const [name, setName] = useState(initial?.name ?? '');
  const [privacy, setPrivacy] = useState<'private' | 'public'>(initial?.privacy ?? 'private');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [invite, setInvite] = useState<InviteLink | null>(null);
  const free = status.channels.filter(c => c.role === 'DISABLED' && c.index >= 1).map(c => c.index);
  const slot = free[0];
  const trimmed = name.trim();
  const bytes = utf8Bytes(trimmed);
  const taken = status.channels.some(c => c.role !== 'DISABLED' && c.name.toLowerCase() === trimmed.toLowerCase());
  const nameOk = trimmed.length > 0 && bytes <= GROUP_NAME_LIMIT_BYTES && !taken;
  const device = status.device;

  async function write() {
    if (!device || slot === undefined) return;
    setBusy(true); setProblem(null);
    try {
      const ch = await client.addGroup(device.id, slot, trimmed, privacy);
      notify(`Added “${ch.name}” to ${deviceName(status)} (slot ${ch.index}).`, 'success');
      onCreated(ch.index);
      setInvite(await client.invite(ch.index));
      setStep('invite');
    } catch (e) { setProblem(describeError(e)); } finally { setBusy(false); }
  }

  const footer = step === 'about'
    ? <><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!nameOk || slot === undefined} onClick={() => setStep('review')}>Review</Button></>
    : step === 'review'
      ? <><Button onClick={() => setStep('about')}>Back</Button><Button variant="primary" loading={busy} disabled={!understood || busy} onClick={() => void write()}>Add group to {device?.shortName ?? 'node'}</Button></>
      : <Button variant="primary" onClick={onClose}>Done</Button>;

  return <Dialog width={560} title={step === 'invite' ? `Invite people to “${trimmed}”` : 'New group'} onClose={onClose} footer={footer}>
    {step === 'about' && <div className="stack">
      {slot === undefined && <Callout tone="amber">All seven group slots on {deviceName(status)} are in use. Remove a group in the Meshtastic app first.</Callout>}
      <Field label="Group name" htmlFor="group-name" hint={`${bytes}/${GROUP_NAME_LIMIT_BYTES} bytes · Meshtastic group names are short.`} error={taken ? 'A group with that name is already on this node.' : bytes > GROUP_NAME_LIMIT_BYTES ? 'Too long for a Meshtastic group name.' : undefined}>
        <Input id="group-name" value={name} maxLength={24} onChange={e => setName(e.target.value)} placeholder="Ridge crew" autoFocus />
      </Field>
      <div className="privacy-choice" role="radiogroup" aria-label="Who can read it">
        <button type="button" role="radio" aria-checked={privacy === 'private'} className="choice" onClick={() => setPrivacy('private')}>
          <Lock size={18} /><span><strong>Private</strong><span className="small muted">A new secret key. Only people you invite can read it.</span></span>
        </button>
        <button type="button" role="radio" aria-checked={privacy === 'public'} className="choice" onClick={() => setPrivacy('public')}>
          <Globe size={18} /><span><strong>Public</strong><span className="small muted">The well-known default key. Anyone with Meshtastic nearby can read it.</span></span>
        </button>
      </div>
    </div>}

    {step === 'review' && device && <div className="stack">
      <p>Squawk will write this change to <strong>{deviceName(status)}</strong> <span className="mono small faint">{device.id}</span>:</p>
      <div className="change-row"><span className="faint small">Slot {slot}</span><span className="muted">Empty</span><span aria-hidden="true">→</span>
        <span><strong>{trimmed}</strong> <PrivacyBadge privacy={privacy} />{privacy === 'private' && <span className="small muted"> new key, made on this computer</span>}</span></div>
      <p className="small muted">Nothing else changes. The radio-wide settings stay as they are ({radioLine(status)}); everyone in the group needs the same settings to hear it.</p>
      <Callout tone="amber" icon={<ShieldAlert size={15} />}>{privacy === 'private'
        ? 'Anyone with the invite can read and post in this group. Meshtastic groups have no member list, and a key cannot be taken back once shared.'
        : 'Public groups are not private: anyone with a Meshtastic radio nearby can read them.'}</Callout>
      <Checkbox label="I understand. Add this group to my node." checked={understood} onChange={e => setUnderstood(e.target.checked)} />
      {busy && <Progress label="Writing to the node" indeterminate />}
      {problem && <Callout tone="coral" role="alert">{problem}</Callout>}
    </div>}

    {step === 'invite' && invite && <InviteBody invite={invite} />}
  </Dialog>;
}

function InviteBody({ invite }: { invite: InviteLink }) {
  const [copied, setCopied] = useState(false);
  return <div className="invite">
    <QrCode text={invite.url} label={`Invite to ${invite.name}`} />
    <div className="stack" style={{ gap: 10, minWidth: 0 }}>
      <div className="row"><strong>{invite.name || 'Primary channel'}</strong><PrivacyBadge privacy={invite.privacy} /></div>
      <p className="small muted">Scan this with the Meshtastic app, or send the link. It adds the group without changing anything else on their radio.</p>
      <Textarea className="mono invite-link" readOnly value={invite.url} rows={3} aria-label="Invite link" onFocus={e => e.currentTarget.select()} />
      <Button icon={copied ? <Check size={14} /> : <Copy size={14} />} onClick={() => { void navigator.clipboard?.writeText(invite.url); setCopied(true); }}>{copied ? 'Copied' : 'Copy link'}</Button>
      {invite.privacy === 'private' && <Callout tone="amber" icon={<ShieldAlert size={15} />}>This link contains the group's key. Share it only with people who should read the group. Squawk doesn't keep a copy.</Callout>}
    </div>
  </div>;
}

export function InviteDialog({ client, index, onClose }: { client: MeshClient; index: number; onClose: () => void }) {
  const [invite, setInvite] = useState<InviteLink | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { client.invite(index).then(setInvite, e => setProblem(describeError(e))); }, [client, index]);
  return <Dialog width={560} title="Invite people" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
    {!invite && !problem && <Progress label="Making the invite" indeterminate />}
    {problem && <Callout tone="coral" role="alert">{problem}</Callout>}
    {invite && <InviteBody invite={invite} />}
  </Dialog>;
}

export function JoinDialog({ client, status, onClose, onJoined, notify }: {
  client: MeshClient; status: MeshStatus; onClose: () => void; onJoined: (index: number) => void; notify: (m: string, kind?: 'info' | 'success' | 'error') => void;
}) {
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [which, setWhich] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const device = status.device;

  async function read() {
    setBusy(true); setProblem(null); setPreview(null);
    try { const p = await client.parseInvite(url.trim()); setPreview(p); setWhich(0); } catch (e) { setProblem(describeError(e)); } finally { setBusy(false); }
  }
  async function join() {
    if (!preview || !device) return;
    const slot = preview.freeSlots[0];
    setBusy(true); setProblem(null);
    try {
      const ch = await client.joinInvite(device.id, preview.token, which, slot);
      notify(`Joined “${ch.name}” (slot ${ch.index}).`, 'success');
      onJoined(ch.index); onClose();
    } catch (e) { setProblem(describeError(e)); } finally { setBusy(false); }
  }
  const group = preview?.channels[which];
  const exists = !!group && status.channels.some(c => c.role !== 'DISABLED' && c.name.toLowerCase() === group.name.toLowerCase());
  const blocked = !preview || !group || !group.name || preview.differences.length > 0 || preview.freeSlots.length === 0 || exists;

  return <Dialog width={560} title="Join a group" onClose={onClose}
    footer={<><Button onClick={onClose}>Cancel</Button>{preview
      ? <Button variant="primary" loading={busy} disabled={blocked || busy} icon={<Users size={14} />} onClick={() => void join()}>Add “{group?.name ?? ''}” to {device?.shortName ?? 'node'}</Button>
      : <Button variant="primary" loading={busy} disabled={!url.trim() || busy} icon={<Link2 size={14} />} onClick={() => void read()}>Read invite</Button>}</>}>
    <div className="stack">
      <Field label="Invite link" htmlFor="invite-url" hint="A Meshtastic channel link: meshtastic.org/e/#…">
        <Textarea id="invite-url" className="mono" rows={3} value={url} onChange={e => { setUrl(e.target.value); setPreview(null); }} placeholder="meshtastic.org/e/?add=true#…" />
      </Field>
      {problem && <Callout tone="coral" role="alert">{problem}</Callout>}
      {preview && group && <>
        {preview.channels.length > 1 && <p className="small muted">This link has {preview.channels.length} groups; choose one.</p>}
        {preview.channels.length > 1 && <div className="stack" style={{ gap: 4 }}>{preview.channels.map((c, i) => <label key={i} className="check"><input type="radio" name="which" checked={which === i} onChange={() => setWhich(i)} />{c.name || 'Primary channel'} <PrivacyBadge privacy={c.privacy} /></label>)}</div>}
        <div className="change-row"><span className="faint small">Slot {preview.freeSlots[0] ?? '–'}</span><span className="muted">Empty</span><span aria-hidden="true">→</span><span><strong>{group.name || '(no name)'}</strong> <PrivacyBadge privacy={group.privacy} /></span></div>
        {exists && <Callout tone="amber">A group called “{group.name}” is already on your node.</Callout>}
        {preview.freeSlots.length === 0 && <Callout tone="amber">All seven group slots on your node are in use.</Callout>}
        {preview.differences.length > 0
          ? <Callout tone="coral" icon={<ShieldAlert size={15} />}><strong>Your radio isn't set up like this group's.</strong> {preview.differences.join(' ')} These settings are radio-wide (they affect every group on your node), so Squawk doesn't change them. Change them in the Meshtastic app if you want to join, then try again.</Callout>
          : <p className="small muted">Your radio-wide settings already match ({radioLine(status)}). Only this group is added; nothing else changes.</p>}
      </>}
    </div>
  </Dialog>;
}
