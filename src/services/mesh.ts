/**
 * Squawk Messages (ADR-009): the UI's view of the Meshtastic session in the Rust core.
 * Only `send` and `resend` transmit, and only when the user pressed Send or Retry; `addGroup`
 * and `joinInvite` write the node's channels only after the user approved the exact change.
 * No channel key ever comes back from the core, except inside an invite link.
 */
import type { Invoke } from './repository';

export type Privacy = 'public' | 'private' | 'unencrypted';
export interface MeshIdentity { num: number; id: string; longName: string | null; shortName: string | null; hwModel: string | null; firmware: string | null; simulated: boolean }
export interface MeshNode { num: number; id: string; longName: string | null; shortName: string | null; hwModel: string | null; lastHeard: number | null; snr: number | null; hopsAway: number | null; hasPublicKey: boolean; alias: string | null }
export interface MeshChannel { index: number; role: 'PRIMARY' | 'SECONDARY' | 'DISABLED'; name: string; privacy: Privacy | null }
export interface LoraView {
  usePreset: boolean | null; modemPreset: string | null; region: string | null; hopLimit: number | null; txEnabled: boolean | null; channelNum: number | null;
  /** A fixed frequency in MHz (0 = none). */
  overrideFrequency?: number | null;
  /** What the node transmits on, by the firmware's formula; null where Squawk can't tell. */
  slot?: number | null; frequencyMhz?: number | null;
}
export interface MeshStatus {
  installed: boolean; simulatorAvailable: boolean; connected: boolean; transport: 'serial' | 'simulator' | null; device: MeshIdentity | null;
  channels: MeshChannel[]; lora: LoraView | null; nodes: number; queued: number; lastDevice: MeshIdentity | null; textLimitBytes: number;
}
export interface Conversation {
  id: string; deviceId: string; kind: 'direct' | 'group'; peerNum: number | null; channelIndex: number | null; channelName: string | null;
  title: string; subtitle: string | null; privacy: Privacy | null; lastText: string | null; lastDirection: 'in' | 'out' | null; lastAt: string | null;
  unread: number; draft: string | null; lastHeard: number | null;
}
export type DeliveryStatus = 'received' | 'queued' | 'sending' | 'mesh' | 'relayed' | 'delivered' | 'failed' | 'unconfirmed';
export interface Message {
  id: string; conversationId: string; direction: 'in' | 'out'; packetId: number | null; fromNum: number; toNum: number; channelIndex: number; text: string;
  createdAt: string; rxTime: number | null; status: DeliveryStatus; statusDetail: string | null; proof: 'pki' | null; hops: number | null; snr: number | null;
  viaMqtt: boolean; attempts: number;
}
export interface PortInfo { port: string; description: string | null; likely: boolean }
export interface InviteLink { url: string; name: string; privacy: Privacy }
export interface InvitePreview { token: string; channels: { name: string; privacy: Privacy }[]; lora: LoraView | null; differences: string[]; freeSlots: number[] }
/** Node settings (ADR-010): a closed set of changes; keys are never part of a request. */
export type ConfigRequest =
  | { recipe: 'public_longfast'; keepOldPrimary: boolean }
  | { recipe: 'remove_channel'; index: number }
  | { recipe: 'apply_team'; team: string; longName: string; shortName: string };

/** Teams (ADR-010): one set of channels and radio settings for many radios. Keys stay in the kit file. */
export interface TeamSpec {
  name: string; extraChannels: string[]; region: string; modemPreset?: string; frequency: 'public' | 'separate'; hopLimit?: number;
  prefix: string; location: 'exact' | 'approximate' | 'off'; publicChannel: boolean;
}
export interface TeamMember { deviceId: string; longName: string; shortName: string; setUpAt: string; verified: boolean }
export interface TeamInfo {
  file: string; name: string; channels: { name: string; privacy: Privacy }[]; region: string; modemPreset: string; channelNum: number; hopLimit: number;
  frequency: Freq | null; prefix: string; location: 'exact' | 'approximate' | 'off'; publicChannel: boolean; notes: string[];
  createdAt: string; members: TeamMember[]; nextName: { longName: string; shortName: string };
}
export interface TeamLink { url: string; name: string }
export interface ChannelSide { role: 'PRIMARY' | 'SECONDARY' | 'DISABLED'; name: string; privacy: Privacy | null }
export interface Freq { slot: number | null; mhz: number }
/** The exact change, for the user to review. `digest` binds the approval to this plan. */
export interface ConfigPlan {
  digest: string; kind: string; region: string | null; restart: boolean; nothingToDo: boolean;
  channels: { slot: number; before: ChannelSide | null; after: ChannelSide | null; key: string | null }[];
  settings: { label: string; before: string; after: string }[];
  frequency: { before: Freq | null; after: Freq | null };
  notes: string[]; blockers: string[];
}
export interface ApplyOutcome { verified: boolean; problems: string[]; backup: { file: string; sha256: string } | null; status: MeshStatus }
export interface BackupInfo { file: string; deviceId: string; createdAt: string }
export type MeshEvent =
  | { kind: 'connection'; state: 'connected' | 'lost' | 'closed'; detail: string | null; deviceId: string | null }
  | { kind: 'message'; message: Message }
  | { kind: 'status'; message: Message }
  | { kind: 'nodes'; deviceId: string }
  | { kind: 'conversations'; deviceId: string };

