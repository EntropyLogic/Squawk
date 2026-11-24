/**
 * Radio team plans: one channel list, with fixed channel numbers, for every radio on a team
 * (for example an amateur emergency response team). Channel N goes into memory N on every
 * radio, so "go to channel 3" means the same thing on all of them.
 *
 * Nothing is invented: tactical channels are frequencies the user chose (the 2 m simplex
 * segment of the ARRL band plan is offered as a starting point), calling frequencies come from
 * reference.ts, repeaters from the user's own lists, weather from NOAA's transmitter table.
 * Amateur channels transmit (ADR-008); weather is receive-only.
 */
import type { Channel, Zone } from './types';
import { CALLING, type CallingBand } from './reference';
import { channelFromRepeater } from './repeaterChannel';
import { WEATHER, WEATHER_MODE } from './weather';
import { isAmateur } from './bands';
import type { EssentialRepeater, EssentialWeather } from './essentials';
import { fitProblem, type SendFeatures } from './fit';

/** The 2 m FM simplex segment of the ARRL band plan (147.42–147.57 MHz), every 30 kHz. Local
 *  practice varies: teams should use the frequencies their ARES group or coordinator assigns. */
export const SIMPLEX_2M: readonly number[] = [147.42, 147.45, 147.48, 147.51, 147.54, 147.57];
export const DEFAULT_TACTICAL: readonly number[] = SIMPLEX_2M.slice(0, 4);

export type TeamKind = 'tactical' | 'calling' | 'repeater' | 'weather';
export interface TeamItem { number: number; channel: Channel; kind: TeamKind; purpose: string }
export interface TeamPlanInput {
  /** Tactical simplex frequencies in MHz, in channel order (the user's choice). */
  tactical: number[];
  calling: CallingBand[];
  weather: EssentialWeather[];
  /** Closest first, per band. */
  repeaters: Partial<Record<CallingBand, EssentialRepeater[]>>;
  repeatersPerBand: number;
  includeWeather: boolean;
  /** Amateur channels transmit (ADR-008). */
  transmit: boolean;
  newId: () => string;
}
export interface TeamPlan { items: TeamItem[]; zones: Zone[]; problems: string[] }

const SHORT_CALL: Record<CallingBand, string> = { '2m': 'CALL2M', '70cm': 'CALL70', '1.25m': 'CALL220', '6m': 'CALL6M' };
const hz = (mhz: number) => Math.round(mhz * 1e6);
const shortName = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9 /-]/g, '').slice(0, 7) || 'CH';

export function buildTeamPlan(input: TeamPlanInput): TeamPlan {
  const items: TeamItem[] = [];
  const problems: string[] = [];
  const taken = new Set<number>();
  const push = (channel: Channel, kind: TeamKind, purpose: string) => {
    if (taken.has(hz(channel.rxMHz)) && kind !== 'repeater') return;
    taken.add(hz(channel.rxMHz));
    items.push({ number: items.length + 1, channel, kind, purpose });
  };
  input.tactical.forEach((mhz, i) => {
    if (!Number.isFinite(mhz) || !isAmateur(mhz)) { problems.push(`${mhz} MHz is not an amateur frequency, so it can't be a team transmit channel`); return; }
    if (taken.has(hz(mhz))) { problems.push(`${mhz.toFixed(3)} MHz is listed twice`); return; }
    push({ id: input.newId(), name: `TAC ${i + 1}`, rxMHz: mhz, txMHz: input.transmit ? mhz : null, mode: 'FM', source: 'manual' }, 'tactical', `Team tactical ${i + 1} (simplex)`);
  });
  for (const c of CALLING.filter(c => input.calling.includes(c.band))) {
    push({ id: input.newId(), name: SHORT_CALL[c.band], rxMHz: c.mhz, txMHz: input.transmit ? c.mhz : null, mode: 'FM', source: 'manual' }, 'calling', `${c.band} national calling (simplex)`);
  }
  for (const band of ['2m', '70cm'] as CallingBand[]) {
    for (const r of (input.repeaters[band] ?? []).slice(0, input.repeatersPerBand)) {
      const made = channelFromRepeater(r, input.newId(), input.transmit);
      if (!made) continue;
      made.channel.name = shortName(r.callsign ?? r.name);
      const where = [r.location, r.distanceKm != null ? `${Math.round(r.distanceKm)} km` : null].filter(Boolean).join(', ');
      push(made.channel, 'repeater', `Repeater ${r.callsign ?? r.name}${where ? ` (${where})` : ''}`);
    }
  }
  if (input.includeWeather) {
    input.weather.slice(0, 2).filter((w, i) => i === 0 || w.reception !== 'weak').forEach((w, i) => {
      const ref = WEATHER.find(x => hz(x.mhz) === hz(w.mhz));
      if (!ref) return;
      push({ id: input.newId(), name: ref.name.split(' ')[0], rxMHz: ref.mhz, txMHz: null, mode: WEATHER_MODE, source: 'manual' }, 'weather',
        `NOAA weather, listen only (${w.callsign}${i === 0 ? ', best here' : ', backup'})`);
    });
  }
  const zone = (id: string, name: string, kinds: TeamKind[]) => ({ id, name, channelIds: items.filter(i => kinds.includes(i.kind)).map(i => i.channel.id) });
  const zones = [zone('z-team', 'Team', ['tactical', 'calling']), zone('z-rpt', 'Repeaters', ['repeater']), zone('z-wx', 'Weather', ['weather'])].filter(z => z.channelIds.length);
  return { items, zones, problems };
}

