/**
 * The assistant session shared by the full Assistant workspace and the floating parrot panel.
 * There is one conversation, one model choice and one approval handler for the whole app, so
 * closing the panel or changing page never loses the conversation, and proposals are applied
 * from exactly one place (`decide`). The Rust core runs the model; this file only calls the
 * typed agent client and passes a small, typed description of what the user is looking at.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { RadioProfile } from '../domain/types';
import { validateProfile } from '../domain/validation';
import { describeError } from '../domain/adapterErrors';
import type { AgentClient, AgentStatus, AgentTurn, LocalModel, ModelDetails, PlanView, UiContext } from '../services/agent';

const MODEL_KEY = 'squawk.assistant.model';
const loadModel = () => { try { return localStorage.getItem(MODEL_KEY) ?? ''; } catch { return ''; } };
const saveModel = (m: string) => { try { localStorage.setItem(MODEL_KEY, m); } catch { /* per-viewer convenience only */ } };

export type PlanState = 'pending' | 'applied' | 'rejected' | 'stale' | null;
export interface Exchange { prompt: string; turn: AgentTurn | null; error: string | null; planState: PlanState; startedAt: number }

export interface AssistantSession {
  profile: RadioProfile;
  status: AgentStatus | null;
  checking: boolean;
  /** Asks Ollama on this computer whether it is running (never starts it). */
  recheck: () => Promise<void>;
  model: string;
  setModel: (m: string) => void;
  usable: LocalModel[];
  chosen: LocalModel | undefined;
  details: ModelDetails | null;
  history: Exchange[];
  busy: boolean;
  send: (prompt: string) => Promise<void>;
  decide: (index: number, plan: PlanView, approve: boolean) => Promise<void>;
  reset: () => Promise<void>;
  cancel: () => void;
  /** The profile has validation errors, so the latest edits are not saved yet. */
  draftInvalid: boolean;
  /** What the next request will tell the model about the user's view. */
  context: () => UiContext;
}

const Ctx = createContext<AssistantSession | null>(null);
/** Null in the browser preview, which has no local model. */
export const useAssistant = () => useContext(Ctx);

export function AssistantProvider({ client, profile, flush, onApplied, notify, context, children }: {
  client: AgentClient | null; profile: RadioProfile; flush: () => Promise<void>; onApplied: (p: RadioProfile) => Promise<void>;
  notify: (m: string) => void; context: () => UiContext; children: ReactNode;
}) {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [model, setModelState] = useState(loadModel);
  const [details, setDetails] = useState<ModelDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Exchange[]>([]);
  const historyRef = useRef(history);
  historyRef.current = history;
  const usable = useMemo(() => status?.models.filter(m => !m.unavailable) ?? [], [status]);
  const chosen = usable.find(m => m.name === model);
  const draftInvalid = useMemo(() => validateProfile(profile).some(i => i.level === 'error'), [profile]);

  const recheck = useCallback(async () => {
    if (!client) return;
    setChecking(true);
    try { setStatus(await client.status()); } catch (e) { notify(describeError(e)); } finally { setChecking(false); }
  }, [client, notify]);
  useEffect(() => { void recheck(); }, [recheck]);
  useEffect(() => {
    setDetails(null);
    if (!client || !chosen) return;
    client.details(chosen.name).then(setDetails).catch(() => setDetails(null));
  }, [client, chosen]);
  // The conversation belongs to the open profile (the core keeps its history per profile too).
  useEffect(() => { setHistory([]); }, [profile.id]);

  const setModel = useCallback((m: string) => { setModelState(m); saveModel(m); }, []);

  const send = useCallback(async (prompt: string) => {
    const message = prompt.trim();
    if (!client || !message || !chosen || busy) return;
    setBusy(true);
    const index = historyRef.current.length;
    setHistory(h => [...h, { prompt: message, turn: null, error: null, planState: null, startedAt: Date.now() }]);
    try {
      await flush(); // the assistant reads the latest SAVED revision
      const turn = await client.run(profile.id, chosen.name, message, context());
      setHistory(h => h.map((x, i) => i === index ? { ...x, turn, planState: turn.plan ? 'pending' : null } : x));
    } catch (e) {
      setHistory(h => h.map((x, i) => i === index ? { ...x, error: describeError(e) } : x));
    } finally { setBusy(false); }
  }, [client, chosen, busy, flush, profile.id, context]);

  /** The only place a proposal is applied: the user pressed Apply (or Reject) on it. */
  const decide = useCallback(async (index: number, plan: PlanView, approve: boolean) => {
    if (!client) return;
    try {
      if (!approve) { await client.reject(plan.id); setHistory(h => h.map((x, i) => i === index ? { ...x, planState: 'rejected' } : x)); return; }
      await flush();
      const next = await client.apply(plan.id);
      setHistory(h => h.map((x, i) => i === index ? { ...x, planState: 'applied' } : x));
      await onApplied(next);
      notify(`Applied ${plan.proposals.length} approved change${plan.proposals.length === 1 ? '' : 's'} to “${next.name}” as revision ${next.revision}. The previous revision is kept.`);
    } catch (e) {
      const stale = (e as { code?: string } | null)?.code === 'STALE_PLAN';
      if (stale) setHistory(h => h.map((x, i) => i === index ? { ...x, planState: 'stale' } : x));
      notify(`${stale ? 'Not applied' : 'Could not apply'}: ${describeError(e)}`);
    }
  }, [client, flush, onApplied, notify]);

  const reset = useCallback(async () => {
    if (!client) return;
    try { await client.reset(profile.id); setHistory([]); } catch (e) { notify(describeError(e)); }
  }, [client, profile.id, notify]);

  const cancel = useCallback(() => { void client?.cancel(); }, [client]);

  const value = useMemo<AssistantSession | null>(() => client ? {
    profile, status, checking, recheck, model, setModel, usable, chosen, details, history, busy, send, decide, reset, cancel, draftInvalid, context,
  } : null, [client, profile, status, checking, recheck, model, setModel, usable, chosen, details, history, busy, send, decide, reset, cancel, draftInvalid, context]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
