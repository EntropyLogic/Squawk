/**
 * Elements marked `data-private` show frequencies (which can reveal where a receiver is);
 * evidence renders blur them.
 *
 * Signal lab (Phase 4): a receive-only SDR workspace. The receiver runs in a worker
 * process; this page only sends typed requests and draws the events the core forwards.
 * LIVE appears only when the core says so (hardware, samples at the requested rate).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Circle, Headphones, Mic, Play, Plus, RefreshCw, Save, Square, Trash2, Volume2, VolumeX } from 'lucide-react';
import type { Channel } from '../domain/types';
import {
  applyEvent, badge, CHANNEL_HALF_WIDTH, COLORMAP, decodeBase64, decodePcm, DEMOD_LABEL, IDLE, mhz, offsetFromClick, parseMhz,
  PILOT_THRESHOLD_DB, planTune, RATES, ratePct, receiveChannel, SNAP_HZ,
  type DemodMode, type Discovery, type Preset, type SdrEvent, type SdrStatus,
} from '../domain/sdr';
import { AudioPlayer, type SdrClient } from '../services/sdr';
import { describeError } from '../domain/adapterErrors';

const W = 1024, SPEC_H = 150, FALL_H = 220;
const running = (s: SdrStatus) => s.state === 'starting' || s.state === 'streaming';
const mkId = () => `sq-${Math.random().toString(36).slice(2, 10)}`;

interface Props { client: SdrClient; onAddChannel: (c: Channel) => void; notify: (m: string) => void }

export function SignalLab({ client, onAddChannel, notify }: Props) {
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
      sc.fillStyle = '#071522'; sc.fillRect(0, 0, W, SPEC_H);
      sc.strokeStyle = '#28445a'; sc.lineWidth = 1;
      for (let i = 1; i < 10; i++) { sc.beginPath(); sc.moveTo(i * W / 10, 0); sc.lineTo(i * W / 10, SPEC_H); sc.stroke(); }
      for (let i = 1; i < 7; i++) { sc.beginPath(); sc.moveTo(0, i * SPEC_H / 7); sc.lineTo(W, i * SPEC_H / 7); sc.stroke(); }
      if (s.mode !== 'off') {
        const x = (0.5 + s.offsetHz / e.rateHz) * W, half = CHANNEL_HALF_WIDTH[s.mode] / e.rateHz * W;
        sc.fillStyle = '#e7fa7522'; sc.fillRect(x - half, 0, 2 * half, SPEC_H);
        sc.strokeStyle = '#e7fa75'; sc.setLineDash([4, 4]); sc.beginPath(); sc.moveTo(x, 0); sc.lineTo(x, SPEC_H); sc.stroke(); sc.setLineDash([]);
      }
      sc.beginPath();
      for (let i = 0; i < bins.length; i++) { const y = SPEC_H - (bins[i] / 255) * (SPEC_H - 6); if (i === 0) sc.moveTo(0, y); else sc.lineTo(i * W / bins.length, y); }
      sc.strokeStyle = '#1fe2ce'; sc.lineWidth = 1.5; sc.stroke();
      sc.lineTo(W, SPEC_H); sc.lineTo(0, SPEC_H); sc.closePath(); sc.fillStyle = '#00c9c822'; sc.fill();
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
    for (const [c, h] of [[spec.current, SPEC_H], [fall.current, FALL_H]] as const) { const x = c?.getContext('2d'); if (x) { x.fillStyle = '#071522'; x.fillRect(0, 0, W, h); } }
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

  return <>
    <div className="panel sdr-panel">
      <div className="sdr-toolbar">
        <div>
          <div className="eyebrow">LISTENING FREQUENCY</div>
          <h3 data-private>{listenHz !== null ? mhz(listenHz) : '—'} <span>MHz</span></h3>
          <div className="sdr-badges">
            <span className={`pill pill-${b.tone} sdr-badge`} title={b.detail} data-testid="sdr-badge">{b.tone === 'green' && <Circle size={8} fill="currentColor" />}{b.label}</span>
            <span className="microcopy">{b.detail}</span>
          </div>
        </div>
        <div className="sdr-controls">
          <label>Receiver
            <select value={source} onChange={e => setSource(e.target.value)} disabled={active} aria-label="Receiver">
              {discovery?.devices.map(d => <option key={d.index} value={`device:${d.index}`}>{d.label}{d.tuner ? ` · ${d.tuner}` : ''}</option>)}
              <option value="sim">Simulated receiver (test signals, not real)</option>
            </select>
          </label>
          <button className="subtle-button" onClick={find} disabled={searching || active}><RefreshCw size={14} /> {searching ? 'Searching…' : 'Find receivers'}</button>
          <label>Sample rate
            <select value={rateHz} onChange={e => setRateHz(Number(e.target.value))} disabled={active} aria-label="Sample rate">
              {RATES.map(r => <option key={r} value={r}>{(r / 1e6).toFixed(2)} MS/s</option>)}
            </select>
          </label>
          <label>Gain
            <span className="sdr-inline">
              <input type="checkbox" checked={gain === null} onChange={e => changeGain(e.target.checked ? null : Math.round((gainRange[0] + gainRange[1]) / 2))} aria-label="Automatic gain" /> Auto
              <input type="range" min={gainRange[0]} max={gainRange[1]} step={0.5} value={gain ?? gainRange[1] / 2} disabled={gain === null} onChange={e => setGain(Number(e.target.value))} onMouseUp={() => changeGain(gain)} onKeyUp={() => changeGain(gain)} aria-label="Gain (dB)" />
              <span className="mono">{gain === null ? 'auto' : `${gain.toFixed(1)} dB`}</span>
            </span>
          </label>
          <label>Correction
            <span className="sdr-inline"><input type="number" min={-200} max={200} step={1} value={ppm} onChange={e => setPpm(Number(e.target.value))} disabled={active} aria-label="Frequency correction (ppm)" className="sdr-small" /> ppm</span>
          </label>
        </div>
      </div>

      <div className="sdr-tune">
        <label>Listen (MHz)
          <input value={listenText} onChange={e => setListenText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { const hz = parseMhz(listenText); if (hz !== null) void retune(hz); } }} inputMode="decimal" aria-label="Listening frequency (MHz)" className="mono" data-private />
        </label>
        <button className="subtle-button" aria-label="Step down" onClick={() => listenHz !== null && retune(listenHz - step)}>−{step >= 1000 ? `${step / 1000} kHz` : `${step} Hz`}</button>
        <button className="subtle-button" aria-label="Step up" onClick={() => listenHz !== null && retune(listenHz + step)}>+{step >= 1000 ? `${step / 1000} kHz` : `${step} Hz`}</button>
        {active && <button className={pendingTune ? 'primary' : 'subtle-button'} onClick={() => { const hz = parseMhz(listenText); if (hz !== null) void retune(hz); }} title={pendingTune ? 'Listen on the frequency you typed' : undefined}>Tune</button>}
        {pendingTune && <span className="microcopy sdr-hint">Press Enter or Tune to listen on {listenText.trim()} MHz.</span>}
        <label>Demodulator
          <select value={mode} onChange={e => changeMode(e.target.value as DemodMode)} aria-label="Demodulator">
            {(Object.keys(DEMOD_LABEL) as DemodMode[]).map(m => <option key={m} value={m}>{DEMOD_LABEL[m]}</option>)}
          </select>
        </label>
        {mode === 'wfm' && <label>De-emphasis
          <select value={deemph} onChange={async e => { const d = Number(e.target.value) as 50 | 75; setDeemph(d); if (active) { try { await client.demod(mode, status.offsetHz, d); } catch (x) { fail(x); } } }} aria-label="De-emphasis">
            <option value={75}>75 µs (Americas, Korea)</option><option value={50}>50 µs (Europe, elsewhere)</option>
          </select>
        </label>}
        <span className="sdr-inline sdr-volume">
          <button className="icon-button" onClick={() => setMuted(m => !m)} aria-label={muted ? 'Unmute' : 'Mute'}>{muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>
          <input type="range" min={0} max={1} step={0.05} value={volume} onChange={e => setVolume(Number(e.target.value))} aria-label="Volume" />
        </span>
        <div className="sdr-start">
          {active
            ? <button className="secondary" onClick={stop} disabled={busy}><Square size={15} /> Stop</button>
            : <button className="primary" onClick={start} disabled={busy || searching}><Play size={15} /> {source === 'sim' ? 'Start simulator' : 'Start receiver'}</button>}
        </div>
      </div>

      <div className="sdr-display">
        {status.kind === 'simulated' && active && <div className="sdr-overlay">SIMULATED SIGNALS · NOT RECEIVED</div>}
        {!active && status.session > 0 && <div className="sdr-overlay sdr-overlay-frozen">{b.label} · DISPLAY FROZEN AT THE LAST FRAME</div>}
        <canvas ref={spec} width={W} height={SPEC_H} onClick={clickTune} role="img" aria-label="Spectrum (click to listen)" className={active && mode !== 'off' ? 'tunable' : ''} />
        <div className="sdr-axis" data-private>{ticks.map((t, i) => <span key={i}>{mhz(t, 3)}</span>)}</div>
        <canvas ref={fall} width={W} height={FALL_H} onClick={clickTune} role="img" aria-label="Waterfall (click to listen)" className={active && mode !== 'off' ? 'tunable' : ''} />
      </div>

      <div className={`sdr-metrics${!active && stats ? ' stale' : ''}`} title={!active && stats ? 'Figures from the last session' : undefined}>
        <div><small>Samples</small><strong className="mono">{stats ? `${(stats.samplesPerSec / 1e6).toFixed(3)} MS/s` : '—'}</strong><span>{!active ? (stats ? 'last session' : 'not running') : pct !== null ? `${pct}% of ${(stats!.expectedPerSec / 1e6).toFixed(2)} MS/s` : 'starting'}</span></div>
        <div><small>Overflows · dropped</small><strong className="mono">{stats ? `${stats.overflows} · ${stats.droppedBuffers}` : '—'}</strong><span>receiver · display buffers</span></div>
        <div><small>Worker CPU</small><strong className="mono">{stats ? `${stats.cpuPct.toFixed(1)} %` : '—'}</strong><span>{stats ? `frame ${stats.frameMs.toFixed(2)} ms` : 'one core = 100 %'}</span></div>
        <div><small>Stereo pilot (19 kHz)</small><strong className="mono">{stats?.pilotDb != null ? `${stats.pilotDb.toFixed(1)} dB` : '—'}</strong><span>{stats?.pilotDb != null ? (stats.pilotDb >= PILOT_THRESHOLD_DB ? 'detected: FM demodulation verified' : 'not detected') : 'broadcast FM only'}</span></div>
        <div><small>Audio level</small><strong className="mono">{stats && status.mode !== 'off' ? `${stats.levelDbfs.toFixed(1)} dBFS` : '—'}</strong><span>{!active ? 'stopped' : muted ? 'muted' : 'playing'}</span></div>
      </div>

      <div className="panel-footer sdr-footer">
        <button className="secondary" onClick={toggleRecord} disabled={!active || status.mode === 'off'}>
          {status.recording?.state === 'recording' ? <><Square size={14} /> Stop recording ({status.recording.seconds.toFixed(0)} s)</> : <><Mic size={14} /> Record audio</>}
        </button>
        <button className="secondary" onClick={saveChannel} disabled={listenHz === null || mode === 'off'}><Plus size={15} /> Save as receive-only channel</button>
        <span className="microcopy">Receive only: the receiver cannot transmit, and Squawk never changes receiver settings such as bias-tee power or EEPROM.{selectedDevice && !active ? ` Selected: ${selectedDevice.label}.` : ''}</span>
      </div>
    </div>

    <div className="two-columns">
      <div className="panel">
        <div className="panel-header"><div><h3>Presets</h3><p>Listening frequencies you saved. Stored on this computer.</p></div><Headphones size={19} className="muted-icon" /></div>
        {presets.length === 0 && <p className="microcopy">No presets yet.</p>}
        {presets.map(p => <div key={p.id} className="detail-row">
          <div className="mini-icon"><Activity size={16} /></div>
          <div><strong>{p.name}</strong><span className="mono" data-private>{mhz(p.listenHz)} MHz · {p.mode.toUpperCase()} · {(p.rateHz / 1e6).toFixed(2)} MS/s · gain {p.gainDb === null ? 'auto' : `${p.gainDb} dB`}</span></div>
          <button className="subtle-button" onClick={() => loadPreset(p)}>Listen</button>
          <button className="icon-button" aria-label={`Delete preset ${p.name}`} onClick={async () => { try { await client.deletePreset(p.id); setPresets(ps => ps.filter(x => x.id !== p.id)); } catch (e) { fail(e); } }}><Trash2 size={15} /></button>
        </div>)}
        <div className="input-action"><input value={presetName} onChange={e => setPresetName(e.target.value)} placeholder="Preset name (optional)" aria-label="Preset name" maxLength={60} /><button className="secondary" onClick={savePreset} disabled={listenHz === null || mode === 'off'}><Save size={15} /> Save preset</button></div>
      </div>
      <div className="panel">
        <div className="panel-header"><div><h3>Receiver</h3><p>Found through SoapySDR in a separate process.</p></div><RefreshCw size={18} className="muted-icon" /></div>
        {!discovery && <p className="microcopy">Press “Find receivers” to look for a connected SDR. The simulated receiver works without hardware.</p>}
        {discovery && !discovery.soapy && <div className="inline-warning">SoapySDR is not installed, so only the simulated receiver is available. On macOS: <code>brew install soapysdr soapyrtlsdr</code>.</div>}
        {discovery?.soapy && discovery.devices.length === 0 && <p className="microcopy">No receivers found. Check the USB connection{discovery.error ? ` (${discovery.error})` : ''}.</p>}
        {discovery?.devices.map(d => <div key={d.index} className="settings-row"><span>{d.label}</span><strong>{[d.driver, d.tuner].filter(Boolean).join(' · ')}</strong></div>)}
        <div className="settings-row"><span>Session</span><strong>{status.kind ? `${status.kind} · ${status.state}` : 'none'}</strong></div>
        {status.lastError && <div className="settings-row"><span>Last message</span><strong data-private>{status.lastError[1]}</strong></div>}
        {status.recording && <div className="settings-row"><span>Recording</span><strong data-private>{status.recording.path} · {status.recording.seconds.toFixed(1)} s · {status.recording.state}</strong></div>}
      </div>
    </div>
  </>;
}