// ---- how a channel reads on a card -------------------------------------------------------

export function transmitText(c: Channel): string {
  if (c.txMHz === null) return 'listen only';
  const d = hz(c.txMHz) - hz(c.rxMHz);
  if (d === 0) return 'simplex';
  return Math.abs(d) < 50e6 ? `${d > 0 ? '+' : '−'}${(Math.abs(d) / 1e6).toFixed(3)} (TX ${c.txMHz.toFixed(3)})` : `TX ${c.txMHz.toFixed(4)}`;
}
export function toneText(c: Channel): string {
  const s = (q?: Channel['txSquelch']) => !q ? '' : q.type === 'ctcss' ? `${q.hz.toFixed(1)}` : `D${String(q.code).padStart(3, '0')}${q.polarity}`;
  const t = s(c.txSquelch), r = s(c.rxSquelch);
  if (!t && !r) return '';
  if (t === r) return t;
  return [t && `TX ${t}`, r && `RX ${r}`].filter(Boolean).join(' · ');
}
export function purposeOf(c: Channel): string {
  if (WEATHER.some(w => hz(w.mhz) === hz(c.rxMHz))) return 'NOAA weather';
  if (CALLING.some(x => hz(x.mhz) === hz(c.rxMHz))) return 'Calling';
  if (c.txMHz !== null && hz(c.txMHz) !== hz(c.rxMHz)) return 'Repeater';
  return c.txMHz === null ? 'Listen' : 'Simplex';
}

// ---- one plan, adapted to one radio model -----------------------------------------------

export interface ModelRow { location: number; channel: Channel; name: string }
export interface ModelAdaptation { rows: ModelRow[]; leftOut: { channel: Channel; reason: string }[]; shortened: number; start: number }

/** Team channel N into memory N (memory 1 first, even on radios that also have a memory 0). */
export function adaptForModel(channels: Channel[], f: SendFeatures | null): ModelAdaptation {
  const start = f ? Math.max(1, f.memoryBounds[0]) : 1;
  const last = f ? f.memoryBounds[1] : Infinity;
  const nameLength = f?.validNameLength || 16;
  const rows: ModelRow[] = [];
  const leftOut: { channel: Channel; reason: string }[] = [];
  let shortened = 0;
  channels.forEach((c, i) => {
    const location = start + i;
    const problem = c.mode === 'DMR' || c.mode === 'M17' ? 'digital channels are not part of an analog CHIRP file' : f ? fitProblem(c, f) : null;
    if (problem) { leftOut.push({ channel: c, reason: problem }); return; }
    if (location > last) { leftOut.push({ channel: c, reason: `this radio has no memory ${location}` }); return; }
    const name = c.name.slice(0, nameLength);
    if (name !== c.name) shortened++;
    rows.push({ location, channel: c, name });
  });
  return { rows, leftOut, shortened, start };
}

// ---- CHIRP's CSV import format -------------------------------------------------------------

export const CHIRP_COLUMNS = ['Location', 'Name', 'Frequency', 'Duplex', 'Offset', 'Tone', 'rToneFreq', 'cToneFreq', 'DtcsCode', 'DtcsPolarity', 'RxDtcsCode',
  'CrossMode', 'Mode', 'TStep', 'Skip', 'Power', 'Comment', 'URCALL', 'RPT1CALL', 'RPT2CALL', 'DVCODE'] as const;

const f6 = (mhz: number) => (hz(mhz) / 1e6).toFixed(6);
const dcs = (code: number) => String(code).padStart(3, '0');
const csvField = (v: string) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;

