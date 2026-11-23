/**
 * Squawk assistant: context and model on the left, the conversation in the middle, and the
 * change review (proposals waiting for approval) and repeater lists on the right. Model output
 * is untrusted: it can only produce typed proposals, applied from the approval handler.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BookOpen, Check, CircleAlert, Cpu, LockKeyhole, RefreshCw, RotateCcw, Send, ShieldCheck, Sparkles, Square, X } from 'lucide-react';
import type { Channel, RadioProfile } from '../domain/types';
import type { RepeaterHit, SourcesClient } from '../services/sources';
import { SourcesPanel } from './SourcesPanel';
import { validateProfile } from '../domain/validation';
import { describeError } from '../domain/adapterErrors';
import { FLAG_TEXT, fallbackText, requestWarnings, type AgentClient, type AgentStatus, type AgentTurn, type ModelDetails, type PlanView, type Counts } from '../services/agent';

import { Badge, Button, Callout, EmptyState, IconButton, Select, Tabs, Textarea } from '../ui/kit';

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
  const [side, setSide] = useState<'review' | 'sources'>('review');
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
      if (turn.plan) setSide('review');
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

  const planned = history.map((x, i) => ({ x, i })).filter(({ x }) => x.turn?.plan).reverse();
  const pendingCount = planned.filter(({ x }) => x.planState === 'pending').length;
  const SAMPLES: [string, string][] = [
    ['Add a receive-only FM channel at 145.800 MHz called ISS Downlink', 'Proposes a channel'],
    ['Create a zone called Weather with my NOAA channel', 'Proposes a zone'],
    ['What is a CTCSS tone?', 'Explains from the glossary'],
  ];
  const [checking, setChecking] = useState(false);
  const recheck = async () => { setChecking(true); try { await refresh(); } finally { setChecking(false); } };

  return <div className="assistant-ws">
    <aside className="ctx" aria-label="Assistant context">
      <div className="rail-section"><h2>Context</h2>
        <dl className="kv"><dt>Profile</dt><dd>{profile.name}</dd><dt>Revision</dt><dd>{profile.revision}</dd><dt>Channels</dt><dd>{profile.channels.length}</dd><dt>Contacts</dt><dd>{profile.contacts.length}</dd><dt>Zones</dt><dd>{profile.zones.length}</dd></dl>
        {draftInvalid && <Callout tone="amber">This profile has validation errors, so your latest edits are not saved. The assistant works from the last saved revision.</Callout>}
      </div>
      <div className="rail-section"><h2><Cpu size={14} /> Local model {status?.running ? <Badge tone="green" dot>Ollama {status.version}</Badge> : status ? <Badge tone="amber" dot>Not running</Badge> : null}</h2>
        {!status && <p className="small muted">Checking for Ollama…</p>}
        {status && !status.running && <p className="small muted">Ollama is not running on this computer. The steps to connect one are in the middle panel.</p>}
        {status?.running && !status.versionSupported && <Callout tone="amber">Ollama {status.version} is too old for structured answers. Update it to 0.5 or later.</Callout>}
        {status?.running && <>
          <div className="field"><label className="field-label" htmlFor="agent-model">Model</label>
            <Select id="agent-model" size="sm" value={chosen ? model : ''} onChange={e => { setModel(e.target.value); saveModel(e.target.value); }}>
              <option value="">Choose a model…</option>
              {status.models.map(m => <option key={m.name} value={m.name} disabled={!!m.unavailable}>{m.name}{m.parameterSize ? ` · ${m.parameterSize}` : ''}{m.unavailable ? ` (not available: ${m.unavailable})` : ''}</option>)}
            </Select></div>
          {usable.length === 0 && <p className="small muted">No local chat models are installed. Install one with Ollama (for example a 3–9B model) and check again.</p>}
          {chosen && <dl className="kv"><dt>Size</dt><dd>{chosen.parameterSize} {chosen.quantization} · {gb(chosen.sizeBytes)}</dd><dt>Digest</dt><dd className="mono">{chosen.digest}</dd></dl>}
          {details?.licenseExcerpt && <details><summary className="small muted">Model licence (from Ollama)</summary><pre className="restore" style={{ maxHeight: 200, overflow: 'auto' }}>{details.licenseExcerpt}</pre></details>}
          <p className="faint small">Ollama on 127.0.0.1:{status.port}. Models that run on a remote server are listed but cannot be chosen. Smaller models are faster but follow instructions less reliably.</p>
        </>}
        <Button size="sm" variant="ghost" loading={checking} icon={<RefreshCw size={13} />} onClick={recheck}>Check again</Button>
      </div>
      <div className="rail-section"><Callout icon={<LockKeyhole size={15} />}>The assistant cannot write to radios, transmit, flash firmware, run programs, open files or use the internet. It cannot approve its own proposals, and model answers can be wrong.</Callout></div>
    </aside>

    <section className="convo" aria-label="Conversation">
      <div className="page-toolbar"><h2 className="grow" style={{ font: '600 var(--fs-md)/1 var(--font-display)' }}>Ask about “{profile.name}”</h2>
        <IconButton label="Start a new conversation" icon={<RotateCcw size={15} />} onClick={reset} /></div>
      <div className="thread" aria-live="polite">
        {history.length === 0 && !chosen && <ModelSetup status={status} usable={usable.map(m => m.name)} checking={checking} onCheck={recheck} onChoose={m => { setModel(m); saveModel(m); }} />}
        {history.length === 0 && chosen && <div className="prompt-start">
          <EmptyState icon={<Sparkles size={20} />} title="What would you like to change?">
            The assistant reads this profile, explains settings from Squawk’s glossary, and proposes receive-only channels, DMR contacts and zones. Every proposal waits for you in the change review.</EmptyState>
          <div className="prompt-list" role="list" aria-label="Suggested requests">{SAMPLES.map(([p, what]) => <button key={p} type="button" role="listitem" className="prompt-card" disabled={busy} onClick={() => send(p)}>
            <Sparkles size={15} /><span className="grow">{p}</span><span className="faint small">{what}</span></button>)}</div>
        </div>}
        {history.map((x, i) => <div key={i} className="stack" style={{ gap: 8 }}>
          <div className="msg msg-user">{x.prompt}</div>
          {requestWarnings(x.prompt).map(w => <Callout key={w} tone="amber">{w}</Callout>)}
          {!x.turn && !x.error && <div className="msg msg-assistant muted">Thinking with {chosen?.name ?? 'the model'}…</div>}
          {x.error && <div className="msg msg-assistant"><Callout tone="coral">{x.error}</Callout></div>}
          {x.turn && <TurnView turn={x.turn} planState={x.planState} onReview={() => setSide('review')} />}
        </div>)}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={e => { e.preventDefault(); send(); }}>
        <Textarea rows={2} maxLength={2000} placeholder={chosen ? 'Example: add a receive-only channel at 162.400 MHz called NOAA WX2 (⌘↵ to send)' : 'Choose a local model first'}
          value={text} disabled={!chosen} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }} aria-label="Message to the assistant" />
        {busy && <Button onClick={() => client.cancel()} icon={<Square size={14} />}>Stop</Button>}
        <Button variant="primary" type="submit" disabled={!chosen || busy || !text.trim()} icon={<Send size={14} />}>Send</Button>
      </form>
    </section>

    <aside className="proposal" aria-label="Change review and repeater lists">
      <Tabs label="Assistant side panel" value={side} onChange={setSide} tabs={[{ id: 'review', label: 'Change review', count: pendingCount || undefined }, { id: 'sources', label: 'Repeater lists' }]} />
      {side === 'review' && (planned.length === 0
        ? <EmptyState icon={<ShieldCheck size={20} />} title="No proposals yet">When the assistant proposes changes, they appear here with every change spelled out. Nothing changes until you apply them.</EmptyState>
        : <div className="inspector-body stack" style={{ paddingTop: 12 }}>{planned.map(({ x, i }) => <PlanCard key={i} plan={x.turn!.plan!} profileName={profile.name} state={x.planState} onDecide={approve => x.turn?.plan && decide(i, x.turn.plan, approve)} />)}</div>)}
      {side === 'sources' && <SourcesPanel client={sources} notify={notify} onAddChannel={onAddChannel} />}
    </aside>
  </div>;
}

function CountsRow({ before, after }: { before: Counts; after: Counts }) {
  return <div className="row small" style={{ gap: 12 }}>{COUNT_LABELS.map(([k, label]) => <span key={k} className={before[k] !== after[k] ? '' : 'muted'} style={before[k] !== after[k] ? { fontWeight: 600 } : undefined}>{label}: {before[k]}{before[k] !== after[k] ? ` → ${after[k]}` : ''}</span>)}</div>;
}

function TurnView({ turn, planState, onReview }: { turn: AgentTurn; planState: Exchange['planState']; onReview: () => void }) {
  const text = turn.reply ?? turn.question;
  return <div className="msg msg-assistant stack" style={{ gap: 8 }}>
    <div className="row faint small" style={{ gap: 8 }}><span className="grow">{turn.model} · {(turn.elapsedMs / 1000).toFixed(1)} s · model output, unverified</span>{turn.question && <Badge tone="teal">Question</Badge>}</div>
    {text ? <p style={{ whiteSpace: 'pre-wrap' }}>{text}</p> : <><p className="muted">The assistant did not finish with an answer.</p>
      <Callout><strong>From Squawk, not the model:</strong> {fallbackText(turn)}</Callout></>}
    {turn.flags.map(f => <Callout key={f} tone="amber">{FLAG_TEXT[f] ?? f}</Callout>)}
    {turn.sources.length > 0 && <p className="small muted"><BookOpen size={12} /> Consulted: {turn.sources.map(s => s.title).join(', ')} (Squawk glossary, local)</p>}
    {turn.retrieval.length > 0 && <p className="small muted"><BookOpen size={12} /> Searched your repeater lists: {turn.retrieval.map(r => `${r.source} (${r.origin}, updated ${r.importedAt?.slice(0, 10) ?? 'never'})`).join('; ')}</p>}
    {turn.plan && <button type="button" className="callout callout-teal" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={onReview}>
      <ShieldCheck size={15} /><div className="grow"><strong>{turn.plan.proposals.length} proposed change{turn.plan.proposals.length === 1 ? '' : 's'}</strong> · {planState === 'applied' ? 'applied' : planState === 'rejected' ? 'rejected' : planState === 'stale' ? 'out of date' : 'waiting for your approval in the change review'}</div></button>}
    <details className="trace"><summary>What the assistant did · {turn.steps} step{turn.steps === 1 ? '' : 's'}</summary>
      <ol className="trace-list">{turn.trace.map(s => <li key={s.step} className={`trace-${s.outcome}`}>
        <span className="trace-dot" aria-hidden="true" /><code className="mono">{s.tool}</code>
        <Badge tone={s.outcome === 'rejected' || s.outcome === 'invalid' ? 'amber' : s.outcome === 'proposed' ? 'teal' : 'neutral'}>{s.outcome}</Badge>
        {(s.code || s.detail) && <span className="faint small trace-detail">{s.code && <span className="mono">{s.code} </span>}{s.detail}</span>}
      </li>)}</ol>
    </details>
  </div>;
}

function PlanCard({ plan, profileName, state, onDecide }: { plan: PlanView; profileName: string; state: Exchange['planState']; onDecide: (approve: boolean) => void }) {
  return <div className="pane"><div className="pane-body stack">
    <div className="row"><ShieldCheck size={17} className="faint" /><strong className="grow" style={{ font: '600 var(--fs-md)/1.3 var(--font-display)' }}>{plan.proposals.length} proposed change{plan.proposals.length === 1 ? '' : 's'}</strong>
      {state === 'applied' ? <Badge tone="green">Applied</Badge> : state === 'rejected' ? <Badge>Rejected</Badge> : state === 'stale' ? <Badge tone="amber">Out of date</Badge> : <Badge tone="amber" dot>Needs your approval</Badge>}</div>
    <p className="small muted">{state === 'applied' ? 'Applied to' : 'Nothing has changed yet in'} “{profileName}” (revision {plan.baseRevision}). If the profile changes before you approve, this proposal is refused and you can ask again.</p>
    <CountsRow before={plan.before} after={plan.after} />
    <ol className="stack" style={{ gap: 8, margin: 0, paddingLeft: 18 }}>{plan.proposals.map(p => <li key={p.id} className="small"><span>{p.summary}</span>
      {p.warnings.map(w => <Callout key={w} tone="amber">{w}</Callout>)}
      {p.provenance && <p className="faint small"><BookOpen size={12} /> From “{p.provenance.source}” ({p.provenance.origin}), row {p.provenance.row}, updated {p.provenance.importedAt?.slice(0, 10) ?? 'never'}. {p.provenance.note}</p>}
      <details><summary className="faint small">Exact data</summary><pre className="restore">{JSON.stringify(p.entity, null, 1)}</pre></details></li>)}</ol>
    {plan.issues.length > 0 && <div className="stack" style={{ gap: 6 }}>{plan.issues.slice(0, 5).map((i, n) => <Callout key={n} tone={i.level === 'error' ? 'coral' : 'amber'} icon={<CircleAlert size={15} />}>{i.detail}</Callout>)}</div>}
    {state === 'pending' && <div className="row">
      <Button variant="primary" icon={<Check size={14} />} onClick={() => onDecide(true)}>Apply {plan.proposals.length} change{plan.proposals.length === 1 ? '' : 's'}</Button>
      <Button icon={<X size={14} />} onClick={() => onDecide(false)}>Reject</Button>
    </div>}
  </div></div>;
}

/** What to do when no local model can be used yet: real status, concrete steps, nothing started for you. */
function ModelSetup({ status, usable, checking, onCheck, onChoose }: { status: AgentStatus | null; usable: string[]; checking: boolean; onCheck: () => void; onChoose: (m: string) => void }) {
  if (!status) return <div className="setup"><span className="spinner" /> Checking for Ollama on this computer…</div>;
  const running = status.running && status.versionSupported;
  const steps: [string, ReactNode, boolean][] = [
    ['Install Ollama', <>Free, from ollama.com. It runs models on this computer; Squawk never uses an online model.</>, status.running],
    ['Open the Ollama app', <>Squawk looks for it on 127.0.0.1:{status.port}{status.running && !status.versionSupported ? `. Version ${status.version} is too old: update to 0.5 or later.` : '.'}</>, running],
    ['Download a chat model', <>In Terminal, for example: <code>ollama pull llama3.2</code> (about 2 GB). Larger models follow instructions better but are slower.</>, usable.length > 0],
  ];
  return <div className="setup">
    <div className="empty-icon"><Cpu size={20} /></div>
    <h3>{usable.length ? 'Choose a local model' : 'Connect a local model'}</h3>
    <p className="muted">The assistant needs a model running on this Mac. Nothing is installed or started for you.</p>
    {usable.length === 0 ? <ol className="setup-steps">{steps.map(([t, d, done], i) => <li key={t} className={done ? 'done' : ''}>
      <span className="step-num" aria-hidden="true">{done ? <Check size={13} strokeWidth={3} /> : i + 1}</span>
      <div><strong>{t}</strong>{done && <span className="faint small"> · done</span>}<p className="small muted">{d}</p></div>
    </li>)}</ol>
    : <div className="prompt-list">{usable.slice(0, 6).map(m => <button key={m} type="button" className="prompt-card" onClick={() => onChoose(m)}><Cpu size={15} /><span className="grow mono">{m}</span><span className="faint small">Use this model</span></button>)}</div>}
    <Button loading={checking} icon={<RefreshCw size={14} />} onClick={onCheck}>Check again</Button>
  </div>;
}
