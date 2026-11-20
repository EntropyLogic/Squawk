/** Squawk-owned portable profile model (schema v2). Neither CHIRP nor QDMR are bundled. */
export type Mode = 'FM' | 'NFM' | 'WFM' | 'AM' | 'NAM' | 'USB' | 'LSB' | 'CW' | 'DV' | 'DIG' | 'DMR' | 'M17';
export const MODES: readonly Mode[] = ['FM', 'NFM', 'WFM', 'AM', 'NAM', 'USB', 'LSB', 'CW', 'DV', 'DIG', 'DMR', 'M17'];
export type Source = 'manual' | 'import' | 'agent-draft';
export type DeviceClass = 'analog' | 'digital' | 'sdr';
export type DeviceSupport = 'upstream-reference' | 'experimental' | 'verified' | 'requested';
/** Device-neutral sub-audible signalling: standard CTCSS tone or DCS code (N = normal, I = inverted). */
export type Squelch = { type: 'ctcss'; hz: number } | { type: 'dcs'; code: number; polarity: 'N' | 'I' };
export interface Channel {
  id: string;
  name: string;
  rxMHz: number;
  /** Null denotes receive-only. Never infer TX from RX for safety. */
  txMHz: number | null;
  mode: Mode;
  /** Signalling sent when transmitting (encode). */
  txSquelch?: Squelch;
  /** Signalling required to open squelch when receiving (decode). */
  rxSquelch?: Squelch;
  scanSkip?: boolean;
  /** Device memory number when bound to a radio image. */
  slot?: number;
  colorCode?: number;
  timeSlot?: 1 | 2;
  /** DMR: transmit contact (talkgroup / private / all-call). */
  contactId?: string;
  /** DMR: RX group list the channel listens to. */
  groupListId?: string;
  /** DMR: radio ID used on this channel (else the profile default). */
  radioId?: string;
  /** DMR admit criteria. */
  admit?: Admit;
  source: Source;
}
export type Admit = 'always' | 'channel-free' | 'color-code';
export const ADMITS: readonly Admit[] = ['always', 'channel-free', 'color-code'];
/** The operator's own DMR ID. Personal data: never logged. */
export interface RadioIdEntry { id: string; name: string; dmrId: number }
/** RX group list: talkgroups a DMR channel listens to. */
export interface GroupList { id: string; name: string; contactIds: string[] }
export type ContactKind = 'group' | 'private' | 'all-call';
export interface Contact { id: string; name: string; dmrId: number; kind: ContactKind }
export interface Zone { id: string; name: string; channelIds: string[]; /** Second list (e.g. AnyTone zone B). */ channelIdsB?: string[] }
export interface RadioProfile {
  schemaVersion: 3;
  id: string;
  name: string;
  revision: number;
  targetRadioModel: string | null;
  channels: Channel[];
  contacts: Contact[];
  zones: Zone[];
  radioIds: RadioIdEntry[];
  defaultRadioId?: string;
  groupLists: GroupList[];
  updatedAt: string;
}
export interface DeviceReference {
  id: string; vendor: string; model: string;
  kind: DeviceClass;
  upstream: 'CHIRP' | 'QDMR' | 'SDR++' | 'None';
  support: DeviceSupport;
  notes: string;
}
export interface ValidationIssue { code: string; detail: string; level: 'error' | 'warning' }
export interface AgentPlan {
  id: string;
  summary: string;
  explanation: string;
  steps: AgentStep[];
  requiresApproval: true;
  source: 'deterministic-demo' | 'local-model';
}
export type AgentStep =
  | { kind: 'add-channel'; channel: Channel }
  | { kind: 'create-zone'; name: string; channelIds: string[] }
  | { kind: 'rename-profile'; name: string };
