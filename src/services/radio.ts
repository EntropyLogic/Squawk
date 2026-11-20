/**
 * Typed client for the Phase 1 radio commands (native app only). The Rust core
 * is authoritative: everything here is a request; the core re-validates.
 * Radio writes are disabled in this build: `writeExecute` always fails with
 * WRITE_DISABLED after the core verifies the approval binding.
 */
import type { RadioProfile } from '../domain/types';
import type { Invoke } from './repository';

export interface ModelInfo { id: string; vendor: string; model: string; variant: string; cloneMode: boolean }
export interface Features {
  memoryBounds: [number, number]; validModes: string[]; validTmodes: string[]; validDuplexes: string[]; validCrossModes: string[];
  validNameLength: number; validCharacters: string; validBands: [number, number][]; validSkips: string[]; hasSettings: boolean; rxOnlyRepresentable: boolean;
}
export interface Capabilities { model: string; read: string; decode: string; encode: string; write: 'disabled'; firmware: 'disabled'; transmit: 'disabled'; notes: string | null; features: Features | null }
export interface Candidate { port: string; description: string; vid: number | null; pid: number | null; permission: 'ok' | 'denied' | 'unknown'; simulated: boolean }
export interface ImageIdentity { model: string | null; vendor: string | null; modelName: string | null; variant: string | null; hasMetadata: boolean; metadata: Record<string, unknown>; rawSize: number }
export interface BackupMeta { id: string; source: string; adapterId: string; adapterVersion: string; upstreamVersion: string | null; vendor: string; model: string; firmwareVersion: string | null; sizeBytes: number; sha256: string; createdAt: string }
export interface DeviceBinding { profileId: string; backupId: string; model: string; adapterId: string; createdAt: string }
export interface ImportResult { backup: BackupMeta; binding: DeviceBinding; profile: RadioProfile; unmapped: { number: number; reason: string }[] }
export interface ExportResult { fileName: string; imageB64: string; sha256: string; restoreInstructions: string }
export interface ChirpStatus { ready: boolean; missing: string[]; adapter: { id: string; name: string; version: string } | null; upstream: { name: string; version: string | null; license: string } | null; contract: number | null; error: { code: string; message: string } | null }
/** `number` is a device memory (CHIRP); `key` is a codeplug entity such as "channel:ch3" (QDMR). */
export interface Finding { level: 'error' | 'warning' | 'info'; code: string; number: number | null; key?: string; text: string }
export interface WritePlan { id: string; createdAt: string; profileId: string; profileRevision: number; backupId: string; baseSha256: string; model: string; candidateSha256: string; diffSha256: string; blocking: boolean }
export interface DiffRow { number: number; field: string; before: unknown; after: unknown }
/** One changed QDMR codeplug entity; `before`/`after` are the exact stored entity data. */
export interface EntityRow { key: string; kind: string; id: string; change: 'added' | 'removed' | 'changed'; before: unknown; after: unknown }
export interface Preview {
  plan: WritePlan | null; findings: Finding[]; changedMemories: number; confirmationPhrase: string | null; writesEnabled: boolean;
  diff: {
    memories?: DiffRow[]; entities?: EntityRow[]; touched?: string[];
    bytes?: { changedBytes: number; ranges: [number, number][]; rangesTotal: number; baseSize: number; candidateSize: number } | { baseFormat: string; note: string };
    set?: number[]; erase?: number[];
  };
}
export interface ApprovalReceipt { planId: string; bindingSha256: string; expiresInSeconds: number }
export interface ConversionPreview { sourceModel: string; targetModel: string; findings: Finding[]; dropped: string[]; changed: string[]; added: string[]; candidateSize: number | null }
export interface ProfileSummary { id: string; name: string; headRevision: number; updatedAt: string }

export const readConfirmationPhrase = (model: string, port: string) => `READ ${model} FROM ${port}`;

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function downloadBase64(fileName: string, b64: string): void {
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const a = document.createElement('a'); a.href = url; a.download = fileName; a.click(); URL.revokeObjectURL(url);
}

export class RadioClient {
  constructor(private readonly invoke: Invoke) {}
  status() { return this.invoke<ChirpStatus>('chirp_status'); }
  models() { return this.invoke<ModelInfo[]>('chirp_models'); }
  capabilities(model: string) { return this.invoke<Capabilities>('chirp_capabilities', { model }); }
  discover() { return this.invoke<Candidate[]>('chirp_discover'); }
  identifyImage(imageB64: string) { return this.invoke<ImageIdentity>('chirp_identify_image', { imageB64 }); }
  importImage(imageB64: string, model: string) { return this.invoke<ImportResult>('chirp_import_image', { imageB64, model }); }
  readRadio(port: string, model: string, confirmation: string) { return this.invoke<ImportResult>('chirp_read_radio', { port, model, confirmation }); }
  cancel() { return this.invoke<boolean>('chirp_cancel'); }
  backups() { return this.invoke<BackupMeta[]>('backups_list'); }
  exportBackup(backupId: string) { return this.invoke<ExportResult>('backup_export', { backupId }); }
  profiles() { return this.invoke<ProfileSummary[]>('profiles_list'); }
  binding(profileId: string) { return this.invoke<DeviceBinding | null>('device_binding_get', { profileId }); }
  preview(profileId: string) { return this.invoke<Preview>('write_preview', { profileId }); }
  approve(planId: string, confirmation: string) { return this.invoke<ApprovalReceipt>('write_approve', { planId, confirmation }); }
  execute(planId: string) { return this.invoke<void>('write_execute', { planId }); }
}

/**
 * Typed client for the Phase 2 QDMR (dmrconf) commands. Write preview, approval and
 * execution use the shared `write_*` commands; the core dispatches them by the
 * adapter recorded with the profile's backup, never by what the UI says.
 */
export class DmrClient {
  constructor(private readonly invoke: Invoke) {}
  status() { return this.invoke<ChirpStatus>('dmr_status'); }
  models() { return this.invoke<ModelInfo[]>('dmr_models'); }
  capabilities(model: string) { return this.invoke<Capabilities>('dmr_capabilities', { model }); }
  discover() { return this.invoke<Candidate[]>('dmr_discover'); }
  identify(imageB64: string) { return this.invoke<ImageIdentity>('dmr_identify_codeplug', { imageB64 }); }
  importCodeplug(imageB64: string, model: string) { return this.invoke<ImportResult>('dmr_import_codeplug', { imageB64, model }); }
  readRadio(port: string, model: string, confirmation: string) { return this.invoke<ImportResult>('dmr_read_radio', { port, model, confirmation }); }
  cancel() { return this.invoke<boolean>('dmr_cancel'); }
  convertPreview(profileId: string, targetModel: string) { return this.invoke<ConversionPreview>('dmr_convert_preview', { profileId, targetModel }); }
}

export const dmrConfirmationPhrase = (model: string, changes: number) => `WRITE ${changes} CODEPLUG CHANGES TO ${model}`;
