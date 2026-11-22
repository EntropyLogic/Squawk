import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BookOpen, Check, CircleAlert, Cpu, LockKeyhole, RefreshCw, RotateCcw, Send, ShieldCheck, Sparkles, Square, X } from 'lucide-react';
import type { Channel, RadioProfile } from '../domain/types';
import type { RepeaterHit, SourcesClient } from '../services/sources';
import { SourcesPanel } from './SourcesPanel';
import { validateProfile } from '../domain/validation';
import { describeError } from '../domain/adapterErrors';
import { FLAG_TEXT, fallbackText, requestWarnings, type AgentClient, type AgentStatus, type AgentTurn, type ModelDetails, type PlanView, type Counts } from '../services/agent';

type Tone = 'muted' | 'teal' | 'green' | 'amber' | 'red';
const Pill = ({ children, tone = 'muted' }: { children: ReactNode; tone?: Tone }) => <span className={`pill pill-${tone}`}>{children}</span>;
const MODEL_KEY = 'squawk.assistant.model';
const loadModel = () => { try { return localStorage.getItem(MODEL_KEY) ?? ''; } catch { return ''; } };
const saveModel = (m: string) => { try { localStorage.setItem(MODEL_KEY, m); } catch { /* per-viewer convenience only */ } };
const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
const COUNT_LABELS: [keyof Counts, string][] = [['channels', 'channels'], ['contacts', 'contacts'], ['zones', 'zones']];

interface Exchange { prompt: string; turn: AgentTurn | null; error: string | null; planState: 'pending' | 'applied' | 'rejected' | 'stale' | null }

