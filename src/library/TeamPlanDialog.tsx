/**
 * New radio team plan: one channel list, with fixed channel numbers, for every radio on a team
 * (for example an amateur emergency response team). Channel N goes into memory N on every
 * radio. The plan is built from data (radioTeam.ts) and previewed by number before it is made.
 */
import { useEffect, useMemo, useState } from 'react';
import { MapPin, Plus, UsersRound, X } from 'lucide-react';
import type { RadioProfile } from '../domain/types';
import { buildTeamPlan, DEFAULT_TACTICAL, SIMPLEX_2M, toneText, transmitText } from '../domain/radioTeam';
import type { EssentialRepeater } from '../domain/essentials';
import type { CallingBand } from '../domain/reference';
import { isAmateur } from '../domain/bands';
import { describeError } from '../domain/adapterErrors';
import type { Lookup, SourcesClient } from '../services/sources';
import { DirectoryOffer } from '../assistant/RepeaterDirectory';
import { amateurTxDefault } from '../services/prefs';
import { Button, Callout, Checkbox, Dialog, Field, IconButton, Input, Progress } from '../ui/kit';

const mkId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
const RADIUS_KM = 40;

export function TeamPlanDialog({ sources, homeArea, onHomeArea, existingNames, onCreate, onClose, notify, directoryDownloading, onDirectoryReady }: {
  sources: SourcesClient | null; homeArea: string; onHomeArea: (v: string) => void; existingNames: string[];
  onCreate: (p: RadioProfile) => Promise<void>; onClose: () => void; notify: (m: string) => void;
  directoryDownloading?: boolean; onDirectoryReady: () => void;
}) {
  const [name, setName] = useState(() => { let n = 'Team channels', i = 2; while (existingNames.includes(n)) n = `Team channels ${i++}`; return n; });
  const [tactical, setTactical] = useState<string[]>(DEFAULT_TACTICAL.map(f => f.toFixed(3)));
  const [calling, setCalling] = useState<CallingBand[]>(['2m', '70cm']);
  const [area, setArea] = useState(homeArea.trim());
  const [perBand, setPerBand] = useState(2);
  const [weather, setWeather] = useState(true);
  const [found, setFound] = useState<{ byBand: Partial<Record<CallingBand, Lookup>>; any: Lookup | null } | null>(null);
  const [searching, setSearching] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [reload, setReload] = useState(0);
  const transmit = amateurTxDefault();

  // The team's area: nearby repeaters (2 m and 70 cm) and its NOAA weather transmitters.
  useEffect(() => {
    if (!sources || !area.trim() || (perBand === 0 && !weather)) { setFound(null); return; }
    let live = true;
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const [two, seventy] = await Promise.all((['2m', '70cm'] as CallingBand[]).map(b => sources.lookup(null, area.trim(), RADIUS_KM, b, 20)));
        if (live) { setFound({ byBand: { '2m': two, '70cm': seventy }, any: two }); setProblem(null); }
      } catch (e) { if (live) setProblem(describeError(e)); } finally { if (live) setSearching(false); }
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [sources, area, perBand, weather, reload]);

  const place = found?.any?.place ?? null;
  const located = place?.status === 'located' || place?.status === 'town-name';
  const plan = useMemo(() => {
    const repeaters: Partial<Record<CallingBand, EssentialRepeater[]>> = {};
    if (located) for (const b of ['2m', '70cm'] as CallingBand[]) repeaters[b] = found?.byBand[b]?.results ?? [];
    return buildTeamPlan({
      tactical: tactical.filter(t => t.trim() !== '').map(Number).filter(Number.isFinite), calling, weather: located ? found?.any?.weather ?? [] : [],
      repeaters, repeatersPerBand: perBand, includeWeather: weather, transmit, newId: () => mkId('sq'),
    });
  }, [tactical, calling, found, located, perBand, weather, transmit]);

  const trimmed = name.trim();
  const nameTaken = existingNames.includes(trimmed);
  const badTactical = tactical.map(t => t.trim() !== '' && (!Number.isFinite(Number(t)) || !isAmateur(Number(t))));
  const canCreate = !!trimmed && !nameTaken && plan.items.length > 0 && !creating && !searching && !badTactical.some(Boolean);

  async function create() {
    if (!canCreate) return;
    setCreating(true);
    try {
      if (area.trim() && !homeArea.trim()) onHomeArea(area.trim());
      await onCreate({ schemaVersion: 3, id: mkId('list'), name: trimmed, revision: 1, targetRadioModel: null,
        channels: plan.items.map(i => i.channel), zones: plan.zones, contacts: [], radioIds: [], groupLists: [], updatedAt: new Date().toISOString() });
    } catch (e) { setProblem(describeError(e)); setCreating(false); }
  }

  const nextFree = SIMPLEX_2M.find(f => !tactical.some(t => Math.abs(Number(t) - f) < 1e-6));
  return <Dialog width={760} title="New radio team plan" onClose={onClose}
    footer={<><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" icon={<UsersRound size={14} />} loading={creating} disabled={!canCreate} onClick={() => void create()}>Create plan with {plan.items.length} channels</Button></>}>
    <div className="stack">
      <p className="small muted">One channel list for every radio on the team. Channel 1 is memory 1 on every radio, channel 2 is memory 2, and so on, so “go to channel 3” means the same on all of them. For amateur teams: every member transmits under their own licence.</p>
      <div className="team-form">
        <Field label="Plan name" htmlFor="team-plan-name" error={nameTaken ? 'You already have a list with this name.' : undefined}>
          <Input id="team-plan-name" value={name} maxLength={70} onChange={e => setName(e.target.value)} />
        </Field>
        <Field label={<><MapPin size={12} aria-hidden="true" /> Area</>} htmlFor="team-plan-area" hint="For nearby repeaters and the NOAA weather channel">
          <Input id="team-plan-area" placeholder="Town, state (e.g. Springfield, IL)" maxLength={60} value={area} onChange={e => setArea(e.target.value)} />
        </Field>
      </div>

      <div className="stack" style={{ gap: 6 }}>
        <span className="field-label">Team tactical channels (simplex)</span>
        <div className="team-tac">{tactical.map((t, i) => <span key={i} className="team-tac-item">
          <span className="small faint">TAC {i + 1}</span>
          <Input size="sm" aria-label={`Tactical channel ${i + 1} frequency in MHz`} inputMode="decimal" value={t} aria-invalid={badTactical[i] || undefined}
            onChange={e => setTactical(ts => ts.map((x, j) => j === i ? e.target.value : x))} />
          <IconButton label={`Remove tactical channel ${i + 1}`} icon={<X size={13} />} onClick={() => setTactical(ts => ts.filter((_, j) => j !== i))} />
        </span>)}
          {tactical.length < 8 && <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => setTactical(ts => [...ts, nextFree ? nextFree.toFixed(3) : ''])}>Add</Button>}
        </div>
        {badTactical.some(Boolean) && <p className="small field-error">Tactical channels must be amateur frequencies in MHz (for example 147.420).</p>}
        <p className="small faint">Starting point: the 2 m simplex segment of the ARRL band plan (147.420–147.570). Use the frequencies your ARES group or coordinator assigns if you have them.</p>
      </div>

      <div className="new-list-row" role="group" aria-label="Also include">
        <Checkbox label="2 m calling (146.520)" checked={calling.includes('2m')} onChange={e => setCalling(c => e.target.checked ? [...c.filter(x => x !== '2m'), '2m'] : c.filter(x => x !== '2m'))} />
        <Checkbox label="70 cm calling (446.000)" checked={calling.includes('70cm')} onChange={e => setCalling(c => e.target.checked ? [...c.filter(x => x !== '70cm'), '70cm'] : c.filter(x => x !== '70cm'))} />
        <Checkbox label="NOAA weather (listen only)" checked={weather} onChange={e => setWeather(e.target.checked)} />
        <label className="row small" style={{ gap: 6 }}>Nearby repeaters
          <select className="select select-sm" aria-label="Nearby repeaters per band" value={perBand} onChange={e => setPerBand(Number(e.target.value))} style={{ width: 'auto' }}>
            {[0, 1, 2, 3, 4, 6].map(n => <option key={n} value={n}>{n === 0 ? 'none' : `${n} per band`}</option>)}</select></label>
      </div>
      {found?.any?.sources === 0 && perBand > 0 && sources && <div className="stack" style={{ gap: 6 }}>
        <p className="small muted">Repeaters come from your repeater lists, and you have none yet.</p>
        <DirectoryOffer compact client={sources} notify={notify} downloading={directoryDownloading} onReady={() => { onDirectoryReady(); setReload(r => r + 1); }} />
      </div>}
      {area.trim() && place && !located && found?.any?.sources !== 0 && <p className="small" role="status">“{place.label}” isn’t in your repeater lists{place.status === 'ambiguous' ? ' as one town' : ''}. Add the state after a comma. Repeaters and weather need the town.</p>}
      {problem && <Callout tone="coral" role="alert">{problem}</Callout>}
      {plan.problems.map(p => <Callout key={p} tone="amber">{p}</Callout>)}

      <div className="team-preview" aria-busy={searching}>
        {searching && <Progress label="Finding repeaters and weather near the area" indeterminate />}
        <table className="team-table">
          <thead><tr><th>Ch</th><th>Name</th><th>MHz</th><th>Transmit</th><th>Tone</th><th>Use</th></tr></thead>
          <tbody>{plan.items.map(i => <tr key={i.channel.id}>
            <td className="mono"><strong>{i.number}</strong></td><td className="mono">{i.channel.name}</td><td className="mono">{i.channel.rxMHz.toFixed(4)}</td>
            <td>{transmitText(i.channel)}</td><td className="mono">{toneText(i.channel)}</td><td className="small">{i.purpose}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="faint small">{transmit ? 'Amateur channels transmit: simplex on the same frequency, repeaters on the input and tone from your list. ' : 'Transmit on amateur channels is off in Settings, so every channel is listen only. '}Weather is listen only. Repeater details come from your lists and can be out of date: check them before an operation.</p>
    </div>
  </Dialog>;
}
