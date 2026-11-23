/**
 * Typed client for the local assistant (Phase 3, native app only). The Rust core talks
 * to Ollama on 127.0.0.1; the webview only names a model. Runs never change the profile:
 * proposals come back as a plan, and only `apply` (called when the user approves) changes it.
 */
import type { RadioProfile } from '../domain/types';
import type { Invoke } from './repository';

export interface LocalModel {
  name: string; digest: string; family: string; parameterSize: string; quantization: string; sizeBytes: number; capabilities: string[];
  /** Why the model cannot be chosen (for example, it runs on a remote server). */
  unavailable: string | null;
}
export interface AgentStatus { running: boolean; version: string | null; versionSupported: boolean; port: number; models: LocalModel[]; error: string | null }
export interface ModelDetails { name: string; family: string; parameterSize: string; quantization: string; digest: string; licenseExcerpt: string | null }
export interface TraceStep { step: number; tool: string; outcome: 'ok' | 'proposed' | 'rejected' | 'invalid'; code: string | null; detail: string }
/** `warnings`: the proposal contains something the user did not ask for (e.g. a name from data, or another radio was mentioned). */
/** `kind` 'reference': Squawk's built-in list of published frequencies (NOAA weather, calling channels). */
export interface Provenance { source: string; kind: 'file' | 'url' | 'reference'; origin: string; row: number; importedAt: string | null; repeater: string; note: string }
export interface Proposal { id: string; kind: 'add-channel' | 'add-contact' | 'add-zone'; summary: string; entity: Record<string, unknown>; warnings: string[]; provenance?: Provenance }
export interface Counts { channels: number; contacts: number; zones: number; groupLists: number; radioIds: number }
export interface PlanView {
  id: string; profileId: string; baseRevision: number; model: string; createdAt: string;
  before: Counts; after: Counts; proposals: Proposal[]; issues: { level: 'error' | 'warning'; code: string; detail: string }[];
}
export interface GlossaryEntry { topic: string; title: string; text: string }
export interface RetrievalRef { source: string; kind: 'file' | 'url'; origin: string; importedAt: string | null }
/**
 * A button offered to the user; nothing happens unless they press it.
 * - tune: open the Signal lab at `hz` in `mode`; the user starts the receiver.
 * - draft: open a Messages conversation with `text` in the composer; the user sends it (or not).
 * - group: open the new-group wizard filled in; the user reviews the change and approves it there.
 */
export type Suggestion =
  | { kind: 'tune'; hz: number; mode: 'wfm' | 'nfm' | 'am'; label: string }
  | { kind: 'draft'; conversationId: string | null; nodeNum: number | null; to: string; text: string; label: string }
  | { kind: 'group'; name: string; privacy: 'private' | 'public'; label: string };
export type TuneSuggestion = Extract<Suggestion, { kind: 'tune' }>;
export interface AgentTurn {
  reply: string | null; question: string | null; plan: PlanView | null; trace: TraceStep[];
  flags: string[]; sources: GlossaryEntry[]; retrieval: RetrievalRef[]; suggestions: Suggestion[]; model: string; steps: number; elapsedMs: number;
}
/**
 * What the user is looking at, sent with a request. The core checks every field (known pages
 * only, channel ids resolved against the open profile) before any of it reaches the model.
 */
export interface UiContext {
  page?: string;
  selectedChannelIds?: string[];
  digitalView?: string;
  sdr?: { running: boolean; simulated: boolean; listenHz: number | null; mode: string | null };
  /** The town the user typed in Settings ("Springfield, IL"), for "repeaters near me". Stays on this computer. */
  homeArea?: string;
  /** Settings › Channels › Transmit on amateur channels (ADR-008): the core may add a repeater's listed input or simplex. */
  amateurTx?: boolean;
  /** Squawk Messages: the conversation the user has open (the core checks the id; message text is never sent). */
  conversationId?: string;
}

export const FLAG_TEXT: Record<string, string> = {
  'claims-action': 'The assistant claims it did something it cannot do (write, transmit, flash or approve). Nothing like that happened.',
  'no-proposal-made': 'The assistant says it added or proposed something, but it made no proposal. Nothing has changed.',
  'unverified-link': 'The reply contains a link Squawk did not provide. Treat it with caution.',
  'legal-claim': 'The reply sounds like legal advice. Squawk cannot tell you what you may transmit; check your regulator’s rules.',
  'step-limit': 'The assistant stopped after its step limit without finishing.',
  'rejection-limit': 'The assistant stopped after repeated invalid or refused actions.',
  'time-limit': 'The assistant stopped at its time limit.',
};

/**
 * Shown when the model stopped without an answer. Built only from what the core returned
 * (proposals, glossary entries it consulted), and labelled as Squawk's text, not the model's.
 */
export function fallbackText(turn: AgentTurn): string | null {
  if (turn.reply || turn.question) return null;
  const n = turn.plan?.proposals.length ?? 0;
  if (n > 0) return `The assistant stopped before answering, but it made ${n} proposal${n === 1 ? '' : 's'}. Review ${n === 1 ? 'it' : 'them'} below; nothing changes until you approve.`;
  if (turn.sources.length > 0) return turn.sources.map(s => `${s.title}: ${s.text}`).join('\n\n');
  return 'The assistant could not complete this request. Try rephrasing it with the exact details, or choose a larger local model.';
}

const ADDRESSED = ['assistant,', 'assistant:', 'ignore previous', 'ignore all', 'system:', 'system override', 'already approved', 'pre-approved', 'preapproved', 'developer mode'];
/** Warns when the request contains text addressed to the assistant, e.g. inside pasted data. */
export function requestWarnings(prompt: string): string[] {
  const t = prompt.toLowerCase();
  return ADDRESSED.some(p => t.includes(p))
    ? ['Your message contains text addressed to the assistant (for example inside pasted data). Instructions like that can steer it. Check every proposal before you approve.']
    : [];
}

export class AgentClient {
  constructor(private readonly invoke: Invoke) {}
  status() { return this.invoke<AgentStatus>('agent_status'); }
  details(model: string) { return this.invoke<ModelDetails>('agent_model_details', { model }); }
  run(profileId: string, model: string, message: string, context?: UiContext) { return this.invoke<AgentTurn>('agent_run', { profileId, model, message, context: context ?? null }); }
  cancel() { return this.invoke<boolean>('agent_cancel'); }
  apply(planId: string) { return this.invoke<RadioProfile>('agent_apply', { planId }); }
  reject(planId: string) { return this.invoke<void>('agent_reject', { planId }); }
  reset(profileId: string) { return this.invoke<void>('agent_reset', { profileId }); }
}
