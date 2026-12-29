/**
 * "Essentials for my area": the starting channels for a new list, built from data Squawk
 * already has. Nothing is invented:
 *  - weather: the NOAA transmitters that serve the area (the core's NOAA table), best first;
 *  - calling: the simplex calling frequencies for the chosen bands (reference.ts);
 *  - repeaters: the closest analog repeaters in the user's own lists, per band.
 * With `transmit` (the amateur default, ADR-008) calling channels are simplex and repeaters
 * transmit on their listed input with its access tone; weather is always receive-only. When
 * the list is for a radio model, channels the radio cannot hold are left out with the reason.
 */
import type { Channel, Zone } from './types';
import { WEATHER, weatherChannel } from './weather';
import { CALLING, callingChannel, type CallingBand } from './reference';
import { channelFromRepeater, listenMode, type RepeaterRecord } from './repeaterChannel';
import { capacity, fitProblem, type SendFeatures } from './fit';

export const ESSENTIAL_BANDS: readonly CallingBand[] = ['2m', '70cm', '1.25m', '6m'];
export interface EssentialRepeater extends RepeaterRecord { location: string | null; distanceKm: number | null }
export interface EssentialWeather { channel: string; mhz: number; callsign: string; site: string; distanceKm: number; reception: 'good' | 'fair' | 'weak' }
export interface EssentialsInput {
  bands: CallingBand[];
  include: { weather: boolean; calling: boolean; repeaters: boolean };
  /** Best first, as the core returns them. */
  weather: EssentialWeather[];
  /** Closest first, per band. */
  repeaters: Partial<Record<CallingBand, EssentialRepeater[]>>;
  perBand: number;
  features: SendFeatures | null;
  newId: () => string;
  /** Amateur channels transmit too (simplex, or a repeater's listed input). */
  transmit?: boolean;
}
export interface EssentialItem { channel: Channel; kind: 'weather' | 'calling' | 'repeater'; where: string | null; distanceKm: number | null; best?: boolean; band?: CallingBand }
export interface EssentialsPlan { items: EssentialItem[]; zones: Zone[]; leftOut: { name: string; reason: string }[] }

export function buildEssentials(input: EssentialsInput): EssentialsPlan {
  const items: EssentialItem[] = [];
  const leftOut: { name: string; reason: string }[] = [];
  const room = input.features ? capacity(input.features) : Infinity;
  const hzOf = (c: Channel) => Math.round(c.rxMHz * 1e6);
  const taken = new Set<string>();
  const add = (item: EssentialItem) => {
    const key = `${hzOf(item.channel)}:${item.channel.mode}`;
    if (taken.has(key)) return;
    const problem = input.features ? fitProblem(item.channel, input.features) : null;
    if (problem) { leftOut.push({ name: item.channel.name, reason: problem }); return; }
    if (items.length >= room) { leftOut.push({ name: item.channel.name, reason: `no memory left: the radio holds ${room} channels` }); return; }
    taken.add(key);
    items.push(item);
  };

  if (input.include.weather) {
    // The best transmitter, plus one backup that should also be receivable.
    input.weather.slice(0, 2).filter((w, i) => i === 0 || w.reception !== 'weak').forEach((w, i) => {
      const ref = WEATHER.find(x => Math.abs(x.mhz - w.mhz) < 1e-6);
      if (ref) add({ channel: weatherChannel(ref, input.newId()), kind: 'weather', where: `${w.callsign}, ${w.site}`, distanceKm: w.distanceKm, best: i === 0 });
    });
  }
  if (input.include.calling) {
    for (const c of CALLING.filter(c => input.bands.includes(c.band))) add({ channel: callingChannel(c, input.newId(), !!input.transmit), kind: 'calling', where: null, distanceKm: null, band: c.band });
  }
  if (input.include.repeaters) {
    for (const band of input.bands) {
      let n = 0;
      for (const h of input.repeaters[band] ?? []) {
        if (n >= input.perBand) break;
        if (!listenMode(h.mode)) continue;
        const made = channelFromRepeater(h, input.newId(), !!input.transmit);
        if (!made) continue;
        const before = items.length;
        add({ channel: made.channel, kind: 'repeater', where: h.location, distanceKm: h.distanceKm, band });
        if (items.length > before) n++;
      }
    }
  }
  // Two repeaters with one callsign (a club's 2 m and 70 cm machines): add the band to the name.
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.channel.name, (counts.get(i.channel.name) ?? 0) + 1);
  for (const i of items) if (i.kind === 'repeater' && (counts.get(i.channel.name) ?? 0) > 1 && i.band) i.channel.name = `${i.channel.name} ${i.band}`.slice(0, 32);

  const zone = (name: string, pick: (i: EssentialItem) => boolean): Zone | null => {
    const ids = items.filter(pick).map(i => i.channel.id);
    return ids.length ? { id: input.newId(), name, channelIds: ids } : null;
  };
  const zones = [
    zone('Weather', i => i.kind === 'weather'),
    zone('Calling', i => i.kind === 'calling'),
    ...input.bands.map(b => zone(`${b} repeaters`, i => i.kind === 'repeater' && i.band === b)),
  ].filter((z): z is Zone => z !== null);
  return { items, zones, leftOut };
}
