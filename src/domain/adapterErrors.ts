/**
 * Normalizes errors from adapters (via the Rust supervisor), the native store and
 * the browser demo into one user-facing shape. Adapter codes come from the shared
 * catalogue also checked by the Rust core (schemas/adapter-error-codes-v1.json).
 * Raw worker/device output is never shown: only the catalogue title/recovery and
 * the core's own message.
 */
import catalogue from '../../schemas/adapter-error-codes-v1.json';

type CatalogueEntry = { origin: 'worker' | 'supervisor'; retryable: boolean; title: string; recovery: string };
export type AdapterErrorCode = keyof typeof catalogue.codes;
export const ADAPTER_ERROR_CODES = Object.keys(catalogue.codes) as AdapterErrorCode[];

/** Native store / command codes (src-tauri/src/store/mod.rs, lib.rs). */
const STORE_CODES: Record<string, Omit<CatalogueEntry, 'origin'>> = {
  INVALID_PROFILE: { retryable: false, title: 'Profile not saved', recovery: 'Fix the validation findings shown in the channel library; the draft stays in this window until then.' },
  REVISION_CONFLICT: { retryable: false, title: 'Profile changed elsewhere', recovery: 'Another window or an approved change saved a newer revision. Reload before editing so nothing is overwritten.' },
  STORE_UNAVAILABLE: { retryable: false, title: 'Local database unavailable', recovery: 'Squawk could not open its local database. Your draft is kept in this window only. See Settings for the reason.' },
  STORE_MIGRATION: { retryable: false, title: 'Database version problem', recovery: 'The local database was created by a different Squawk version or was modified. It was not changed.' },
  STORE_SQL: { retryable: false, title: 'Database error', recovery: 'The local database reported an error. Nothing was partially written.' },
  INTEGRITY: { retryable: false, title: 'Integrity check failed', recovery: 'Stored data no longer matches its checksum. It was not used. Keep the database file for investigation.' },
  NOT_FOUND: { retryable: false, title: 'Not found', recovery: 'The requested record does not exist.' },
  BACKUP_SIZE: { retryable: false, title: 'Backup size rejected', recovery: 'The image was empty or too large and was not stored.' },
  'schema.version': { retryable: false, title: 'Unsupported profile version', recovery: 'This profile was written by a different Squawk version.' },
  'parse.shape': { retryable: false, title: 'Malformed profile', recovery: 'The profile does not match schema v1 and was rejected.' },
};

export interface NormalizedError { code: string; title: string; recovery: string; detail: string; retryable: boolean }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function normalizeError(error: unknown): NormalizedError {
  let code = 'UNKNOWN';
  let detail = '';
  if (isObj(error) && typeof error.code === 'string') { code = error.code; detail = typeof error.message === 'string' ? error.message : ''; }
  else if (error instanceof Error) detail = error.message;
  else if (typeof error === 'string') detail = error;
  detail = detail.slice(0, 300);
  const entry = (catalogue.codes as Record<string, CatalogueEntry>)[code] ?? STORE_CODES[code];
  if (entry) return { code, title: entry.title, recovery: entry.recovery, detail, retryable: entry.retryable };
  return { code, title: 'Unexpected error', recovery: 'Nothing was written to any device. Try again; if it repeats, export diagnostics and report it.', detail, retryable: false };
}

export function describeError(error: unknown): string {
  const e = normalizeError(error);
  return `${e.title}. ${e.recovery}${e.detail ? ` (${e.code}: ${e.detail})` : ''}`;
}
