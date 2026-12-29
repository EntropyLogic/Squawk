/**
 * Squawk assistant workspace: context and model on the left, the conversation in the middle,
 * and the change review (proposals waiting for approval) and repeater lists on the right. It
 * shows the same session as the floating parrot panel (session.tsx); model output is untrusted
 * and can only produce typed proposals, applied from the session's approval handler.
 */
import { useEffect, useRef, useState } from 'react';
import { Cpu, LockKeyhole, RefreshCw, RotateCcw, Send, ShieldCheck, Sparkles, Square } from 'lucide-react';
import type { Channel } from '../domain/types';
import type { RepeaterHit, SourcesClient } from '../services/sources';
import { SourcesPanel } from './SourcesPanel';
import { requestWarnings, type Suggestion } from '../services/agent';
import { Badge, Button, Callout, EmptyState, IconButton, Select, Tabs, Textarea } from '../ui/kit';
import type { AssistantSession } from './session';
import { ModelSetup, PlanCard, TurnView } from './parts';

const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;

export function AssistantPage({ session, sources, onAddChannel, notify, onSuggestion, onSourcesChanged, sourcesRevision }: {
  session: AssistantSession; sources: SourcesClient; onAddChannel: (c: Channel, from: RepeaterHit) => void; notify: (m: string) => void; onSuggestion: (s: Suggestion) => void;
  onSourcesChanged?: (count: number) => void; sourcesRevision?: number;
}) {
  const { profile, status, checking, recheck, model, setModel, usable, chosen, details, history, busy, send: sendTo, decide, reset, cancel, draftInvalid } = session;
  const [text, setText] = useState('');
  const [side, setSide] = useState<'review' | 'sources'>('review');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [history]);
  const lastHasPlan = !!history[history.length - 1]?.turn?.plan;
  useEffect(() => { if (lastHasPlan) setSide('review'); }, [lastHasPlan]);
  const send = (prompt = text) => { if (!prompt.trim()) return; setText(''); void sendTo(prompt); };

  const planned = history.map((x, i) => ({ x, i })).filter(({ x }) => x.turn?.plan).reverse();
  const pendingCount = planned.filter(({ x }) => x.planState === 'pending').length;
  const SAMPLES: [string, string][] = [
    ['Add a receive-only FM channel at 145.800 MHz called ISS Downlink', 'Proposes a channel'],
    ['Create a zone called Weather with my NOAA channel', 'Proposes a zone'],
    ['What is a CTCSS tone?', 'Explains from the glossary'],
  ];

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
            <Select id="agent-model" size="sm" value={chosen ? model : ''} onChange={e => setModel(e.target.value)}>
              <option value="">Choose a model…</option>
              {status.models.map(m => <option key={m.name} value={m.name} disabled={!!m.unavailable}>{m.name}{m.parameterSize ? ` · ${m.parameterSize}` : ''}{m.unavailable ? ` (not available: ${m.unavailable})` : ''}</option>)}
            </Select></div>
          {usable.length === 0 && <p className="small muted">No local chat models are installed. Install one with Ollama (for example a 3–9B model) and check again.</p>}
          {chosen && <dl className="kv"><dt>Size</dt><dd>{chosen.parameterSize} {chosen.quantization} · {gb(chosen.sizeBytes)}</dd><dt>Digest</dt><dd className="mono">{chosen.digest}</dd></dl>}
          {details?.licenseExcerpt && <details><summary className="small muted">Model licence (from Ollama)</summary><pre className="restore" style={{ maxHeight: 200, overflow: 'auto' }}>{details.licenseExcerpt}</pre></details>}
          <p className="faint small">Ollama on 127.0.0.1:{status.port}. Models that run on a remote server are listed but cannot be chosen. Smaller models are faster but follow instructions less reliably.</p>
        </>}
        <Button size="sm" variant="ghost" loading={checking} icon={<RefreshCw size={13} />} onClick={() => void recheck()}>Check again</Button>
      </div>
      <div className="rail-section"><Callout icon={<LockKeyhole size={15} />}>The assistant cannot write to radios, transmit, flash firmware, run programs, open files or use the internet. It cannot approve its own proposals, and model answers can be wrong.</Callout></div>
    </aside>

    <section className="convo" aria-label="Conversation">
      <div className="page-toolbar"><h2 className="grow" style={{ font: '600 var(--fs-md)/1 var(--font-display)' }}>Ask about “{profile.name}”</h2>
        <IconButton label="Start a new conversation" icon={<RotateCcw size={15} />} onClick={() => void reset()} /></div>
      <div className="thread" aria-live="polite">
        {history.length === 0 && !chosen && <ModelSetup status={status} usable={usable.map(m => m.name)} checking={checking} onCheck={() => void recheck()} onChoose={setModel} />}
        {history.length === 0 && chosen && <div className="prompt-start">
          <EmptyState icon={<Sparkles size={20} />} title="What would you like to change?">
            The assistant reads this profile, explains settings from Squawk’s glossary, and proposes receive-only channels, DMR contacts and zones. Every proposal waits for you in the change review.</EmptyState>
          <div className="prompt-list" role="list" aria-label="Suggested requests">{SAMPLES.map(([p, what]) => <button key={p} type="button" role="listitem" className="prompt-card" disabled={busy} onClick={() => send(p)}>
            <Sparkles size={15} /><span className="grow">{p}</span><span className="faint small">{what}</span></button>)}</div>
        </div>}
        {history.map((x, i) => <div key={i} className="stack" style={{ gap: 8 }}>
          <div className="msg msg-user">{x.prompt}</div>
          {requestWarnings(x.prompt).map(w => <Callout key={w} tone="amber">{w}</Callout>)}
          {!x.turn && !x.error && <div className="msg msg-assistant muted"><span className="spinner" /> Thinking with {chosen?.name ?? 'the model'}…</div>}
          {x.error && <div className="msg msg-assistant"><Callout tone="coral">{x.error}</Callout></div>}
          {x.turn && <div className="msg msg-assistant"><TurnView turn={x.turn} planState={x.planState} onReview={() => setSide('review')} onSuggestion={onSuggestion} /></div>}
        </div>)}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={e => { e.preventDefault(); send(); }}>
        <Textarea rows={2} maxLength={2000} placeholder={chosen ? 'Example: add a receive-only channel at 162.400 MHz called NOAA WX2 (⌘↵ to send)' : 'Choose a local model first'}
          value={text} disabled={!chosen} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }} aria-label="Message to the assistant" />
        {busy && <Button onClick={cancel} icon={<Square size={14} />}>Stop</Button>}
        <Button variant="primary" type="submit" disabled={!chosen || busy || !text.trim()} icon={<Send size={14} />}>Send</Button>
      </form>
    </section>

    <aside className="proposal" aria-label="Change review and repeater lists">
      <Tabs label="Assistant side panel" value={side} onChange={setSide} tabs={[{ id: 'review', label: 'Change review', count: pendingCount || undefined }, { id: 'sources', label: 'Repeater lists' }]} />
      {side === 'review' && (planned.length === 0
        ? <EmptyState icon={<ShieldCheck size={20} />} title="No proposals yet">When the assistant proposes changes, they appear here with every change spelled out. Nothing changes until you apply them.</EmptyState>
        : <div className="inspector-body stack" style={{ paddingTop: 12 }}>{planned.map(({ x, i }) => <PlanCard key={i} plan={x.turn!.plan!} profileName={profile.name} state={x.planState} onDecide={approve => { if (x.turn?.plan) void decide(i, x.turn.plan, approve); }} />)}</div>)}
      {side === 'sources' && <SourcesPanel client={sources} notify={notify} onAddChannel={onAddChannel} onSourcesChanged={onSourcesChanged} revision={sourcesRevision} />}
    </aside>
  </div>;
}
