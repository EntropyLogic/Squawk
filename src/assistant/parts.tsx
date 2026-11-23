/**
 * Views shared by the Assistant workspace and the floating parrot panel: one assistant turn,
 * one proposal plan, and the model setup state. They only display what the core returned;
 * applying a plan goes through the session's `decide` handler.
 */
import type { ReactNode } from 'react';
import { Activity, BookOpen, Check, CircleAlert, Cpu, PenLine, RefreshCw, ShieldCheck, Users, X } from 'lucide-react';
import { FLAG_TEXT, fallbackText, type AgentStatus, type AgentTurn, type Counts, type PlanView, type Suggestion } from '../services/agent';
import { Badge, Button, Callout } from '../ui/kit';
import type { PlanState } from './session';

const COUNT_LABELS: [keyof Counts, string][] = [['channels', 'channels'], ['contacts', 'contacts'], ['zones', 'zones']];

export function CountsRow({ before, after }: { before: Counts; after: Counts }) {
  return <div className="row small" style={{ gap: 12, flexWrap: 'wrap' }}>{COUNT_LABELS.map(([k, label]) => <span key={k} className={before[k] !== after[k] ? '' : 'muted'} style={before[k] !== after[k] ? { fontWeight: 600 } : undefined}>{label}: {before[k]}{before[k] !== after[k] ? ` → ${after[k]}` : ''}</span>)}</div>;
}

/** Buttons the assistant offered. Pressing one is the user's action; the model never runs it. */
export function Suggestions({ items, onSuggestion }: { items: Suggestion[]; onSuggestion?: (s: Suggestion) => void }) {
  if (!items.length || !onSuggestion) return null;
  return <div className="stack" style={{ gap: 6 }}>{items.map((s, i) => {
    switch (s.kind) {
      case 'tune': return <Button key={i} size="sm" icon={<Activity size={14} />} onClick={() => onSuggestion(s)}
        title="Opens the Signal lab at this frequency. You start the receiver; it only receives.">Open Signal lab at <span className="mono" data-private>{s.label}</span></Button>;
      case 'draft': return <div key={i} className="suggest-draft">
        <p className="small" data-private>“{s.text}”</p>
        <Button size="sm" icon={<PenLine size={14} />} onClick={() => onSuggestion(s)} title="Opens the conversation with this text in the box. Nothing is sent until you press Send.">Open draft to <span data-private>{s.to}</span></Button>
      </div>;
      case 'group': return <Button key={i} size="sm" icon={<Users size={14} />} onClick={() => onSuggestion(s)}
        title="Opens the new group form filled in. It shows the change to your node and asks before writing anything.">Set up the group <span data-private>“{s.name}”</span> ({s.privacy})</Button>;
    }
  })}</div>;
}

export function TurnView({ turn, planState, onReview, onSuggestion, plan }: {
  turn: AgentTurn; planState: PlanState; onReview?: () => void; onSuggestion?: (s: Suggestion) => void;
  /** The plan card, when this view shows proposals inline (the floating panel). */
  plan?: ReactNode;
}) {
  const text = turn.reply ?? turn.question;
  return <div className="turn stack" style={{ gap: 8 }}>
    {text ? <p style={{ whiteSpace: 'pre-wrap' }}>{text}</p> : <><p className="muted">The assistant did not finish with an answer.</p>
      <Callout><strong>From Squawk, not the model:</strong> {fallbackText(turn)}</Callout></>}
    {turn.question && <Badge tone="teal">Needs your answer</Badge>}
    {turn.flags.map(f => <Callout key={f} tone="amber">{FLAG_TEXT[f] ?? f}</Callout>)}
    {turn.sources.length > 0 && <p className="small muted"><BookOpen size={12} /> Consulted: {turn.sources.map(s => s.title).join(', ')} (Squawk glossary, local)</p>}
    {turn.retrieval.length > 0 && <p className="small muted"><BookOpen size={12} /> Searched your repeater lists: {turn.retrieval.map(r => `${r.source} (${r.origin}, updated ${r.importedAt?.slice(0, 10) ?? 'never'})`).join('; ')}</p>}
    <Suggestions items={turn.suggestions ?? []} onSuggestion={onSuggestion} />
    {turn.plan && (plan ?? (onReview && <button type="button" className="callout callout-teal" style={{ textAlign: 'left', cursor: 'pointer' }} onClick={onReview}>
      <ShieldCheck size={15} /><div className="grow"><strong>{turn.plan.proposals.length} proposed change{turn.plan.proposals.length === 1 ? '' : 's'}</strong> · {planState === 'applied' ? 'applied' : planState === 'rejected' ? 'rejected' : planState === 'stale' ? 'out of date' : 'waiting for your approval in the change review'}</div></button>))}
    <details className="trace"><summary>What the assistant did · {turn.steps} step{turn.steps === 1 ? '' : 's'} · {(turn.elapsedMs / 1000).toFixed(1)} s</summary>
      <ol className="trace-list">{turn.trace.map(s => <li key={s.step} className={`trace-${s.outcome}`}>
        <span className="trace-dot" aria-hidden="true" /><code className="mono">{s.tool}</code>
        <Badge tone={s.outcome === 'rejected' || s.outcome === 'invalid' ? 'amber' : s.outcome === 'proposed' ? 'teal' : 'neutral'}>{s.outcome}</Badge>
        {(s.code || s.detail) && <span className="faint small trace-detail">{s.code && <span className="mono">{s.code} </span>}{s.detail}</span>}
      </li>)}</ol>
      <p className="faint small" style={{ marginTop: 6 }}>{turn.model} on this computer · model output, unverified</p>
    </details>
  </div>;
}

