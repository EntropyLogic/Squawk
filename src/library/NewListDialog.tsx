/**
 * New channel list: a name, optionally the radio it is for, and "essentials for my area"
 * (the area's NOAA weather channel, calling frequencies, the nearest repeaters from the
 * user's own lists). Everything is previewed before the list is made. Amateur channels transmit
 * too by default (ADR-008); weather is receive-only. No radio is needed; the list goes onto a radio later with Send to radio.
 */
import { useEffect, useMemo, useState } from 'react';
import { CloudSun, ListPlus, MapPin, Radio as RadioIcon } from 'lucide-react';
import type { RadioProfile } from '../domain/types';
import { buildEssentials, ESSENTIAL_BANDS, type EssentialRepeater } from '../domain/essentials';
import type { CallingBand } from '../domain/reference';
import { inBands, type SendFeatures } from '../domain/fit';
import { describeError } from '../domain/adapterErrors';
import type { ModelInfo, RadioClient } from '../services/radio';
import type { Lookup, SourcesClient } from '../services/sources';
import { ModelPicker, modelName } from '../radio/ModelPicker';
import { DirectoryOffer } from '../assistant/RepeaterDirectory';
import { Badge, Button, Callout, Checkbox, Dialog, Field, Input, Progress } from '../ui/kit';
import { distance } from '../ui/units';
import { amateurTxDefault } from '../services/prefs';

const mkId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
/** A band's calling frequency, to test whether a radio covers the band at all. */
const BAND_MHZ: Record<CallingBand, number> = { '2m': 146.52, '70cm': 446, '1.25m': 223.5, '6m': 52.525 };
const RADIUS_KM = 40;

