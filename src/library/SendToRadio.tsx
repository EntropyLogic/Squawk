/**
 * "Send to radio" dialog: adds copies of library channels to one of the user's radio profiles,
 * in free memory slots, as a new revision of that profile. It is a profile edit only: nothing
 * is sent to a radio. The write preview (My radios) shows the change, and writing still needs
 * the typed approval and the allowlist like any other write.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, Radio, ShieldCheck, X } from 'lucide-react';
import type { Channel, RadioProfile } from '../domain/types';
import { parseProfile } from '../domain/profileCodec';
import { validateProfile } from '../domain/validation';
import { describeError } from '../domain/adapterErrors';
import { applySend, planSend, type SendFeatures } from '../domain/sendToRadio';
import type { DeviceBinding, ProfileSummary, RadioClient } from '../services/radio';
import { Badge, Button, Callout, Checkbox, Dialog, Freq, Progress } from '../ui/kit';

interface Target { summary: ProfileSummary; binding: DeviceBinding }
const mkId = () => `sq-${Math.random().toString(36).slice(2, 10)}`;

export function SendToRadioDialog({ channels, radio, currentProfileId, onClose, onSent, notify }: {
  channels: Channel[]; radio: RadioClient; currentProfileId: string; onClose: () => void;
  /** The radio profile was saved with the new channels; `preview`: open its write preview next. */
  onSent: (profileId: string, preview: boolean) => void; notify: (m: string, kind?: 'info' | 'success' | 'error') => void;
}) {
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ id: string; profile: RadioProfile; features: SendFeatures | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState(true);
  const [saving, setSaving] = useState(false);

  // Radio profiles only (each is bound to an original image read from a radio), not the open one.
  useEffect(() => {
    let live = true;
    (async () => {
      const list = (await radio.profiles()).filter(p => p.id.startsWith('radio-') && p.id !== currentProfileId);
      const bound = await Promise.all(list.map(async summary => ({ summary, binding: await radio.binding(summary.id) })));
      const t = bound.filter((x): x is Target => !!x.binding).sort((a, b) => b.summary.updatedAt.localeCompare(a.summary.updatedAt));
      if (live) { setTargets(t); if (t.length === 1) setChoice(t[0].summary.id); }
    })().catch(e => live && setProblem(describeError(e)));
    return () => { live = false; };
  }, [radio, currentProfileId]);

  useEffect(() => {
    if (!choice || !targets) return;
    const t = targets.find(x => x.summary.id === choice);
    if (!t) return;
    let live = true;
    setLoaded(null); setProblem(null);
    (async () => {
      const parsed = parseProfile(await radio.loadProfile(choice));
      if (!parsed.ok) throw { code: 'INTEGRITY', message: 'That radio profile could not be loaded.' };
      let features: SendFeatures | null = null;
      if (t.binding.adapterId === 'chirp') {
        const caps = await radio.capabilities(t.binding.model);
        if (caps?.features) features = { memoryBounds: caps.features.memoryBounds, validModes: caps.features.validModes, validBands: caps.features.validBands, validNameLength: caps.features.validNameLength };
      }
      if (live) setLoaded({ id: choice, profile: parsed.value, features });
    })().catch(e => live && setProblem(describeError(e)));
    return () => { live = false; };
  }, [choice, targets, radio]);

  const rows = useMemo(() => loaded ? planSend(channels, loaded.profile, loaded.features) : [], [loaded, channels]);
  const adding = rows.filter(r => r.slot !== undefined);
  const target = targets?.find(t => t.summary.id === choice);

  async function send() {
    if (!loaded || !adding.length) return;
    setSaving(true); setProblem(null);
    try {
      const next = applySend(loaded.profile, rows, mkId);
      const before = new Set(validateProfile(loaded.profile).filter(i => i.level === 'error').map(i => i.detail));
      const added = validateProfile(next).filter(i => i.level === 'error' && !before.has(i.detail));
      if (added.length) { setProblem(`The radio profile would not be valid: ${added[0].detail}`); return; }
      const out = await radio.saveProfile(next, loaded.profile.revision);
      const slots = adding.map(r => r.slot).join(', ');
      notify(`Added ${adding.length} channel${adding.length === 1 ? '' : 's'} to “${loaded.profile.name}” (revision ${out.headRevision}, memor${adding.length === 1 ? 'y' : 'ies'} ${slots}). Nothing has been written to the radio.`, 'success');
      onSent(loaded.id, preview);
    } catch (e) {
      setProblem((e as { code?: string } | null)?.code === 'REVISION_CONFLICT' ? 'That radio profile changed while this was open. Choose it again to see the latest version.' : describeError(e));
    } finally { setSaving(false); }
  }

  return <Dialog width={600} onClose={onClose} title={`Send ${channels.length} channel${channels.length === 1 ? '' : 's'} to a radio`}
    footer={<><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={saving} disabled={!adding.length || saving} icon={<ArrowRight size={14} />} onClick={() => void send()}>
        {adding.length ? `Add ${adding.length} to ${target?.summary.name ?? 'the radio'}` : 'Add to radio profile'}</Button></>}>
    {targets === null && !problem && <Progress label="Loading your radios" indeterminate />}
    {targets?.length === 0 && <Callout>No other radio profiles yet. Read a radio or import its image on My radios first; this channel can then be sent to it.</Callout>}
    {targets && targets.length > 0 && <div className="stack" style={{ gap: 6 }} role="radiogroup" aria-label="Radio">{targets.map(t => <button key={t.summary.id} type="button" role="radio" aria-checked={choice === t.summary.id} className="port" onClick={() => setChoice(t.summary.id)}>
      <Radio size={16} /><span className="grow" style={{ minWidth: 0 }}><span style={{ display: 'block', fontWeight: 550 }}>{t.summary.name}</span><span className="port-sub">{t.binding.model.replace(/^qdmr:/, 'DMR · ')} · revision {t.summary.headRevision}</span></span>
      {choice === t.summary.id && <Check size={16} color="var(--accent)" />}
    </button>)}</div>}

    {choice && !loaded && !problem && <Progress label="Checking free memories" indeterminate />}
    {loaded && <div className="send-plan">
      <div className="send-plan-head">What happens in “{loaded.profile.name}”</div>
      <ul>{rows.map(r => <li key={r.source.id} className={r.skip ? 'is-skip' : ''}>
        {r.skip ? <X size={14} className="send-icon" /> : <Check size={14} className="send-icon" />}
        <span className="grow" style={{ minWidth: 0 }}>
          <strong>{r.source.name}</strong> <span className="faint"><Freq mhz={r.source.rxMHz} size="sm" /> · {r.source.mode}</span>
          {r.skip ? <span className="send-why">Skipped: {r.skip}</span> : r.notes.map(n => <span key={n} className="send-why">{n}</span>)}
        </span>
        {r.slot !== undefined && <Badge tone="teal">memory {r.slot}</Badge>}
      </li>)}</ul>
    </div>}

    {problem && <Callout tone="coral" role="alert">{problem}</Callout>}
    {loaded && adding.length > 0 && <>
      <Callout tone="teal" icon={<ShieldCheck size={15} />}>Copies are added to the radio profile as a new revision. Nothing is sent to the radio: the write preview shows every change, and writing still needs your typed approval.</Callout>
      <Checkbox label="Open the write preview next" checked={preview} onChange={e => setPreview(e.target.checked)} />
    </>}
  </Dialog>;
}