export function AssistantPage({ client, sources, profile, flush, onApplied, onAddChannel, notify }: {
  client: AgentClient; sources: SourcesClient; profile: RadioProfile; flush: () => Promise<void>; onApplied: (p: RadioProfile) => Promise<void>;
  onAddChannel: (c: Channel, from: RepeaterHit) => void; notify: (m: string) => void;
}) {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [model, setModel] = useState(loadModel);
  const [details, setDetails] = useState<ModelDetails | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Exchange[]>([]);
  const end = useRef<HTMLDivElement>(null);
  const usable = status?.models.filter(m => !m.unavailable) ?? [];
  const chosen = usable.find(m => m.name === model);
  const draftInvalid = validateProfile(profile).some(i => i.level === 'error');

  const refresh = useCallback(async () => {
    try { setStatus(await client.status()); } catch (e) { notify(describeError(e)); }
  }, [client, notify]);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    setDetails(null);
    if (!chosen) return;
    client.details(chosen.name).then(setDetails).catch(() => setDetails(null));
  }, [client, chosen]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [history]);
  useEffect(() => { setHistory([]); }, [profile.id]);

  async function send(prompt = text) {
    const message = prompt.trim();
    if (!message || !chosen || busy) return;
    setBusy(true); setText('');
    const index = history.length;
    setHistory(h => [...h, { prompt: message, turn: null, error: null, planState: null }]);
    try {
      await flush(); // the assistant reads the latest SAVED revision
      const turn = await client.run(profile.id, chosen.name, message);
      setHistory(h => h.map((x, i) => i === index ? { ...x, turn, planState: turn.plan ? 'pending' : null } : x));
    } catch (e) {
      setHistory(h => h.map((x, i) => i === index ? { ...x, error: describeError(e) } : x));
    } finally { setBusy(false); }
  }

  async function decide(index: number, plan: PlanView, approve: boolean) {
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
  }

  async function reset() {
    try { await client.reset(profile.id); setHistory([]); } catch (e) { notify(describeError(e)); }
  }

  return <div className="assistant-layout">
    <div className="panel assistant-panel">
      <div className="panel-header"><div><div className="eyebrow">LOCAL MODEL · {profile.name.toUpperCase()}</div><h3>Ask about this profile</h3>
        <p>The assistant can read this profile, explain settings from Squawk’s glossary, and propose receive-only channels, DMR contacts and zones. Every proposal waits for your approval.</p></div>
        <button className="icon-button" onClick={reset} aria-label="Start a new conversation" title="New conversation"><RotateCcw size={17} /></button></div>
      {history.length === 0 && <div className="prompt-presets">{['Add a receive-only FM channel at 145.800 MHz called ISS Downlink', 'Create a zone called Weather with my NOAA channel', 'What is a CTCSS tone?'].map(p =>
        <button key={p} disabled={!chosen || busy} onClick={() => send(p)}><Sparkles size={14} />{p}</button>)}</div>}
      <div className="conversation" aria-live="polite">
        {history.map((x, i) => <div key={i} className="exchange">
          <div className="bubble user">{x.prompt}</div>
          {!x.turn && !x.error && <div className="bubble assistant pending">Thinking with {chosen?.name ?? 'the model'}…</div>}
          {x.error && <div className="bubble assistant error"><CircleAlert size={15} /> {x.error}</div>}
          {requestWarnings(x.prompt).map(w => <div key={w} className="flag request-flag"><CircleAlert size={14} /> {w}</div>)}
          {x.turn && <TurnView turn={x.turn} profileName={profile.name} planState={x.planState} onDecide={approve => x.turn?.plan && decide(i, x.turn.plan, approve)} />}
        </div>)}
        <div ref={end} />
      </div>
      {draftInvalid && <div className="inline-warning"><CircleAlert size={16} /> This profile has validation errors, so your latest edits are not saved. The assistant works from the last saved revision.</div>}
      <form className="prompt-box" onSubmit={e => { e.preventDefault(); send(); }}>
        <textarea rows={3} maxLength={2000} placeholder={chosen ? 'Example: add a receive-only channel at 162.400 MHz called NOAA WX2' : 'Choose a local model first'}
          value={text} disabled={!chosen} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }} aria-label="Message to the assistant" />
        <div className="review-actions">
          {busy && <button type="button" className="secondary" onClick={() => client.cancel()}><Square size={15} /> Stop</button>}
          <button className="primary" type="submit" disabled={!chosen || busy || !text.trim()}><Send size={16} /> Send</button>
        </div>
      </form>
    </div>

    <div className="side-column"><div className="panel review-panel">
      <div className="panel-header"><div><div className="eyebrow">ON THIS COMPUTER ONLY</div><h3>Model</h3></div><Cpu className="muted-icon" size={19} /></div>
      {!status && <p className="microcopy">Checking for Ollama…</p>}
      {status && !status.running && <div className="inline-warning"><CircleAlert size={16} /><span>Ollama is not running on this computer (port {status.port}). Start the Ollama app, then check again. Squawk never uses an online model.</span></div>}
      {status?.running && !status.versionSupported && <div className="inline-warning"><CircleAlert size={16} /> Ollama {status.version} is too old for structured answers. Update it to 0.5 or later.</div>}
      {status?.running && <>
        <label className="confirm-label" htmlFor="agent-model">Local model</label>
        <select id="agent-model" className="table-select model-select" value={chosen ? model : ''} onChange={e => { setModel(e.target.value); saveModel(e.target.value); }}>
          <option value="">Choose a model…</option>
          {status.models.map(m => <option key={m.name} value={m.name} disabled={!!m.unavailable}>{m.name}{m.parameterSize ? ` · ${m.parameterSize}` : ''}{m.unavailable ? ` (not available: ${m.unavailable})` : ''}</option>)}
        </select>
        {usable.length === 0 && <p className="microcopy">No local chat models are installed. Install one with Ollama (for example a 3–9B model) and check again.</p>}
        {chosen && <div className="settings-row"><span>Size</span><strong>{chosen.parameterSize} {chosen.quantization} · {gb(chosen.sizeBytes)}</strong></div>}
        {chosen && <div className="settings-row"><span>Digest</span><strong className="mono">{chosen.digest}</strong></div>}
        {details?.licenseExcerpt && <details className="license"><summary className="microcopy">Model licence (from Ollama)</summary><pre>{details.licenseExcerpt}</pre></details>}
        <p className="microcopy">Ollama {status.version} on 127.0.0.1:{status.port}. Models that run on a remote server are listed but cannot be chosen. Smaller models are faster but follow instructions less reliably.</p>
      </>}
      <button className="subtle-button" onClick={refresh}><RefreshCw size={15} /> Check again</button>
      <div className="agent-policy"><LockKeyhole size={16} /> The assistant cannot write to radios, transmit, flash firmware, run programs, open files or use the internet. It cannot approve its own proposals, and model answers can be wrong.</div>
    </div>
    <SourcesPanel client={sources} notify={notify} onAddChannel={onAddChannel} /></div>
  </div>;
}

function CountsRow({ before, after }: { before: Counts; after: Counts }) {
  return <div className="counts">{COUNT_LABELS.map(([k, label]) => <span key={k} className={before[k] !== after[k] ? 'changed' : ''}>{label}: {before[k]}{before[k] !== after[k] ? ` → ${after[k]}` : ''}</span>)}</div>;
}

