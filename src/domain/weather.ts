/**
 * NOAA Weather Radio (United States): seven fixed receive-only channels. Each area is served
 * by one or two of them, so adding all seven and scanning finds the local transmitter. The
 * same list (names, frequencies, mode) is in the core's reference list,
 * `src-tauri/src/agent/reference.rs`; a test keeps the two identical.
 */
import type { Channel } from './types';

export interface WeatherChannel { name: string; mhz: number }
export const WEATHER_MODE = 'NFM' as const;
export const WEATHER: readonly WeatherChannel[] = [
  { name: 'WX1 162.550', mhz: 162.55 }, { name: 'WX2 162.400', mhz: 162.4 }, { name: 'WX3 162.475', mhz: 162.475 },
  { name: 'WX4 162.425', mhz: 162.425 }, { name: 'WX5 162.450', mhz: 162.45 }, { name: 'WX6 162.500', mhz: 162.5 }, { name: 'WX7 162.525', mhz: 162.525 },
];

const hz = (mhz: number) => Math.round(mhz * 1e6);
/** The weather channel on this frequency, if it is one. */
export const weatherAt = (outputHz: number) => WEATHER.find(w => hz(w.mhz) === Math.round(outputHz)) ?? null;

/** Search text that asks for weather: "weather", "wx", "noaa", "wx3" or a frequency on 162.4–162.55. */
export function weatherMatches(query: string): WeatherChannel[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...WEATHER];
  if (/^(weather|noaa|wx\b|wx\d?$|nws)/.test(q) || 'weather radio'.startsWith(q) && q.length >= 3) {
    const n = /^wx(\d)$/.exec(q)?.[1];
    return n ? WEATHER.filter(w => w.name.startsWith(`WX${n}`)) : [...WEATHER];
  }
  const digits = q.replace(/\s*mhz$/, '');
  return /^\d{3}(\.\d{0,3})?$/.test(digits) ? WEATHER.filter(w => w.mhz.toFixed(3).startsWith(digits)) : [];
}

/** A receive-only channel for a weather station: never a transmit frequency. */
export const weatherChannel = (w: WeatherChannel, id: string): Channel => ({ id, name: w.name, rxMHz: w.mhz, txMHz: null, mode: WEATHER_MODE, source: 'manual' });
