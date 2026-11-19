import type { RadioProfile } from '../domain/types';

/** Downloads the profile as JSON. This is a portable profile export, not a radio image backup. */
export function exportProfile(profile: RadioProfile): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = `squawk-${profile.id}-revision-${profile.revision}.json`;
  a.click(); URL.revokeObjectURL(url);
}
