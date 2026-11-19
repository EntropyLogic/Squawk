import { DEMO_PROFILE } from '../domain/fixtures';
import type { RadioProfile } from '../domain/types';
const KEY = 'squawk.demo.profile.v1';
const BACKUPS = 'squawk.demo.backups.v1';
export function getProfile(): RadioProfile {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const result: unknown = JSON.parse(raw);
      if (typeof result === 'object' && result !== null && 'schemaVersion' in result && result.schemaVersion === 1 && 'channels' in result && Array.isArray(result.channels)) return result as RadioProfile;
    }
  } catch { /* Browser storage may be blocked; fall back to demo data. */ }
  return structuredClone(DEMO_PROFILE);
}
export function saveProfile(profile: RadioProfile): void { try { localStorage.setItem(KEY, JSON.stringify(profile)); } catch { /* Browser may disallow persistence. */ } }
export function resetProfile(): RadioProfile {
  localStorage.removeItem(KEY);
  return structuredClone(DEMO_PROFILE);
}
export function saveBackup(profile: RadioProfile): void {
  const backups = readBackups();
  backups.unshift({ timestamp: new Date().toISOString(), profile: structuredClone(profile) });
  localStorage.setItem(BACKUPS, JSON.stringify(backups.slice(0, 25)));
}
export function readBackups(): Array<{ timestamp: string; profile: RadioProfile }> {
  try { return JSON.parse(localStorage.getItem(BACKUPS) || '[]'); } catch { return []; }
}
export function exportProfile(profile: RadioProfile): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = `squawk-${profile.id}-revision-${profile.revision}.json`;
  a.click(); URL.revokeObjectURL(url);
}
