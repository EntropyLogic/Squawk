/**
 * Platform repository: the UI talks to this interface only.
 *  - BrowserDemoRepository: localStorage, unencrypted, demo only (browser preview).
 *  - NativeSqliteRepository: Tauri commands backed by the Rust SQLite store.
 * Neither performs any device IO. Profile snapshots are NOT radio EEPROM backups.
 */
import { DEMO_PROFILE } from '../domain/fixtures';
import { parseProfile, parseProfileJson } from '../domain/profileCodec';
import type { RadioProfile, ValidationIssue } from '../domain/types';
import { validateProfile } from '../domain/validation';
import { normalizeError, type NormalizedError } from '../domain/adapterErrors';

export type Backend = 'browser-demo' | 'native-sqlite';
export interface SnapshotMeta { revision: number; createdAt: string; sha256?: string }
export interface StorageInfo { backend: Backend; label: string; detail: string; schemaVersion?: number; auditIntact?: boolean; auditEntries?: number; deviceBackups?: number }
export interface LoadResult { profile: RadioProfile; source: 'stored' | 'starter-sample'; notice?: string }
export type SaveStatus =
  | { state: 'saved'; revision: number }
  | { state: 'skipped-invalid'; issues: ValidationIssue[] }
  | { state: 'error'; error: NormalizedError };

export interface ProfileRepository {
  readonly backend: Backend;
  load(): Promise<LoadResult>;
  save(profile: RadioProfile): Promise<SaveStatus>;
  snapshot(profile: RadioProfile): Promise<SnapshotMeta>;
  listSnapshots(): Promise<SnapshotMeta[]>;
  reset(current: RadioProfile): Promise<RadioProfile>;
  info(): Promise<StorageInfo>;
  /** Native only: id of the profile being edited, and switching to another stored profile. */
  readonly activeProfileId: string;
  switchTo?(profileId: string): Promise<LoadResult>;
  /** Native only: stores a new profile (a channel list) and switches to it. */
  create?(profile: RadioProfile): Promise<LoadResult>;
  flush?(): Promise<void>;
}

const starter = () => structuredClone(DEMO_PROFILE);

// ---- browser demo -----------------------------------------------------------------
export const BROWSER_KEYS = { profile: 'squawk.demo.profile.v1', snapshots: 'squawk.demo.backups.v1' } as const;
const MAX_BROWSER_SNAPSHOTS = 25;

export class BrowserDemoRepository implements ProfileRepository {
  readonly backend = 'browser-demo' as const;
  readonly activeProfileId = DEMO_PROFILE.id;
  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = BrowserDemoRepository.defaultStorage()) {}

  static defaultStorage(): Storage | null {
    try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
  }
  private get(key: string): string | null { try { return this.storage?.getItem(key) ?? null; } catch { return null; } }
  private set(key: string, value: string): boolean { try { this.storage?.setItem(key, value); return !!this.storage; } catch { return false; } }

  async load(): Promise<LoadResult> {
    const raw = this.get(BROWSER_KEYS.profile);
    if (raw === null) return { profile: starter(), source: 'starter-sample' };
    const parsed = parseProfileJson(raw);
    if (parsed.ok) return { profile: parsed.value, source: 'stored' };
    return { profile: starter(), source: 'starter-sample', notice: 'The demo profile saved in this browser was unreadable and was ignored; the starter sample is shown instead.' };
  }

  /** Browser demo keeps drafts even with validation errors (it is never written to a device). */
  async save(profile: RadioProfile): Promise<SaveStatus> {
    return this.set(BROWSER_KEYS.profile, JSON.stringify(profile))
      ? { state: 'saved', revision: profile.revision }
      : { state: 'error', error: normalizeError({ code: 'STORE_UNAVAILABLE', message: 'Browser storage is blocked or full; changes live in this tab only.' }) };
  }

  private readSnapshots(): Array<{ timestamp: string; profile: RadioProfile }> {
    let list: unknown;
    try { list = JSON.parse(this.get(BROWSER_KEYS.snapshots) ?? '[]'); } catch { return []; }
    if (!Array.isArray(list)) return [];
    return list.flatMap(item => {
      if (typeof item !== 'object' || item === null || typeof (item as { timestamp?: unknown }).timestamp !== 'string') return [];
      const p = parseProfile((item as { profile?: unknown }).profile);
      return p.ok ? [{ timestamp: (item as { timestamp: string }).timestamp, profile: p.value }] : [];
    });
  }

  async snapshot(profile: RadioProfile): Promise<SnapshotMeta> {
    const list = this.readSnapshots();
    const createdAt = new Date().toISOString();
    list.unshift({ timestamp: createdAt, profile: structuredClone(profile) });
    if (!this.set(BROWSER_KEYS.snapshots, JSON.stringify(list.slice(0, MAX_BROWSER_SNAPSHOTS)))) throw { code: 'STORE_UNAVAILABLE', message: 'Browser storage is blocked or full.' };
    return { revision: profile.revision, createdAt };
  }

  async listSnapshots(): Promise<SnapshotMeta[]> { return this.readSnapshots().map(s => ({ revision: s.profile.revision, createdAt: s.timestamp })); }

  async reset(): Promise<RadioProfile> {
    try { this.storage?.removeItem(BROWSER_KEYS.profile); } catch { /* storage blocked */ }
    return starter();
  }

  async info(): Promise<StorageInfo> {
    return { backend: this.backend, label: 'Browser demo storage', detail: 'localStorage in this browser only. Not encrypted; do not store secrets or sensitive codeplugs. Snapshots are not radio backups.' };
  }
}

