import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { WEATHER, WEATHER_MODE, weatherAt, weatherChannel, weatherMatches } from '../src/domain/weather';
import { validateChannel } from '../src/domain/validation';

describe('NOAA weather channels', () => {
  it('match the core reference list exactly', () => {
    const rust = readFileSync(new URL('../src-tauri/src/agent/reference.rs', import.meta.url), 'utf8');
    const core = [...rust.matchAll(/set: "weather", name: "([^"]+)", mhz: ([\d.]+), mode: "([A-Z]+)"/g)].map(m => ({ name: m[1], mhz: Number(m[2]), mode: m[3] }));
    expect(core).toEqual(WEATHER.map(w => ({ ...w, mode: WEATHER_MODE })));
  });

  it('are found by words and by frequency, and only then', () => {
    for (const q of ['weather', 'Weather radio', 'wea', 'wx', 'NOAA', '']) expect(weatherMatches(q)).toHaveLength(7);
    expect(weatherMatches('wx3').map(w => w.name)).toEqual(['WX3 162.475']);
    expect(weatherMatches('162.5').map(w => w.name)).toEqual(['WX1 162.550', 'WX6 162.500', 'WX7 162.525']);
    expect(weatherMatches('162').length).toBe(7);
    for (const q of ['146.94', 'we', 'springfield', 'W9ABC', '1625']) expect(weatherMatches(q)).toEqual([]);
  });

  it('make valid receive-only channels and recognise list entries on their frequencies', () => {
    for (const w of WEATHER) expect(validateChannel(weatherChannel(w, 'x')).filter(i => i.level === 'error')).toEqual([]);
    expect(weatherChannel(WEATHER[0], 'x').txMHz).toBeNull();
    expect(weatherAt(162_550_000)?.name).toBe('WX1 162.550');
    expect(weatherAt(146_940_000)).toBeNull();
  });
});
