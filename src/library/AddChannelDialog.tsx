/**
 * "Add channel" in the library: find a repeater in the user's own lists (near a town, by
 * callsign or town, or by a typed frequency) and add it as a receive-only channel, add the
 * NOAA weather channel that serves the town searched (marked Weather), or start from a blank channel. The search is local; the only network step is the optional directory
 * download, which asks first.
 */
import { useEffect, useState } from 'react';
import { Check, CloudSun, MapPin, Plus } from 'lucide-react';
import type { Channel } from '../domain/types';
import { describeError } from '../domain/adapterErrors';
import { channelFromRepeater, listenMode } from '../domain/repeaterChannel';
import { WEATHER, weatherAt, weatherChannel, weatherMatches, type WeatherChannel } from '../domain/weather';
import { BANDS, type Lookup, type LookupHit, type SourcesClient, type WeatherPick } from '../services/sources';
import { DirectoryOffer } from '../assistant/RepeaterDirectory';
import { Badge, Button, Callout, Dialog, Freq, Input, SearchInput, Select } from '../ui/kit';
import { KM_PER_MI, MILES, UNIT, distance } from '../ui/units';
import { amateurTxDefault } from '../services/prefs';

/** Search distances, in the unit shown. */
const RADII = MILES ? [10, 25, 50] : [15, 40, 80];
const LIMIT = 60;
const mkId = () => `rpt-${Math.random().toString(36).slice(2, 10)}`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export interface RepeaterSearch {
  client: SourcesClient;
  /** The user's area from Settings; the search starts near it. */
  homeArea: string;
  /** The first-start directory download is running. */
  downloading?: boolean;
  onDirectoryReady: () => void;
}