// ---- native SQLite (Tauri) ------------------------------------------------------------
export type Invoke = <T>(command: NativeCommand, args?: Record<string, unknown>) => Promise<T>;
/** The only native commands the UI uses. Must stay a subset of src-tauri/src/lib.rs COMMANDS (tests/reachability.test.ts). */
export const NATIVE_COMMANDS = [
  'native_status', 'storage_status', 'profile_load', 'profile_save', 'profile_snapshot', 'profile_revisions', 'profiles_list', 'audit_recent',
  'backups_list', 'backup_export', 'device_binding_get',
  'chirp_status', 'chirp_models', 'chirp_capabilities', 'chirp_discover', 'chirp_identify_image', 'chirp_import_image', 'chirp_read_radio', 'chirp_cancel',
  'dmr_status', 'dmr_models', 'dmr_capabilities', 'dmr_discover', 'dmr_identify_codeplug', 'dmr_import_codeplug', 'dmr_read_radio', 'dmr_cancel', 'dmr_convert_preview',
  'write_preview', 'write_approve', 'write_execute',
  'agent_status', 'agent_model_details', 'agent_run', 'agent_cancel', 'agent_apply', 'agent_reject', 'agent_reset',
  'sources_list', 'sources_import_file', 'sources_add_web', 'sources_add_preset', 'sources_refresh', 'sources_remove', 'repeaters_search', 'repeaters_lookup',
  'sdr_status', 'sdr_discover', 'sdr_start', 'sdr_tune', 'sdr_gain', 'sdr_demod', 'sdr_record', 'sdr_stop', 'sdr_presets_list', 'sdr_preset_save', 'sdr_preset_delete',
  'mesh_status', 'mesh_discover', 'mesh_connect', 'mesh_disconnect', 'mesh_conversations', 'mesh_messages', 'mesh_send', 'mesh_queue', 'mesh_resend', 'mesh_read',
  'mesh_draft', 'mesh_nodes', 'mesh_alias', 'mesh_open_direct', 'mesh_group_add', 'mesh_invite', 'mesh_invite_parse', 'mesh_invite_join',
  'mesh_config_plan', 'mesh_config_apply', 'mesh_backups', 'mesh_restore_plan', 'mesh_restore_apply',
  'mesh_team_create', 'mesh_teams', 'mesh_team_link', 'mesh_team_delete',
] as const;
export type NativeCommand = typeof NATIVE_COMMANDS[number];

interface NativeRevisionMeta { profileId: string; revision: number; sha256: string; actor: string; createdAt: string }
interface NativeStoreStatus { backend: string; schemaVersion: number; profiles: number; revisions: number; backups: number; audit: { entries: number; intact: boolean } }