export const BROADCAST = 0xffffffff;
export const TEXT_LIMIT_BYTES = 200;
export const GROUP_NAME_LIMIT_BYTES = 11;
export const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

export type Listen = (event: string, handler: (e: { payload: unknown }) => void) => Promise<() => void>;

export class MeshClient {
  constructor(private readonly invoke: Invoke, private readonly listen: Listen | null) {}
  status() { return this.invoke<MeshStatus>('mesh_status'); }
  discover() { return this.invoke<PortInfo[]>('mesh_discover'); }
  connect(transport: 'serial' | 'simulator', port?: string) { return this.invoke<MeshStatus>('mesh_connect', { transport, port: port ?? null }); }
  disconnect() { return this.invoke<void>('mesh_disconnect'); }
  conversations() { return this.invoke<Conversation[]>('mesh_conversations'); }
  messages(conversationId: string) { return this.invoke<Message[]>('mesh_messages', { conversationId }); }
  /** Transmits through the node. Call only from the user's Send action. */
  send(conversationId: string, text: string) { return this.invoke<Message>('mesh_send', { conversationId, text }); }
  /** Saves a message to send later; nothing is transmitted. */
  queue(conversationId: string, text: string) { return this.invoke<Message>('mesh_queue', { conversationId, text }); }
  /** Transmits again. Call only from the user's Retry (or Send on a queued message). */
  resend(messageId: string) { return this.invoke<Message>('mesh_resend', { messageId }); }
  read(conversationId: string) { return this.invoke<void>('mesh_read', { conversationId }); }
  draft(conversationId: string, text: string | null) { return this.invoke<void>('mesh_draft', { conversationId, text }); }
  nodes() { return this.invoke<MeshNode[]>('mesh_nodes'); }
  alias(num: number, alias: string | null) { return this.invoke<void>('mesh_alias', { num, alias }); }
  openDirect(num: number) { return this.invoke<string>('mesh_open_direct', { num }); }
  /** Writes the node's channels. Call only after the user approved this exact change. */
  addGroup(deviceId: string, index: number, name: string, privacy: 'private' | 'public') { return this.invoke<MeshChannel>('mesh_group_add', { deviceId, index, name, privacy }); }
  invite(index: number) { return this.invoke<InviteLink>('mesh_invite', { index }); }
  parseInvite(url: string) { return this.invoke<InvitePreview>('mesh_invite_parse', { url }); }
  /** Writes the node's channels. Call only after the user approved joining. */
  joinInvite(deviceId: string, token: string, channel: number, index: number) { return this.invoke<MeshChannel>('mesh_invite_join', { deviceId, token, channel, index }); }
  /** The exact change a settings request would make. Writes nothing. */
  configPlan(request: ConfigRequest) { return this.invoke<ConfigPlan>('mesh_config_plan', { request }); }
  /** Changes the node's settings. Call only after the user approved this plan (its digest). Backs up first. */
  configApply(deviceId: string, request: ConfigRequest, digest: string) { return this.invoke<ApplyOutcome>('mesh_config_apply', { deviceId, request, digest }); }
  backups() { return this.invoke<BackupInfo[]>('mesh_backups'); }
  restorePlan(file: string) { return this.invoke<ConfigPlan>('mesh_restore_plan', { file }); }
  /** Restores a backup. Call only after the user approved this plan (its digest). Backs up first. */
  restoreApply(deviceId: string, file: string, digest: string) { return this.invoke<ApplyOutcome>('mesh_restore_apply', { deviceId, file, digest }); }
  /** Creates a team kit on this computer (fresh keys). Sends nothing and writes no radio. */
  teamCreate(spec: TeamSpec) { return this.invoke<TeamInfo>('mesh_team_create', { spec }); }
  teams() { return this.invoke<TeamInfo[]>('mesh_teams'); }
  /** The team's setup link for phones. It carries the team's keys: show it, never store it. */
  teamLink(file: string) { return this.invoke<TeamLink>('mesh_team_link', { file }); }
  teamDelete(file: string) { return this.invoke<void>('mesh_team_delete', { file }); }
  async onEvent(handler: (e: MeshEvent) => void): Promise<() => void> {
    if (!this.listen) return () => undefined;
    return this.listen('mesh-event', e => handler(e.payload as MeshEvent));
  }
}

// ---- presentation helpers (pure; tested) ----------------------------------------------------