/** One reviewable plan: what changes, before and after, with Apply and Reject. */
export function PlanCard({ plan, profileName, state, onDecide }: { plan: PlanView; profileName: string; state: PlanState; onDecide: (approve: boolean) => void }) {
  return <div className="pane plan-card"><div className="pane-body stack">
    <div className="row"><ShieldCheck size={17} className="faint" /><strong className="grow" style={{ font: '600 var(--fs-md)/1.3 var(--font-display)' }}>{plan.proposals.length} proposed change{plan.proposals.length === 1 ? '' : 's'}</strong>
      {state === 'applied' ? <Badge tone="green">Applied</Badge> : state === 'rejected' ? <Badge>Rejected</Badge> : state === 'stale' ? <Badge tone="amber">Out of date</Badge> : <Badge tone="amber" dot>Needs your approval</Badge>}</div>
    <p className="small muted">{state === 'applied' ? <>Applied to “{profileName}” as a new revision; revision {plan.baseRevision} is kept and can be restored.</>
      : state === 'rejected' ? <>Rejected. Nothing changed in “{profileName}”.</>
      : <>Nothing has changed yet in “{profileName}” (revision {plan.baseRevision}). If the profile changes before you approve, this proposal is refused and you can ask again.</>}</p>
    <CountsRow before={plan.before} after={plan.after} />
    <ol className="change-list">{plan.proposals.map(p => <li key={p.id}>
      <span className="change-tag">{p.kind === 'add-channel' ? 'New channel' : p.kind === 'add-contact' ? 'New contact' : 'New zone'}</span>
      <span>{p.summary}</span>
      {p.warnings.map(w => <Callout key={w} tone="amber">{w}</Callout>)}
      {p.provenance && <p className="faint small"><BookOpen size={12} /> {p.provenance.kind === 'reference'
        ? <>From Squawk’s reference list ({p.provenance.origin}). {p.provenance.note}</>
        : <>From “{p.provenance.source}” ({p.provenance.origin}), row {p.provenance.row}, updated {p.provenance.importedAt?.slice(0, 10) ?? 'never'}. {p.provenance.note}</>}</p>}
      <details><summary className="faint small">Exact data that would be added</summary><pre className="restore">{JSON.stringify(p.entity, null, 1)}</pre></details></li>)}</ol>
    {plan.issues.length > 0 && <div className="stack" style={{ gap: 6 }}>{plan.issues.slice(0, 5).map((i, n) => <Callout key={n} tone={i.level === 'error' ? 'coral' : 'amber'} icon={<CircleAlert size={15} />}>{i.detail}</Callout>)}</div>}
    {state === 'pending' && <div className="row" style={{ flexWrap: 'wrap' }}>
      <Button variant="primary" icon={<Check size={14} />} onClick={() => onDecide(true)}>Apply {plan.proposals.length} change{plan.proposals.length === 1 ? '' : 's'}</Button>
      <Button icon={<X size={14} />} onClick={() => onDecide(false)}>Reject</Button>
    </div>}
  </div></div>;
}

/** What to do when no local model can be used yet: real status, concrete steps, nothing started for you. */
export function ModelSetup({ status, usable, checking, onCheck, onChoose, compact }: {
  status: AgentStatus | null; usable: string[]; checking: boolean; onCheck: () => void; onChoose: (m: string) => void; compact?: boolean;
}) {
  if (!status) return <div className="setup"><span className="spinner" /> Checking for Ollama on this computer…</div>;
  const running = status.running && status.versionSupported;
  const steps: [string, ReactNode, boolean][] = [
    ['Install Ollama', <>Free, from ollama.com. It runs models on this computer; Squawk never uses an online model.</>, status.running],
    ['Open the Ollama app', <>Squawk looks for it on 127.0.0.1:{status.port}{status.running && !status.versionSupported ? `. Version ${status.version} is too old: update to 0.5 or later.` : '.'}</>, running],
    ['Download a chat model', <>In Terminal, for example: <code>ollama pull llama3.2</code> (about 2 GB). Larger models follow instructions better but are slower.</>, usable.length > 0],
  ];
  return <div className={compact ? 'setup setup-compact' : 'setup'}>
    {!compact && <div className="empty-icon"><Cpu size={20} /></div>}
    <h3>{usable.length ? 'Choose a local model' : status.running ? 'Download a model' : 'Ollama isn’t running'}</h3>
    <p className="muted">{usable.length ? 'Pick the model that answers. It runs on this computer.' : 'Squawk’s assistant needs a model running on this computer. Nothing is installed or started for you.'}</p>
    {usable.length === 0 ? <ol className="setup-steps">{steps.map(([t, d, done], i) => <li key={t} className={done ? 'done' : ''}>
      <span className="step-num" aria-hidden="true">{done ? <Check size={13} strokeWidth={3} /> : i + 1}</span>
      <div><strong>{t}</strong>{done && <span className="faint small"> · done</span>}<p className="small muted">{d}</p></div>
    </li>)}</ol>
    : <div className="prompt-list">{usable.slice(0, 6).map(m => <button key={m} type="button" className="prompt-card" onClick={() => onChoose(m)}><Cpu size={15} /><span className="grow mono">{m}</span><span className="faint small">Use</span></button>)}</div>}
    <Button loading={checking} icon={<RefreshCw size={14} />} onClick={onCheck}>Check connection</Button>
  </div>;
}