function TurnView({ turn, profileName, planState, onDecide }: { turn: AgentTurn; profileName: string; planState: Exchange['planState']; onDecide: (approve: boolean) => void }) {
  const text = turn.reply ?? turn.question;
  return <div className="bubble assistant">
    <div className="bubble-meta"><span>{turn.model} · {(turn.elapsedMs / 1000).toFixed(1)} s · model output, unverified</span>{turn.question && <Pill tone="teal">Question</Pill>}</div>
    {text ? <p className="reply-text">{text}</p> : <><p className="reply-text muted">The assistant did not finish with an answer.</p>
      <div className="fallback"><span className="eyebrow">FROM SQUAWK, NOT THE MODEL</span><p className="reply-text">{fallbackText(turn)}</p></div></>}
    {turn.flags.map(f => <div key={f} className="flag"><CircleAlert size={14} /> {FLAG_TEXT[f] ?? f}</div>)}
    {turn.sources.length > 0 && <div className="sources"><BookOpen size={14} /> Consulted: {turn.sources.map(s => s.title).join(', ')} <span className="microcopy">(Squawk glossary, local)</span></div>}
    {turn.retrieval.length > 0 && <div className="sources"><BookOpen size={14} /> Searched your repeater lists: {turn.retrieval.map(r => `${r.source} (${r.origin}, updated ${r.importedAt?.slice(0, 10) ?? 'never'})`).join('; ')}</div>}
    {turn.plan && <PlanCard plan={turn.plan} profileName={profileName} state={planState} onDecide={onDecide} />}
    <details className="trace"><summary className="microcopy">What the assistant did ({turn.steps} step{turn.steps === 1 ? '' : 's'})</summary>
      <ol>{turn.trace.map(s => <li key={s.step}><span className="mono">{s.tool}</span> <Pill tone={s.outcome === 'rejected' || s.outcome === 'invalid' ? 'amber' : s.outcome === 'proposed' ? 'teal' : 'muted'}>{s.outcome}</Pill>{s.code && <span className="mono microcopy"> {s.code}</span>}{s.detail && <span className="microcopy"> {s.detail}</span>}</li>)}</ol>
    </details>
  </div>;
}

function PlanCard({ plan, profileName, state, onDecide }: { plan: PlanView; profileName: string; state: Exchange['planState']; onDecide: (approve: boolean) => void }) {
  return <div className="plan-card">
    <div className="plan-head"><ShieldCheck size={16} /><strong>{plan.proposals.length} proposed change{plan.proposals.length === 1 ? '' : 's'} · nothing has changed yet</strong>
      {state === 'applied' ? <Pill tone="green">Applied</Pill> : state === 'rejected' ? <Pill>Rejected</Pill> : state === 'stale' ? <Pill tone="amber">Out of date</Pill> : <Pill tone="amber">Needs your approval</Pill>}</div>
    <p className="microcopy">For “{profileName}”, revision {plan.baseRevision}. If the profile changes before you approve, this proposal is refused and you can ask again.</p>
    <CountsRow before={plan.before} after={plan.after} />
    <ol className="proposals">{plan.proposals.map(p => <li key={p.id}><span>{p.summary}</span>
      {p.warnings.map(w => <div key={w} className="flag"><CircleAlert size={14} /> {w}</div>)}
      {p.provenance && <div className="provenance"><BookOpen size={13} /> From “{p.provenance.source}” ({p.provenance.origin}), row {p.provenance.row}, updated {p.provenance.importedAt?.slice(0, 10) ?? 'never'}. {p.provenance.note}</div>}
      <details><summary className="microcopy">Exact data</summary><pre>{JSON.stringify(p.entity, null, 1)}</pre></details></li>)}</ol>
    {plan.issues.length > 0 && <div className="stack">{plan.issues.slice(0, 5).map((i, n) => <div key={n} className="validation-row"><CircleAlert size={14} /><span>{i.detail}</span><Pill tone={i.level === 'error' ? 'red' : 'amber'}>{i.level}</Pill></div>)}</div>}
    {state === 'pending' && <div className="review-actions">
      <button className="primary" onClick={() => onDecide(true)}><Check size={16} /> Apply {plan.proposals.length} change{plan.proposals.length === 1 ? '' : 's'}</button>
      <button className="secondary" onClick={() => onDecide(false)}><X size={16} /> Reject</button>
    </div>}
  </div>;
}