/** What a delivery state means, in words that do not promise more than the mesh reported. */
export function statusText(m: Pick<Message, 'status' | 'statusDetail' | 'proof' | 'toNum'>): { label: string; tone: 'muted' | 'ok' | 'warn' | 'bad'; retry: boolean } {
  switch (m.status) {
    case 'queued': return { label: 'Not sent · saved for later', tone: 'warn', retry: true };
    case 'sending': return { label: 'Sending…', tone: 'muted', retry: false };
    case 'mesh': return { label: 'Delivered to the mesh', tone: 'ok', retry: false };
    case 'relayed': return { label: 'Relayed · not confirmed yet', tone: 'muted', retry: false };
    case 'delivered': return { label: m.proof === 'pki' ? 'Delivered · confirmed by their key' : m.toNum === BROADCAST ? 'Delivered to the mesh' : 'Delivered', tone: 'ok', retry: false };
    case 'failed': return { label: `Failed${m.statusDetail ? ` · ${m.statusDetail.replace(/\.$/, '')}` : ''}`, tone: 'bad', retry: true };
    case 'unconfirmed': return { label: 'No confirmation · the node disconnected', tone: 'warn', retry: true };
    default: return { label: '', tone: 'muted', retry: false };
  }
}

/** "heard 3 min ago": when a node was last heard, never "online". */
export function heardText(lastHeard: number | null, now = Date.now()): string {
  if (!lastHeard) return 'not heard yet';
  const s = Math.max(0, Math.round(now / 1000 - lastHeard));
  if (s < 60) return 'heard just now';
  if (s < 3600) return `heard ${Math.round(s / 60)} min ago`;
  if (s < 86400) return `heard ${Math.round(s / 3600)} h ago`;
  return `heard ${Math.round(s / 86400)} d ago`;
}

export const PRIVACY_TEXT: Record<Privacy, { label: string; detail: string }> = {
  public: { label: 'Public', detail: 'Uses the well-known default key: anyone with a Meshtastic radio nearby can read it.' },
  private: { label: 'Private', detail: 'Uses a key only people with the invite have. Anyone who has the key can read and post, and a key cannot be taken back.' },
  unencrypted: { label: 'Not encrypted', detail: 'No key at all: anyone can read it.' },
};

/** "906.875 MHz · slot 20"; "unknown" where Squawk can't tell. */
export function freqText(f: Freq | null | undefined): string {
  if (!f) return 'unknown';
  return `${f.mhz.toFixed(3)} MHz${f.slot != null ? ` · slot ${f.slot}` : ''}`;
}

/** The name Meshtastic apps show for a preset ("LongFast"); the default main channel goes by it. */
export const PRESET_SHORT: Record<string, string> = {
  LONG_FAST: 'LongFast', LONG_SLOW: 'LongSlow', VERY_LONG_SLOW: 'VLongSlow', MEDIUM_SLOW: 'MediumSlow', MEDIUM_FAST: 'MediumFast',
  SHORT_SLOW: 'ShortSlow', SHORT_FAST: 'ShortFast', LONG_MODERATE: 'LongMod', SHORT_TURBO: 'ShortTurbo',
};

/** A group's display name: an unnamed channel is called by its preset ("LongFast"), like the Meshtastic apps do. */
export function groupTitle(c: Pick<Conversation, 'kind' | 'channelName' | 'channelIndex' | 'title'>, lora: LoraView | null | undefined): string {
  if (c.kind === 'group' && c.channelName === '') return (lora?.modemPreset && PRESET_SHORT[lora.modemPreset]) || c.title;
  return c.title;
}

/** A channel's name as the Meshtastic apps show it (unnamed = the preset's name). */
export const channelTitle = (name: string, lora: LoraView | null | undefined) => name || (lora?.modemPreset && PRESET_SHORT[lora.modemPreset]) || 'Unnamed channel';

/** Extra channels that look like the same public channel as an earlier slot (same shown name, both on a well-known key). */
export function duplicateOf(channels: MeshChannel[], lora: LoraView | null | undefined): Map<number, number> {
  const out = new Map<number, number>();
  const live = channels.filter(c => c.role !== 'DISABLED').sort((a, b) => a.index - b.index);
  live.forEach((c, i) => {
    const first = live.slice(0, i).find(e => e.privacy === 'public' && c.privacy === 'public' && channelTitle(e.name, lora) === channelTitle(c.name, lora));
    if (first) out.set(c.index, first.index);
  });
  return out;
}

/** On the public mesh: the default public main channel on the LongFast preset (frequency follows). */
export function onPublicMesh(s: Pick<MeshStatus, 'channels' | 'lora'>): boolean {
  const main = s.channels.find(c => c.index === 0);
  return !!main && main.role === 'PRIMARY' && main.name === '' && main.privacy === 'public' && s.lora?.modemPreset === 'LONG_FAST'
    && s.lora.usePreset !== false && !s.lora.channelNum && !s.lora.overrideFrequency;
}

export const nodeName = (n: Pick<MeshNode, 'alias' | 'longName' | 'shortName' | 'id'>) => n.alias ?? n.longName ?? n.shortName ?? n.id;
export const presetName = (p: string | null | undefined) => (p ?? '').split('_').map(w => w.charAt(0) + w.slice(1).toLowerCase()).join(' ');

/** Initials and a stable colour slot for an avatar. */
export function avatar(seed: string, name: string): { initials: string; hue: number } {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2)).toUpperCase();
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { initials, hue: h % 6 };
}

/** The Tauri event listener (desktop app only). */
export async function meshListen(): Promise<Listen> {
  const { listen } = await import('@tauri-apps/api/event');
  return (event, handler) => listen(event, handler);
}