/** One CHIRP memory row: duplex and offset from the transmit frequency, tone mode from the squelch. */
export function chirpRow(row: ModelRow, comment = ''): string[] {
  const c = row.channel;
  let duplex = '', offset = 0;
  if (c.txMHz === null) duplex = 'off';
  else {
    const d = hz(c.txMHz) - hz(c.rxMHz);
    if (d !== 0 && Math.abs(d) < 50e6) { duplex = d > 0 ? '+' : '-'; offset = Math.abs(d) / 1e6; }
    else if (d !== 0) { duplex = 'split'; offset = c.txMHz; }
  }
  const t = c.txSquelch, r = c.rxSquelch;
  let tone = '', rTone = 88.5, cTone = 88.5, code = 23, rxCode = 23, pol = 'NN', cross = 'Tone->Tone';
  if (t?.type === 'ctcss' && !r) { tone = 'Tone'; rTone = t.hz; }
  else if (t?.type === 'ctcss' && r?.type === 'ctcss' && t.hz === r.hz) { tone = 'TSQL'; rTone = t.hz; cTone = t.hz; }
  else if (t?.type === 'dcs' && r?.type === 'dcs' && t.code === r.code) { tone = 'DTCS'; code = t.code; rxCode = t.code; pol = t.polarity + r.polarity; }
  else if (t || r) {
    tone = 'Cross';
    cross = `${t ? (t.type === 'ctcss' ? 'Tone' : 'DTCS') : ''}->${r ? (r.type === 'ctcss' ? 'Tone' : 'DTCS') : ''}`;
    if (t?.type === 'ctcss') rTone = t.hz;
    if (r?.type === 'ctcss') cTone = r.hz;
    if (t?.type === 'dcs') code = t.code;
    if (r?.type === 'dcs') rxCode = r.code;
    pol = `${t?.type === 'dcs' ? t.polarity : 'N'}${r?.type === 'dcs' ? r.polarity : 'N'}`;
  }
  return [String(row.location), row.name, f6(c.rxMHz), duplex, offset ? f6(offset) : '0.000000', tone, rTone.toFixed(1), cTone.toFixed(1), dcs(code), pol, dcs(rxCode),
    cross, c.mode, '5.00', c.scanSkip ? 'S' : '', '', comment, '', '', '', ''];
}

export function chirpCsv(rows: ModelRow[], comments: (c: Channel) => string = () => ''): string {
  return [CHIRP_COLUMNS.join(','), ...rows.map(r => chirpRow(r, comments(r.channel)).map(csvField).join(','))].join('\r\n') + '\r\n';
}

// ---- a printable channel card ----------------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));

/** A self-contained page: the list's channels by number, for printing and handing out. */
export function teamCardHtml(title: string, channels: Channel[], date = new Date()): string {
  const rows = channels.map((c, i) => `<tr><td class="n">${i + 1}</td><td class="name">${esc(c.name)}</td><td class="f">${c.rxMHz.toFixed(4)}</td><td>${esc(transmitText(c))}</td><td>${esc(toneText(c))}</td><td>${esc(purposeOf(c))}</td></tr>`).join('');
  const table = `<table><thead><tr><th>Ch</th><th>Name</th><th>MHz</th><th>Transmit</th><th>Tone</th><th>Use</th></tr></thead><tbody>${rows}</tbody></table>`;
  const card = `<section class="card"><h1>${esc(title)}</h1><p class="meta">Channel N is memory N on every team radio · ${esc(date.toISOString().slice(0, 10))}</p>${table}<p class="foot">Transmit only within your licence privileges. Weather channels are listen only.</p></section>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} channel card</title><style>
body{font:12px/1.35 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:#111;background:#fff;margin:16px}
.card{border:1.5px solid #111;border-radius:6px;padding:10px 12px;margin:0 0 14px;max-width:720px;break-inside:avoid}
h1{font-size:16px;margin:0 0 2px}.meta,.foot{margin:2px 0 6px;color:#444;font-size:11px}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #bbb;padding:3px 6px;text-align:left;vertical-align:top}
th{font-size:10px;text-transform:none;color:#333;border-bottom:1.5px solid #111}td.n{font-weight:700;width:2.5em}td.name{font-weight:600}td.f{font-variant-numeric:tabular-nums;white-space:nowrap}
@media print{body{margin:8mm}.card{margin-bottom:8mm}}
</style></head><body>${card}${card}</body></html>`;
}
