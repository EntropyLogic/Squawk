/**
 * Elements marked `data-private` show frequencies (which can reveal where a receiver is);
 * evidence renders blur them.
 *
 * Signal lab (Phase 4): a receive-only SDR workspace. The receiver runs in a worker
 * process; this page only sends typed requests and draws the events the core forwards.
 * LIVE appears only when the core says so (hardware, samples at the requested rate).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ChevronLeft, ChevronRight, Mic, Play, Plus, RefreshCw, Save, Square, Trash2, Volume2, VolumeX } from 'lucide-react';
import type { Channel } from '../domain/types';
import {
  applyEvent, badge, CHANNEL_HALF_WIDTH, COLORMAP, decodeBase64, decodePcm, DEMOD_LABEL, IDLE, mhz, offsetFromClick, parseMhz,
  PILOT_THRESHOLD_DB, planTune, RATES, ratePct, receiveChannel, SNAP_HZ,
  type DemodMode, type Discovery, type Preset, type SdrEvent, type SdrStatus,
} from '../domain/sdr';
import { AudioPlayer, type SdrClient } from '../services/sdr';
import { describeError } from '../domain/adapterErrors';
import { Badge, Button, Callout, Checkbox, EmptyState, Freq, IconButton, Input, InspectorSection, Resizer, Select, usePaneWidth } from '../ui/kit';

const W = 1024, SPEC_H = 150, FALL_H = 220;
const running = (s: SdrStatus) => s.state === 'starting' || s.state === 'streaming';
const mkId = () => `sq-${Math.random().toString(36).slice(2, 10)}`;

interface Props {
  client: SdrClient; onAddChannel: (c: Channel) => void; notify: (m: string) => void;
  /** Reports the receiver badge (LIVE, SIMULATED, STOPPED…) to the status bar. */
  onBadge?: (b: { label: string; tone: string } | null) => void;
  /** Reports the receiver state (for the assistant's context). */
  onContext?: (c: { running: boolean; simulated: boolean; listenHz: number | null; mode: string | null }) => void;
  /** A frequency the user chose from an assistant suggestion: filled in here, never started for them. */
  tuneRequest?: { hz: number; mode: DemodMode; nonce: number } | null;
  onTuneHandled?: () => void;
}
const BADGE_TONE = { green: 'green', amber: 'amber', red: 'coral', muted: 'neutral' } as const;
// Scope colours follow the brand: navy field, teal trace, amber listening marker.
const SCOPE = { bg: '#061620', grid: '#16303D', trace: '#2BE0D2', fill: '#00B3B822', mark: '#FBBF24', band: '#FBBF2422' };