export class NativeSqliteRepository implements ProfileRepository {
  readonly backend = 'native-sqlite' as const;
  private head: number | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly invoke: Invoke, private profileId = DEMO_PROFILE.id) {}

  get activeProfileId() { return this.profileId; }

  /** Waits for queued saves, so the core (e.g. the assistant) sees the latest saved revision. */
  async flush(): Promise<void> { await this.chain.catch(() => undefined); }

  /** Flushes pending saves, then edits another stored profile (e.g. one read from a radio). */
  async switchTo(profileId: string): Promise<LoadResult> {
    await this.chain.catch(() => undefined);
    const stored = await this.invoke<unknown>('profile_load', { id: profileId });
    const parsed = parseProfile(stored);
    if (!parsed.ok) throw { code: 'NOT_FOUND', message: 'That profile could not be loaded.' };
    this.profileId = profileId;
    this.head = parsed.value.revision;
    return { profile: parsed.value, source: 'stored' };
  }

  /** Saves a brand-new profile (its id must not exist yet), then edits it. */
  async create(profile: RadioProfile): Promise<LoadResult> {
    const parsed = parseProfile(profile);
    const issues = parsed.ok ? validateProfile(parsed.value).filter(i => i.level === 'error') : parsed.issues;
    if (issues.length) throw { code: 'INVALID_PROFILE', message: issues[0].detail };
    await this.chain.catch(() => undefined);
    await this.invoke('profile_save', { profile, expectedHead: null });
    return this.switchTo(profile.id);
  }

  async load(): Promise<LoadResult> {
    const stored = await this.invoke<unknown>('profile_load', { id: this.profileId });
    // The list opened last time is gone (or never existed): open the starter profile instead.
    if ((stored === null || stored === undefined) && this.profileId !== DEMO_PROFILE.id) { this.profileId = DEMO_PROFILE.id; return this.load(); }
    if (stored !== null && stored !== undefined) {
      const parsed = parseProfile(stored);
      if (!parsed.ok) throw { code: 'INTEGRITY', message: 'The native store returned a profile that does not match the profile schema.' };
      this.head = parsed.value.revision;
      return { profile: parsed.value, source: 'stored' };
    }
    const seed = starter();
    try {
      await this.invoke('profile_save', { profile: seed, expectedHead: null });
    } catch (e) {
      // Another window (or React StrictMode's double-run of effects in development)
      // created it first. Use what is stored instead of overwriting or failing.
      if ((e as { code?: unknown } | null)?.code !== 'REVISION_CONFLICT') throw e;
      const parsed = parseProfile(await this.invoke<unknown>('profile_load', { id: this.profileId }));
      if (!parsed.ok) throw { code: 'INTEGRITY', message: 'The native store returned a profile that does not match the profile schema.' };
      this.head = parsed.value.revision;
      return { profile: parsed.value, source: 'stored' };
    }
    this.head = seed.revision;
    return { profile: seed, source: 'starter-sample', notice: 'Created the starter sample profile in the local SQLite database.' };
  }

  /** Saves are serialized; drafts with validation errors are kept in memory and not persisted. */
  save(profile: RadioProfile): Promise<SaveStatus> {
    const run = async (): Promise<SaveStatus> => {
      const parsed = parseProfile(profile);
      const issues = parsed.ok ? validateProfile(parsed.value).filter(i => i.level === 'error') : parsed.issues;
      if (issues.length) return { state: 'skipped-invalid', issues };
      if (this.head !== null && profile.revision <= this.head) return { state: 'saved', revision: this.head };
      try {
        const out = await this.invoke<{ headRevision: number }>('profile_save', { profile, expectedHead: this.head });
        this.head = out.headRevision;
        return { state: 'saved', revision: out.headRevision };
      } catch (e) {
        return { state: 'error', error: normalizeError(e) };
      }
    };
    const next = this.chain.then(run, run);
    this.chain = next;
    return next;
  }

  async snapshot(): Promise<SnapshotMeta> {
    await this.chain.catch(() => undefined);
    const meta = await this.invoke<NativeRevisionMeta>('profile_snapshot', { id: this.profileId });
    return { revision: meta.revision, createdAt: meta.createdAt, sha256: meta.sha256 };
  }

  async listSnapshots(): Promise<SnapshotMeta[]> {
    const list = await this.invoke<NativeRevisionMeta[]>('profile_revisions', { id: this.profileId });
    return list.map(m => ({ revision: m.revision, createdAt: m.createdAt, sha256: m.sha256 }));
  }

  /** History is append-only, so "reset" saves the starter content as a NEW head revision. */
  async reset(current: RadioProfile): Promise<RadioProfile> {
    await this.chain.catch(() => undefined);
    // The sample is the starter profile: reset that one, not whichever list is open.
    if (this.profileId !== DEMO_PROFILE.id) current = (await this.switchTo(DEMO_PROFILE.id)).profile;
    const next = { ...starter(), revision: Math.max(current.revision, this.head ?? 0) + 1, updatedAt: new Date().toISOString() };
    const status = await this.save(next);
    if (status.state !== 'saved') throw status.state === 'error' ? status.error : { code: 'INVALID_PROFILE', message: 'starter profile failed validation' };
    return next;
  }

  async info(): Promise<StorageInfo> {
    const s = await this.invoke<NativeStoreStatus>('storage_status');
    return {
      backend: this.backend, label: `Local SQLite (schema v${s.schemaVersion})`,
      detail: `${s.profiles} profile(s), ${s.revisions} frozen revision(s). Stored unencrypted in the app data folder.`,
      schemaVersion: s.schemaVersion, auditIntact: s.audit.intact, auditEntries: s.audit.entries, deviceBackups: s.backups,
    };
  }
}

export function isNativeShell(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function tauriInvoke(): Promise<Invoke> {
  const { invoke } = await import('@tauri-apps/api/core');
  return (command, args) => invoke(command, args);
}

/** `preferredProfileId`: the list to reopen (falls back to the starter profile if it is gone). */
export async function createRepository(preferredProfileId?: string | null): Promise<ProfileRepository> {
  return isNativeShell() ? new NativeSqliteRepository(await tauriInvoke(), preferredProfileId || DEMO_PROFILE.id) : new BrowserDemoRepository();
}