/** The CHIRP model list (models) and limits (features) for a chosen model, loaded on demand. */
export function useModelFeatures(radio: RadioClient | null, model: string) {
  const [features, setFeatures] = useState<SendFeatures | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let live = true;
    setFeatures(null);
    if (!radio || !model) return;
    setLoading(true);
    radio.fitFeatures(model).then(f => { if (live) setFeatures(f); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [radio, model]);
  return { features, loading };
}

export function NewListDialog({ radio, sources, models, homeArea, onHomeArea, existingNames, onCreate, onClose, notify, directoryDownloading, onDirectoryReady }: {
  radio: RadioClient | null; sources: SourcesClient | null; models: ModelInfo[] | null;
  homeArea: string; onHomeArea: (v: string) => void; existingNames: string[];
  onCreate: (p: RadioProfile) => Promise<void>; onClose: () => void; notify: (m: string) => void;
  directoryDownloading?: boolean; onDirectoryReady: () => void;
}) {
  const [name, setName] = useState(() => { let n = 'My channels', i = 2; while (existingNames.includes(n)) n = `My channels ${i++}`; return n; });
  const [model, setModel] = useState('');
  const { features, loading: featuresLoading } = useModelFeatures(radio, model);
  const [essentials, setEssentials] = useState(!!sources);
  const [area, setArea] = useState(homeArea.trim());
  const [remember, setRemember] = useState(!homeArea.trim());
  const [bands, setBands] = useState<CallingBand[]>(['2m', '70cm']);
  const [include, setInclude] = useState({ weather: true, calling: true, repeaters: true });
  const [perBand, setPerBand] = useState(6);
  const [found, setFound] = useState<{ byBand: Partial<Record<CallingBand, Lookup>>; any: Lookup | null } | null>(null);
  const [searching, setSearching] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [reload, setReload] = useState(0);

  // A chosen radio: keep only the bands it can receive.
  const supported = (b: CallingBand) => !features || inBands(BAND_MHZ[b], features.validBands);
  useEffect(() => { if (features) setBands(bs => { const keep = bs.filter(supported); return keep.length ? keep : ESSENTIAL_BANDS.filter(supported).slice(0, 2); }); }, [features]); // eslint-disable-line react-hooks/exhaustive-deps

  // Look up the area: repeaters per band, and the area's weather channels (same place for every band).
  useEffect(() => {
    if (!essentials || !sources || !area.trim()) { setFound(null); return; }
    let live = true;
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const asked = bands.length ? bands : [null];
        const results = await Promise.all(asked.map(b => sources.lookup(null, area.trim(), RADIUS_KM, b, 40)));
        if (!live) return;
        const byBand: Partial<Record<CallingBand, Lookup>> = {};
        asked.forEach((b, i) => { if (b) byBand[b] = results[i]; });
        setFound({ byBand, any: results[0] ?? null }); setProblem(null);
      } catch (e) { if (live) setProblem(describeError(e)); } finally { if (live) setSearching(false); }
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [essentials, sources, area, bands, reload]);

  const place = found?.any?.place ?? null;
  const located = place?.status === 'located' || place?.status === 'town-name';
  const noLists = found?.any?.sources === 0;
  const plan = useMemo(() => {
    if (!essentials) return null;
    const repeaters: Partial<Record<CallingBand, EssentialRepeater[]>> = {};
    if (located) for (const b of bands) repeaters[b] = found?.byBand[b]?.results ?? [];
    return buildEssentials({ bands, include, perBand, features, transmit: amateurTxDefault(), newId: () => mkId('sq'), weather: located ? found?.any?.weather ?? [] : [], repeaters });
  }, [essentials, found, located, bands, include, perBand, features]);

  const trimmed = name.trim();
  const nameTaken = existingNames.includes(trimmed);
  const canCreate = !!trimmed && trimmed.length <= 70 && !nameTaken && !creating && !(essentials && searching);
  async function create() {
    if (!canCreate) return;
    setCreating(true);
    try {
      if (essentials && remember && area.trim()) onHomeArea(area.trim());
      const p: RadioProfile = {
        schemaVersion: 3, id: mkId('list'), name: trimmed, revision: 1, targetRadioModel: model || null,
        channels: plan?.items.map(i => i.channel) ?? [], zones: plan?.zones ?? [], contacts: [], radioIds: [], groupLists: [], updatedAt: new Date().toISOString(),
      };
      await onCreate(p);
    } catch (e) { setProblem(describeError(e)); setCreating(false); }
  }

  const chosen = models?.find(m => m.id === model);
  const count = plan?.items.length ?? 0;
  const toggleBand = (b: CallingBand) => setBands(bs => bs.includes(b) ? bs.filter(x => x !== b) : ESSENTIAL_BANDS.filter(x => x === b || bs.includes(x)));
  return <Dialog width={680} title="New channel list" onClose={onClose}
    footer={<><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" icon={<ListPlus size={14} />} loading={creating} disabled={!canCreate} onClick={() => void create()}>
        {essentials && count ? `Create list with ${count} channel${count === 1 ? '' : 's'}` : 'Create empty list'}</Button></>}>
    <div className="new-list">
      <Field label="Name" htmlFor="new-list-name" error={nameTaken ? 'You already have a list with this name.' : undefined}>
        <Input id="new-list-name" value={name} maxLength={70} onChange={e => setName(e.target.value)} />
      </Field>
      {models && models.length > 0
        ? <div className="new-list-model">
            <ModelPicker id="new-list-model" models={models} value={model} onChange={setModel} label="Radio it's for (optional)" example="Baofeng BF-F8HP" />
            {model && <Button size="sm" variant="ghost" onClick={() => setModel('')}>No particular radio</Button>}
            <p className="small muted">{!model ? 'Choose one and Squawk checks every channel fits it: memories, bands, modes and name length. You can change it later.'
              : featuresLoading ? 'Checking the radio’s limits…'
              : features ? `${chosen ? modelName(chosen) : model}: ${features.memoryBounds[1] - features.memoryBounds[0] + 1} memories, names up to ${features.validNameLength || 'any number of'} characters.`
              : 'This radio’s driver does not report its limits, so channels are not checked against it.'}</p>
          </div>
        : <p className="small muted"><RadioIcon size={12} /> {models === null ? 'Loading radio models…' : 'Radio models need the CHIRP driver (Settings › Integrations). The list works without one.'}</p>}

      <div className="new-list-essentials">
        <Checkbox label={<strong>Start with essentials for my area</strong>} checked={essentials} disabled={!sources} onChange={e => setEssentials(e.target.checked)} />
        {!sources && <p className="small muted">Essentials need the desktop app.</p>}
        {essentials && <>
          <div className="new-list-row">
            <label className="lookup-near-field"><MapPin size={14} aria-hidden="true" /><span className="small muted">Area</span>
              <Input size="sm" aria-label="Your area (town, state)" placeholder="Town, state (e.g. Springfield, IL)" maxLength={60} value={area} onChange={e => setArea(e.target.value)} /></label>
            {!homeArea.trim() && <Checkbox label="Remember as my area" checked={remember} onChange={e => setRemember(e.target.checked)} />}
          </div>
          <div className="new-list-row" role="group" aria-label="Bands">
            <span className="small muted">Bands</span>
            {ESSENTIAL_BANDS.map(b => <Checkbox key={b} label={b} checked={bands.includes(b)} disabled={!supported(b)} title={supported(b) ? undefined : 'This radio cannot receive this band'} onChange={() => toggleBand(b)} />)}
          </div>
          <div className="new-list-row" role="group" aria-label="What to include">
            <Checkbox label="Weather" checked={include.weather} onChange={e => setInclude(i => ({ ...i, weather: e.target.checked }))} />
            <Checkbox label="Calling frequencies" checked={include.calling} onChange={e => setInclude(i => ({ ...i, calling: e.target.checked }))} />
            <Checkbox label="Nearby repeaters" checked={include.repeaters} onChange={e => setInclude(i => ({ ...i, repeaters: e.target.checked }))} />
            {include.repeaters && <select className="select select-sm" aria-label="Repeaters per band" value={perBand} onChange={e => setPerBand(Number(e.target.value))} style={{ width: 'auto' }}>
              {[3, 6, 10, 15].map(n => <option key={n} value={n}>up to {n} per band</option>)}</select>}
          </div>

          {problem && <Callout tone="coral" role="alert">{problem}</Callout>}
          {noLists && include.repeaters && <div className="stack" style={{ gap: 6 }}>
            <p className="small muted">Repeaters come from your repeater lists, and you have none yet.</p>
            <DirectoryOffer compact client={sources!} notify={notify} downloading={directoryDownloading} onReady={() => { onDirectoryReady(); setReload(r => r + 1); }} />
          </div>}
          {area.trim() && place && !located && !noLists && <p className="small" role="status">{place.status === 'ambiguous' ? `“${place.label}” matches towns in more than one state. Add the state after a comma.` : `“${place.label}” isn’t in your repeater lists. Check the spelling, or add the state after a comma.`} Weather and nearby repeaters need the town.</p>}
          {!area.trim() && <p className="small muted">Type your town to add its weather channel and nearby repeaters. Calling frequencies are added either way.</p>}

          <div className="new-list-preview" aria-busy={searching}>
            {searching && !plan?.items.length ? <Progress label="Finding what’s near you" indeterminate /> : plan && (plan.items.length === 0
              ? <p className="small muted">Nothing to add yet.</p>
              : plan.zones.map(z => <section key={z.id}>
                  <h4>{z.name} <span className="faint">{z.channelIds.length}</span></h4>
                  <ul>{z.channelIds.map(id => { const it = plan.items.find(i => i.channel.id === id)!; return <li key={id}>
                    <span className="mono">{it.channel.name}</span>
                    {it.kind === 'weather' && <Badge tone="weather"><CloudSun size={11} aria-hidden="true" />Weather</Badge>}
                    {it.best && <Badge tone="green">Best here</Badge>}
                    <span className="faint small">{[it.channel.rxMHz.toFixed(3) + ' MHz', it.channel.txMHz === null ? 'receive only' : it.channel.txMHz === it.channel.rxMHz ? 'simplex' : `transmit ${it.channel.txMHz.toFixed(3)}`, it.where, it.distanceKm != null ? distance(it.distanceKm) : null].filter(Boolean).join(' · ')}</span>
                  </li>; })}</ul>
                </section>))}
            {plan && plan.leftOut.length > 0 && <p className="small muted">Left out because the radio can’t hold them: {plan.leftOut.map(l => `${l.name} (${l.reason})`).join('; ')}.</p>}
          </div>
          <p className="faint small">Amateur channels transmit too: calling frequencies on the same frequency, repeaters on the input from your list (Settings › Channels turns this off). Transmit only where your licence allows. Weather is receive-only and comes from NOAA’s transmitter list and repeaters from your own lists, which can be out of date.</p>
        </>}
      </div>
    </div>
  </Dialog>;
}

/** Choose or change the radio a list is for. */
export function ListModelDialog({ models, value, onSave, onClose }: { models: ModelInfo[]; value: string; onSave: (model: string) => void; onClose: () => void }) {
  const [model, setModel] = useState(value);
  return <Dialog width={520} title="Radio this list is for" onClose={onClose}
    footer={<><Button variant="ghost" onClick={() => { onSave(''); onClose(); }}>No particular radio</Button><span className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!model || model === value} onClick={() => { onSave(model); onClose(); }}>Use this radio</Button></>}>
    <ModelPicker id="list-model" models={models} value={model} onChange={setModel} label="Radio model" example="Baofeng BF-F8HP" />
    <p className="small muted">Squawk checks every channel fits this radio: memories, bands, modes and name length. The list itself is not changed.</p>
  </Dialog>;
}