export function SignalLab({ client, onAddChannel, notify, onBadge, onContext, tuneRequest, onTuneHandled }: Props) {
  const [status, setStatus] = useState<SdrStatus>(IDLE);
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [searching, setSearching] = useState(false);
  const [source, setSource] = useState<string>('sim');
  const [rateHz, setRateHz] = useState<number>(2_400_000);
  const [gain, setGain] = useState<number | null>(null);
  const [ppm, setPpm] = useState(0);
  const [listenText, setListenText] = useState('98.3000');
  const [mode, setMode] = useState<DemodMode>('wfm');
  const [deemph, setDeemph] = useState<50 | 75>(75);
  const [volume, setVolume] = useState(0.6);
  const [muted, setMuted] = useState(false);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [presetName, setPresetName] = useState('');
  const [busy, setBusy] = useState(false);
  const [railW, setRailW] = usePaneWidth('squawk.labrail.w', 300, 260, 480);
  const spec = useRef<HTMLCanvasElement>(null);
  const fall = useRef<HTMLCanvasElement>(null);
  const player = useRef(new AudioPlayer());
  const statusRef = useRef(status);
  const mutedRef = useRef(muted);
  statusRef.current = status;
  mutedRef.current = muted;

  const fail = useCallback((e: unknown) => notify(describeError(e)), [notify]);

  const draw = useCallback((e: Extract<SdrEvent, { event: 'spectrum' }>) => {
    const bins = decodeBase64(e.bins);
    const s = statusRef.current;
    const sc = spec.current?.getContext('2d');
    if (sc) {
      sc.fillStyle = SCOPE.bg; sc.fillRect(0, 0, W, SPEC_H);
      sc.strokeStyle = SCOPE.grid; sc.lineWidth = 1;
      for (let i = 1; i < 10; i++) { sc.beginPath(); sc.moveTo(i * W / 10, 0); sc.lineTo(i * W / 10, SPEC_H); sc.stroke(); }
      for (let i = 1; i < 7; i++) { sc.beginPath(); sc.moveTo(0, i * SPEC_H / 7); sc.lineTo(W, i * SPEC_H / 7); sc.stroke(); }
      if (s.mode !== 'off') {
        const x = (0.5 + s.offsetHz / e.rateHz) * W, half = CHANNEL_HALF_WIDTH[s.mode] / e.rateHz * W;
        sc.fillStyle = SCOPE.band; sc.fillRect(x - half, 0, 2 * half, SPEC_H);
        sc.strokeStyle = SCOPE.mark; sc.setLineDash([4, 4]); sc.beginPath(); sc.moveTo(x, 0); sc.lineTo(x, SPEC_H); sc.stroke(); sc.setLineDash([]);
      }
      sc.beginPath();
      for (let i = 0; i < bins.length; i++) { const y = SPEC_H - (bins[i] / 255) * (SPEC_H - 6); if (i === 0) sc.moveTo(0, y); else sc.lineTo(i * W / bins.length, y); }
      sc.strokeStyle = SCOPE.trace; sc.lineWidth = 1.5; sc.stroke();
      sc.lineTo(W, SPEC_H); sc.lineTo(0, SPEC_H); sc.closePath(); sc.fillStyle = SCOPE.fill; sc.fill();
    }
    const fc = fall.current?.getContext('2d');
    if (fc && fall.current) {
      fc.drawImage(fall.current, 0, 0, W, FALL_H - 1, 0, 1, W, FALL_H - 1);
      const row = fc.createImageData(W, 1);
      for (let x = 0; x < W; x++) {
        const v = bins[Math.min(bins.length - 1, Math.floor(x * bins.length / W))];
        row.data[x * 4] = COLORMAP[v * 3]; row.data[x * 4 + 1] = COLORMAP[v * 3 + 1]; row.data[x * 4 + 2] = COLORMAP[v * 3 + 2]; row.data[x * 4 + 3] = 255;
      }
      fc.putImageData(row, 0, 0);
    }
  }, []);

  const clearCanvases = useCallback(() => {
    for (const [c, h] of [[spec.current, SPEC_H], [fall.current, FALL_H]] as const) { const x = c?.getContext('2d'); if (x) { x.fillStyle = SCOPE.bg; x.fillRect(0, 0, W, h); } }
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let alive = true;
    clearCanvases();
    client.status().then(s => alive && setStatus(s)).catch(() => undefined);
    client.presets().then(p => alive && setPresets(p)).catch(() => undefined);
    // Look for receivers straight away (enumeration only; nothing is opened), so a connected
    // SDR is the default and the simulator is something you choose on purpose.
    setSearching(true);
    client.discover().then(d => {
      if (!alive) return;
      setDiscovery(d);
      if (d.devices.length > 0) setSource(cur => cur === 'sim' ? `device:${d.devices[0].index}` : cur);
    }).catch(() => undefined).finally(() => alive && setSearching(false));
    client.listen(e => {
      if (e.event === 'spectrum') { if (e.session >= statusRef.current.session) draw(e); return; }
      if (e.event === 'audio') { if (!mutedRef.current && e.session >= statusRef.current.session) player.current.play(decodePcm(e.pcm), e.rate); return; }
      if (e.event === 'error') notify(`Receiver: ${e.message}`);
      if (e.event === 'recording' && e.state === 'saved') notify(`Recording saved: ${e.path} (${e.seconds.toFixed(1)} s)${e.reason ? ` — ${e.reason}` : ''}`);
      setStatus(s => applyEvent(s, e));
    }).then(u => { if (alive) unlisten = u; else u(); });
    const p = player.current;
    return () => { alive = false; unlisten?.(); void p.close(); };
  }, [client, draw, clearCanvases, notify]);

  useEffect(() => { player.current.setVolume(muted ? 0 : volume); }, [volume, muted]);

  const listenHz = status.centerHz !== null && running(status) && status.mode !== 'off' ? status.centerHz + status.offsetHz : parseMhz(listenText);
  const active = running(status);
  const b = badge(status);
  useEffect(() => { onBadge?.({ label: b.label, tone: b.tone }); }, [b.label, b.tone, onBadge]);
  useEffect(() => () => onBadge?.(null), [onBadge]);
  // The user pressed an assistant suggestion: fill in the frequency and mode. A receiver that is
  // already running follows (the user's own session); a stopped one stays stopped.
  useEffect(() => {
    if (!tuneRequest) return;
    onTuneHandled?.();
    setMode(tuneRequest.mode);
    if (running(statusRef.current) && statusRef.current.centerHz !== null) void retune(tuneRequest.hz, tuneRequest.mode);
    else setListenText(mhz(tuneRequest.hz));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tuneRequest?.nonce]);
  useEffect(() => { onContext?.({ running: active, simulated: status.kind === 'simulated', listenHz: listenHz === null ? null : Math.round(listenHz), mode }); },
    [active, status.kind, listenHz, mode, onContext]);
  const rate = status.rateHz ?? rateHz;
  const center = status.centerHz ?? (parseMhz(listenText) ?? 0);

  async function find() {
    setSearching(true);
    try {
      const d = await client.discover();
      setDiscovery(d);
      if (d.devices.length > 0 && source === 'sim') setSource(`device:${d.devices[0].index}`);
    } catch (e) { fail(e); } finally { setSearching(false); }
  }

  async function start() {
    const hz = parseMhz(listenText);
    if (hz === null) { notify('Enter a listening frequency between 0.1 and 2200 MHz.'); return; }
    setBusy(true);
    try {
      await player.current.resume();
      player.current.setVolume(muted ? 0 : volume);
      clearCanvases();
      const plan = planTune(hz, mode, null, rateHz);
      const device = source.startsWith('device:') ? Number(source.slice(7)) : null;
      const s = await client.start({ source: device === null ? 'sim' : 'device', index: device, rateHz, centerHz: plan.centerHz, gainDb: gain, ppm });
      setStatus(s);
      if (mode !== 'off') await client.demod(mode, plan.offsetHz, deemph);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function stop() {
    setBusy(true);
    try { setStatus(await client.stop()); } catch (e) { fail(e); } finally { setBusy(false); }
  }

  /** Moves the listening frequency (and the centre only if the channel would not fit). */
  async function retune(hz: number, m: DemodMode = mode) {
    setListenText(mhz(hz));
    if (!active || status.centerHz === null) return;
    const plan = planTune(hz, m, { centerHz: status.centerHz, rateHz: rate }, rate);
    try {
      if (plan.centerHz !== status.centerHz) await client.tune(plan.centerHz);
      await client.demod(m, m === 'off' ? 0 : plan.offsetHz, deemph);
    } catch (e) { fail(e); }
  }

  async function clickTune(ev: React.MouseEvent<HTMLCanvasElement>) {
    if (!active || status.centerHz === null || mode === 'off') return;
    const r = ev.currentTarget.getBoundingClientRect();
    const off = offsetFromClick((ev.clientX - r.left) / r.width, status.centerHz, rate, mode);
    setListenText(mhz(status.centerHz + off));
    try { await client.demod(mode, off, deemph); } catch (e) { fail(e); }
  }

  async function changeMode(m: DemodMode) {
    setMode(m);
    const hz = listenHz ?? parseMhz(listenText);
    if (active && hz !== null) await retune(hz, m);
  }

  async function changeGain(g: number | null) {
    setGain(g);
    if (active) { try { await client.gain(g); } catch (e) { fail(e); } }
  }

  async function toggleRecord() {
    try {
      const on = status.recording?.state !== 'recording';
      const name = await client.record(on);
      if (on && name) notify(`Recording to ${name} in Squawk's recordings folder.`);
    } catch (e) { fail(e); }
  }

  async function savePreset() {
    const hz = listenHz;
    if (hz === null || mode === 'off') { notify('Choose a demodulator and a listening frequency first.'); return; }
    try {
      const p = await client.savePreset({ name: presetName.trim() || `${mhz(hz, 3)} ${mode.toUpperCase()}`, listenHz: Math.round(hz), mode, rateHz: rate, gainDb: gain });
      setPresets(ps => [...ps, p].sort((a, b) => a.listenHz - b.listenHz));
      setPresetName('');
    } catch (e) { fail(e); }
  }

  async function loadPreset(p: Preset) {
    setMode(p.mode);
    if (!active) { setRateHz(p.rateHz); setGain(p.gainDb); setListenText(mhz(p.listenHz)); return; }
    if (p.gainDb !== gain) await changeGain(p.gainDb);
    await retune(p.listenHz, p.mode);
  }

  function saveChannel() {
    const c = listenHz === null ? null : receiveChannel(listenHz, mode, mkId());
    if (!c) { notify('Choose a demodulator and a listening frequency first.'); return; }
    onAddChannel(c);
  }

  const typedHz = parseMhz(listenText);
  /** The typed frequency is not the one being demodulated yet. */
  const pendingTune = active && status.mode !== 'off' && typedHz !== null && listenHz !== null && Math.abs(typedHz - listenHz) >= 500;
  const stats = status.stats;
  const pct = ratePct(stats);
  const ticks = Array.from({ length: 5 }, (_, i) => center + (i / 4 - 0.5) * rate);
  const step = SNAP_HZ[mode === 'off' ? 'nfm' : mode];
  const gainRange = status.gainRange ?? [0, 49.6];
  const selectedDevice = discovery?.devices.find(d => `device:${d.index}` === source);

  const stepLabel = step >= 1000 ? `${step / 1000} kHz` : `${step} Hz`;
  const tuneTyped = () => { const hz = parseMhz(listenText); if (hz !== null) void retune(hz); };

  return <div className="lab">
    <section className="lab-main" aria-label="Receiver display">
      <div className="lab-readout">
        <div data-private><Freq hz={listenHz} size="xl" /></div>
        <div className="stack" style={{ gap: 4, minWidth: 0 }}>
          <span title={b.detail} data-testid="sdr-badge"><Badge tone={BADGE_TONE[b.tone]} dot>{b.label}</Badge></span>
          <span className="small muted">{b.detail}</span>
        </div>
        <span className="grow" />
        {active
          ? <Button onClick={stop} disabled={busy} icon={<Square size={14} />}>Stop</Button>
          : <Button variant="primary" size="lg" onClick={start} disabled={busy || searching} icon={<Play size={15} />}>{source === 'sim' ? 'Start simulator' : 'Start receiver'}</Button>}
      </div>
      <div className="lab-tuner">
        <IconButton label={`Step down ${stepLabel}`} icon={<ChevronLeft size={15} />} onClick={() => listenHz !== null && retune(listenHz - step)} />
        <Input size="sm" className="mono" style={{ width: 120, textAlign: 'right' }} value={listenText} onChange={e => setListenText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') tuneTyped(); }} inputMode="decimal" aria-label="Listening frequency (MHz)" data-private />
        <span className="small muted">MHz</span>
        <IconButton label={`Step up ${stepLabel}`} icon={<ChevronRight size={15} />} onClick={() => listenHz !== null && retune(listenHz + step)} />
        {active && <Button size="sm" variant={pendingTune ? 'primary' : 'secondary'} onClick={tuneTyped} title={pendingTune ? 'Listen on the frequency you typed' : undefined}>Tune</Button>}
        {pendingTune && <span data-private><Badge tone="amber">Press Enter or Tune to listen on {listenText.trim()} MHz</Badge></span>}
        <span className="grow" />
        <span className="small muted">{DEMOD_LABEL[mode]}</span>
        <span className="sep" style={{ width: 1, height: 18, background: 'var(--border)' }} />
        <IconButton label={muted ? 'Unmute' : 'Mute'} pressed={muted} icon={muted ? <VolumeX size={15} /> : <Volume2 size={15} />} onClick={() => setMuted(m => !m)} />
        <input type="range" min={0} max={1} step={0.05} value={volume} onChange={e => setVolume(Number(e.target.value))} aria-label="Volume" style={{ width: 96 }} />
      </div>

      <div className="scope">
        {status.kind === 'simulated' && active && <div className="scope-overlay">SIMULATED SIGNALS · NOT RECEIVED</div>}
        {!active && status.session > 0 && <div className="scope-overlay frozen">{b.label} · DISPLAY FROZEN AT THE LAST FRAME</div>}
        {!active && status.session === 0 && <div className="scope-empty"><EmptyState icon={<Activity size={20} />} title="The receiver is off">
          {selectedDevice ? <><strong>{selectedDevice.label}</strong> is selected.</> : searching ? 'Looking for receivers…' : 'No receiver found: the simulator draws synthetic test signals, clearly labelled.'} Choose a listening frequency, then press {source === 'sim' ? 'Start simulator' : 'Start receiver'}. The spectrum stays empty until real samples arrive, and Squawk only ever receives.</EmptyState></div>}
        <canvas ref={spec} width={W} height={SPEC_H} onClick={clickTune} role="img" aria-label="Spectrum (click to listen)" className="spec" style={{ cursor: active && mode !== 'off' ? 'crosshair' : 'default' }} />
        <div className="scope-axis" data-private style={status.session === 0 && !active ? { visibility: 'hidden' } : undefined}>{ticks.map((t, i) => <span key={i}>{mhz(t, 3)}{i === 2 ? ' MHz' : ''}</span>)}</div>
        <canvas ref={fall} width={W} height={FALL_H} onClick={clickTune} role="img" aria-label="Waterfall (click to listen)" className="fall" style={{ cursor: active && mode !== 'off' ? 'crosshair' : 'default' }} />
      </div>

      <div className={`meters${!active && stats ? ' stale' : ''}`} title={!active && stats ? 'Figures from the last session' : undefined}>
        <div className="meter"><small>Samples</small><strong>{stats ? `${(stats.samplesPerSec / 1e6).toFixed(3)} MS/s` : '—'}</strong><span>{!active ? (stats ? 'last session' : 'not running') : pct !== null ? `${pct}% of ${(stats!.expectedPerSec / 1e6).toFixed(2)} MS/s` : 'starting'}</span></div>
        <div className="meter"><small>Overflows · dropped</small><strong>{stats ? `${stats.overflows} · ${stats.droppedBuffers}` : '—'}</strong><span>receiver · display buffers</span></div>
        <div className="meter"><small>Worker CPU</small><strong>{stats ? `${stats.cpuPct.toFixed(1)} %` : '—'}</strong><span>{stats ? `frame ${stats.frameMs.toFixed(2)} ms` : 'one core = 100 %'}</span></div>
        <div className="meter"><small>Stereo pilot (19 kHz)</small><strong>{stats?.pilotDb != null ? `${stats.pilotDb.toFixed(1)} dB` : '—'}</strong><span>{stats?.pilotDb != null ? (stats.pilotDb >= PILOT_THRESHOLD_DB ? 'detected: FM demodulation verified' : 'not detected') : 'broadcast FM only'}</span></div>
        <div className="meter"><small>Audio level</small><strong>{stats && status.mode !== 'off' ? `${stats.levelDbfs.toFixed(1)} dBFS` : '—'}</strong><span>{!active ? 'stopped' : muted ? 'muted' : 'playing'}</span></div>
      </div>
    </section>

    <Resizer pane="after" value={railW} onChange={setRailW} min={260} max={480} initial={300} label="Resize the receiver panel" />
    <aside className="lab-rail" aria-label="Receiver settings" style={{ width: railW }}>
      <InspectorSection title="Receiver">
        <div className="field"><label className="field-label" htmlFor="sdr-source">Source</label>
          <Select id="sdr-source" size="sm" value={source} onChange={e => setSource(e.target.value)} disabled={active} aria-label="Receiver">
            {discovery?.devices.map(d => <option key={d.index} value={`device:${d.index}`}>{d.label}{d.tuner ? ` · ${d.tuner}` : ''}</option>)}
            <option value="sim">Simulated receiver (test signals, not real)</option>
          </Select></div>
        <Button size="sm" onClick={find} disabled={searching || active} icon={<RefreshCw size={13} />}>{searching ? 'Searching…' : 'Find receivers'}</Button>
        {discovery && !discovery.soapy && <Callout tone="amber">SoapySDR is not installed, so only the simulated receiver is available. On macOS: <code>brew install soapysdr soapyrtlsdr</code>.</Callout>}
        {discovery?.soapy && discovery.devices.length === 0 && <p className="small muted">No receivers found. Check the USB connection{discovery.error ? ` (${discovery.error})` : ''}.</p>}
        <div className="field"><label className="field-label" htmlFor="sdr-rate">Sample rate</label>
          <Select id="sdr-rate" size="sm" value={rateHz} onChange={e => setRateHz(Number(e.target.value))} disabled={active} aria-label="Sample rate">
            {RATES.map(r => <option key={r} value={r}>{(r / 1e6).toFixed(2)} MS/s</option>)}
          </Select></div>
        <div className="field"><span className="field-label">Gain</span>
          <div className="row" style={{ gap: 8 }}>
            <Checkbox label="Auto" checked={gain === null} onChange={e => changeGain(e.target.checked ? null : Math.round((gainRange[0] + gainRange[1]) / 2))} aria-label="Automatic gain" />
            <input type="range" className="grow" min={gainRange[0]} max={gainRange[1]} step={0.5} value={gain ?? gainRange[1] / 2} disabled={gain === null} onChange={e => setGain(Number(e.target.value))} onMouseUp={() => changeGain(gain)} onKeyUp={() => changeGain(gain)} aria-label="Gain (dB)" />
            <span className="mono small" style={{ width: 54, textAlign: 'right' }}>{gain === null ? 'auto' : `${gain.toFixed(1)} dB`}</span>
          </div></div>
        <div className="field"><label className="field-label" htmlFor="sdr-ppm">Frequency correction</label>
          <div className="input-group"><Input id="sdr-ppm" size="sm" type="number" min={-200} max={200} step={1} value={ppm} onChange={e => setPpm(Number(e.target.value))} disabled={active} aria-label="Frequency correction (ppm)" /><span className="input-suffix">ppm</span></div></div>
      </InspectorSection>

      <InspectorSection title="Demodulator">
        <div className="field"><label className="field-label" htmlFor="sdr-mode">Mode</label>
          <Select id="sdr-mode" size="sm" value={mode} onChange={e => changeMode(e.target.value as DemodMode)} aria-label="Demodulator">
            {(Object.keys(DEMOD_LABEL) as DemodMode[]).map(m => <option key={m} value={m}>{DEMOD_LABEL[m]}</option>)}
          </Select></div>
        {mode === 'wfm' && <div className="field"><label className="field-label" htmlFor="sdr-deemph">De-emphasis</label>
          <Select id="sdr-deemph" size="sm" value={deemph} onChange={async e => { const d = Number(e.target.value) as 50 | 75; setDeemph(d); if (active) { try { await client.demod(mode, status.offsetHz, d); } catch (x) { fail(x); } } }} aria-label="De-emphasis">
            <option value={75}>75 µs (Americas, Korea)</option><option value={50}>50 µs (Europe, elsewhere)</option>
          </Select></div>}
        <p className="faint small">Click the spectrum or waterfall to listen there. Steps snap to {stepLabel}.</p>
      </InspectorSection>

      <InspectorSection title="Capture">
        <Button size="sm" onClick={toggleRecord} disabled={!active || status.mode === 'off'} icon={status.recording?.state === 'recording' ? <Square size={13} /> : <Mic size={13} />}>
          {status.recording?.state === 'recording' ? `Stop recording (${status.recording.seconds.toFixed(0)} s)` : 'Record audio'}
        </Button>
        <Button size="sm" onClick={saveChannel} disabled={listenHz === null || mode === 'off'} icon={<Plus size={13} />}>Save as receive-only channel</Button>
        {status.recording && <p className="small muted" data-private>{status.recording.path} · {status.recording.seconds.toFixed(1)} s · {status.recording.state}</p>}
      </InspectorSection>

      <InspectorSection title={`Presets${presets.length ? ` (${presets.length})` : ''}`}>
        {presets.length === 0 && <p className="small muted">No presets yet. Saved listening frequencies stay on this computer.</p>}
        <div className="stack" style={{ gap: 2 }}>{presets.map(p => <div key={p.id} className="row" style={{ gap: 6 }}>
          <button type="button" className="btn btn-ghost btn-sm grow" style={{ justifyContent: 'flex-start', minWidth: 0 }} onClick={() => loadPreset(p)} title={`Listen: ${p.mode.toUpperCase()} · ${(p.rateHz / 1e6).toFixed(2)} MS/s · gain ${p.gainDb === null ? 'auto' : `${p.gainDb} dB`}`}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span><span className="grow" /><span className="mono faint" data-private>{mhz(p.listenHz, 3)}</span>
          </button>
          <IconButton label={`Delete preset ${p.name}`} icon={<Trash2 size={13} />} onClick={async () => { try { await client.deletePreset(p.id); setPresets(ps => ps.filter(x => x.id !== p.id)); } catch (e) { fail(e); } }} />
        </div>)}</div>
        <form className="row" style={{ gap: 6 }} onSubmit={e => { e.preventDefault(); void savePreset(); }}>
          <Input size="sm" value={presetName} onChange={e => setPresetName(e.target.value)} placeholder="Preset name (optional)" aria-label="Preset name" maxLength={60} />
          <Button size="sm" type="submit" disabled={listenHz === null || mode === 'off'} icon={<Save size={13} />}>Save</Button>
        </form>
      </InspectorSection>

      <InspectorSection title="Session" open={false}>
        <dl className="kv">
          <dt>Session</dt><dd>{status.kind ? `${status.kind} · ${status.state}` : 'none'}</dd>
          {discovery?.devices.map(d => <span key={d.index} style={{ display: 'contents' }}><dt>{d.label}</dt><dd>{[d.driver, d.tuner].filter(Boolean).join(' · ')}</dd></span>)}
          {status.lastError && <><dt>Last message</dt><dd data-private>{status.lastError[1]}</dd></>}
        </dl>
      </InspectorSection>

      <div className="inspector-body"><Callout>Receive only: the receiver cannot transmit, and Squawk never changes receiver settings such as bias-tee power or EEPROM.</Callout></div>
      <div className="dock-space" aria-hidden="true" />
    </aside>
  </div>;
}