export function AddChannelDialog({ search, existing, onAdd, onBlank, onClose, notify }: {
  search: RepeaterSearch; existing: Channel[];
  /** Adds channels to the library with a notice describing them. */
  onAdd: (channels: Channel[], message: string) => void;
  onBlank: () => void; onClose: () => void; notify: (m: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [near, setNear] = useState(search.homeArea.trim());
  const [radius, setRadius] = useState(RADII[1]);
  const [band, setBand] = useState('');
  const [result, setResult] = useState<Lookup | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      search.client.lookup(query.trim() || null, near.trim() || null, MILES ? radius * KM_PER_MI : radius, band || null, LIMIT)
        .then(r => { if (live) { setResult(r); setProblem(null); } }, e => { if (live) setProblem(describeError(e)); })
        .finally(() => { if (live) setLoading(false); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [search.client, query, near, radius, band, reload]);

  const key = (h: LookupHit) => `${h.sourceId}-${h.row}`;
  const inLibrary = (h: LookupHit) => existing.some(c => Math.round(c.rxMHz * 1e6) === h.outputHz && c.mode === listenMode(h.mode));
  function add(h: LookupHit) {
    const made = channelFromRepeater(h, mkId(), amateurTxDefault());
    if (!made) return;
    const c = made.channel;
    const notes = made.notes.length ? ` Note: ${made.notes.join('; ')}.` : '';
    onAdd([c], c.txMHz !== null
      ? `Added “${c.name}” from ${h.sourceName}: receive ${c.rxMHz.toFixed(4)}, transmit ${c.txMHz.toFixed(4)} MHz${c.txSquelch?.type === 'ctcss' ? `, tone ${c.txSquelch.hz} Hz` : c.txSquelch?.type === 'dcs' ? `, DCS ${c.txSquelch.code}` : ''}. Lists can be out of date; check it before you transmit.${notes}`
      : `Added receive-only channel “${c.name}” (${c.rxMHz.toFixed(4)} MHz ${c.mode}) from ${h.sourceName}.${notes}`);
    setAdded(s => new Set(s).add(key(h)));
  }

  // NOAA weather. Searching near a town shows the channel that serves it best (from NOAA's
  // transmitter list, in the core), with backups. Typing "weather", "wx" or "162.5" without a
  // town lists the seven channels. Hidden when a band is chosen or the search is for something else.
  const wxWords = query.trim() !== '' && weatherMatches(query).length > 0;
  const located = result?.method === 'near' && result.place?.status === 'located';
  const picks: WeatherPick[] = !band && located && (query.trim() === '' || wxWords) ? result!.weather : [];
  const listed: WeatherChannel[] = !band && !picks.length && wxWords && !located ? weatherMatches(query) : [];
  const refFor = (mhz: number) => WEATHER.find(w => Math.abs(w.mhz - mhz) < 1e-6)!;
  const wxKey = (mhz: number) => `wx-${mhz.toFixed(3)}`;
  const wxHave = (mhz: number) => existing.some(c => Math.round(c.rxMHz * 1e6) === Math.round(mhz * 1e6));
  function addWeather(ws: WeatherChannel[], why?: string) {
    const fresh = ws.filter(w => !wxHave(w.mhz));
    if (!fresh.length) return;
    onAdd(fresh.map(w => weatherChannel(w, mkId())), fresh.length === 1
      ? `Added weather channel “${fresh[0].name}”${why ? `: ${why}` : ''}. Receive only.`
      : `Added ${fresh.length} NOAA weather channels (receive only). Your radio’s scan finds the local one.`);
    setAdded(s => { const n = new Set(s); fresh.forEach(w => n.add(wxKey(w.mhz))); return n; });
  }
  const wxButton = (mhz: number, onClick: () => void) => {
    const done = added.has(wxKey(mhz));
    const have = !done && wxHave(mhz);
    return <Button size="sm" variant={done ? 'ghost' : 'secondary'} disabled={done || have} icon={done ? <Check size={13} /> : <Plus size={13} />} onClick={onClick}
      title={have ? 'A channel on this frequency is already in the library' : 'Adds a receive-only weather channel'}>{done ? 'Added' : have ? 'In library' : 'Add'}</Button>;
  };

  const noLists = result?.sources === 0;
  const searched = [...new Set(result?.results.map(h => h.sourceName) ?? [])];
  return <Dialog width={680} title="Add a channel" onClose={onClose}
    footer={<><Button variant="ghost" icon={<Plus size={14} />} onClick={onBlank} title="A channel at 146.520 MHz to edit in the inspector">Blank channel</Button>
      <span className="spacer" /><Button variant="primary" onClick={onClose}>Done</Button></>}>
    <div className="lookup-controls">
      <SearchInput size="sm" aria-label="Find a repeater by callsign, town or frequency" placeholder="Callsign, town or frequency (e.g. 146.94)" maxLength={40}
        value={query} onChange={e => setQuery(e.target.value)} />
      <div className="lookup-near">
        <label className="lookup-near-field"><MapPin size={14} aria-hidden="true" /><span className="small muted">Near</span>
          <Input size="sm" aria-label="Near a town (town, state)" placeholder="Town, state" maxLength={60} value={near} onChange={e => setNear(e.target.value)} /></label>
        <Select size="sm" aria-label="Distance" value={radius} disabled={!near.trim()} onChange={e => setRadius(Number(e.target.value))} style={{ width: 'auto' }}>
          {RADII.map(r => <option key={r} value={r}>within {r} {UNIT}</option>)}</Select>
        <Select size="sm" aria-label="Band" value={band} onChange={e => setBand(e.target.value)} style={{ width: 'auto' }}>
          <option value="">Any band</option>{BANDS.map(b => <option key={b}>{b}</option>)}</Select>
      </div>
    </div>

    <div className="lookup-results" aria-busy={loading}>
      {picks.length > 0 && <section className="lookup-weather" aria-label={`Weather for ${result!.place!.label}`}>
        <div className="lookup-weather-head"><WeatherBadge /><span className="grow small"><strong>Weather for {result!.place!.label}</strong>: the NOAA station you should hear best there. Hills can change that; your radio’s weather scan confirms it.</span></div>
        <ul className="lookup-list" aria-label="NOAA weather channels">{picks.map((p, i) => {
          const w = refFor(p.mhz);
          const why = `NOAA transmitter ${p.callsign} (${p.site}), about ${distance(p.distanceKm)} from ${result!.place!.label}`;
          return <li key={p.callsign} className={i === 0 ? 'lookup-row is-weather is-best' : 'lookup-row is-weather'}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="lookup-title"><strong>{p.channel}</strong><WeatherBadge />{i === 0 && <Badge tone="green">Best here</Badge>}</div>
              <div className="small muted">{i === 0 ? '' : 'Also in range: '}{p.callsign} · {p.site} · {distance(p.distanceKm)} · {Math.round(p.powerW).toLocaleString()} W{p.reception === 'weak' ? ' · may be weak here' : ''}</div>
            </div>
            <Freq mhz={p.mhz} size="md" hzDigits={0} />
            {wxButton(p.mhz, () => addWeather([w], why))}
          </li>;
        })}</ul>
      </section>}
      {listed.length > 0 && <section className="lookup-weather" aria-label="Weather channels">
        <div className="lookup-weather-head"><WeatherBadge />
          <span className="grow small">NOAA Weather Radio, receive only. Type your town under Near to see which channel serves it.</span>
          {listed.length > 1 && <Button size="sm" variant="secondary" disabled={listed.every(w => wxHave(w.mhz))} icon={<Plus size={13} />} onClick={() => addWeather(listed)}>
            {listed.every(w => wxHave(w.mhz)) ? 'In library' : `Add all ${listed.filter(w => !wxHave(w.mhz)).length}`}</Button>}
        </div>
        <ul className="lookup-list" aria-label="NOAA weather channels">{listed.map(w => <li key={w.name} className="lookup-row is-weather">
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="lookup-title"><strong>{w.name.slice(0, 3)}</strong><WeatherBadge /></div>
            <div className="small muted">NOAA Weather Radio · NFM · receive only</div>
          </div>
          <Freq mhz={w.mhz} size="md" hzDigits={0} />
          {wxButton(w.mhz, () => addWeather([w]))}
        </li>)}</ul>
      </section>}
      {problem && <Callout tone="coral" role="alert">{problem}</Callout>}
      {noLists && <div className="stack" style={{ gap: 8 }}>
        <p className="small muted">You have no repeater lists yet. Download the free directory, or import a list in Assistant › Repeater lists.</p>
        <DirectoryOffer client={search.client} notify={notify} downloading={search.downloading} onReady={() => { search.onDirectoryReady(); setReload(r => r + 1); }} />
      </div>}
      {result && !noLists && !problem && <>
        {!((picks.length || listed.length) && wxWords && result.results.length === 0) && <p className="lookup-status small" aria-live="polite">{statusText(result, query.trim(), radius)}</p>}
        {result.results.length > 0 && <ul className="lookup-list" aria-label="Repeaters">{result.results.map(h => {
          const done = added.has(key(h));
          const have = !done && inLibrary(h);
          const mode = listenMode(h.mode);
          return <li key={key(h)} className="lookup-row" title={`From ${h.sourceName}, row ${h.row}`}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="lookup-title"><strong>{h.callsign ?? h.name}</strong>
                {h.callsign && h.name !== h.callsign && <span className="muted"> {h.name}</span>}
                {!mode && <Badge>{h.mode}</Badge>}{weatherAt(h.outputHz) && <WeatherBadge />}</div>
              <div className="small muted">{[h.location, h.distanceKm != null ? distance(h.distanceKm) : null, h.outputToneHz ? `tone ${h.outputToneHz} Hz` : null].filter(Boolean).join(' · ')}</div>
            </div>
            <Freq mhz={h.outputHz / 1e6} size="md" hzDigits={0} />
            <Button size="sm" variant={done ? 'ghost' : 'secondary'} disabled={!mode || done || have} icon={done ? <Check size={13} /> : <Plus size={13} />}
              title={!mode ? `Squawk adds ${h.mode} channels in the Digital studio` : have ? 'A channel on this frequency and mode is already in the library' : 'Adds a channel on the repeater output; amateur repeaters also transmit on their listed input'}
              onClick={() => add(h)}>{done ? 'Added' : have ? 'In library' : !mode ? h.mode.trim() : 'Add'}</Button>
          </li>;
        })}</ul>}
      </>}
      {!result && !problem && loading && <p className="small muted">Searching your repeater lists…</p>}
    </div>

    {!noLists && <p className="faint small">Amateur repeaters are added with the input frequency and access tone from the list, so they transmit too (turn this off in Settings › Channels); weather channels are receive-only. Lists can be out of date: check a repeater before you transmit, and transmit only where your licence allows.{searched.length > 0 && <> Searched: {searched.join(', ')}.</>}</p>}
  </Dialog>;
}

function WeatherBadge() {
  return <Badge tone="weather" title="NOAA Weather Radio: forecasts and alerts, receive only"><CloudSun size={12} aria-hidden="true" />Weather</Badge>;
}

function statusText(r: Lookup, query: string, radius: number): string {
  const n = r.results.length;
  const more = n >= LIMIT ? ` Showing the first ${LIMIT}.` : '';
  if (r.method === 'near' && r.place) {
    const at = r.place.label;
    switch (r.place.status) {
      case 'located': return n ? `${plural(n, 'repeater')} within ${radius} ${UNIT} of ${at}${query ? ` matching “${query}”` : ''}, closest first.${more}` : `No repeaters within ${radius} ${UNIT} of ${at}${query ? ` matching “${query}”` : ''}. Try a longer distance or another band.`;
      case 'town-name': return `${plural(n, 'repeater')} listed in ${at}. Your list has no locations for them, so distances are not shown.${more}`;
      case 'ambiguous': return `“${at}” matches towns in more than one state. Add the state after a comma.`;
      case 'not-found': return `“${at}” isn’t in your repeater lists. Check the spelling, or add the state after a comma.`;
    }
  }
  if (r.method === 'frequency') return n ? `${plural(n, 'repeater')} on ${query} MHz.${more}` : `No repeaters on ${query} MHz in your lists.`;
  if (r.method === 'text') return n ? `${plural(n, 'repeater')} matching “${query}”.${more}` : `No repeaters match “${query}”.`;
  return 'Type a callsign, town or frequency, or a town under Near. Set Your area in Settings to start near you.';
}
