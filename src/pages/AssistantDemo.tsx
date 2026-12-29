/** Browser preview of the assistant: a simple command parser, clearly not an AI model. */
import { useState } from 'react';
import { Check, LockKeyhole, Send, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { AgentPlan, RadioProfile } from '../domain/types';
import { Badge, Button, Callout, EmptyState, Freq, Textarea } from '../ui/kit';

const SAMPLES = ['create zone Weekend', 'rename profile Field Kit', 'add receive channel 145.500'];

export function AssistantDemo({ profile, plan, onSubmit, onAccept, onReject }: {
  profile: RadioProfile; plan: AgentPlan | null; onSubmit: (text: string) => void; onAccept: () => void; onReject: () => void;
}) {
  const [text, setText] = useState('');
  const [asked, setAsked] = useState<string[]>([]);
  const send = (t: string) => { if (!t.trim()) return; setAsked(a => [...a, t]); setText(t); onSubmit(t); };
  return <div className="assistant-ws">
    <aside className="ctx">
      <div className="rail-section"><h2>Context</h2>
        <dl className="kv"><dt>Profile</dt><dd>{profile.name}</dd><dt>Revision</dt><dd>{profile.revision}</dd><dt>Channels</dt><dd>{profile.channels.length}</dd><dt>Zones</dt><dd>{profile.zones.length}</dd></dl>
      </div>
      <div className="rail-section"><h2>Engine <Badge tone="amber">Demo parser</Badge></h2>
        <p className="small muted">This browser preview understands three sample instructions with a simple parser. It is not an AI model. The desktop app runs a local model through Ollama, and every change still needs your approval.</p>
      </div>
      <div className="rail-section"><Callout icon={<LockKeyhole size={15} />}>The assistant cannot write to radios, flash firmware, transmit RF, or access the internet.</Callout></div>
    </aside>
    <section className="convo" aria-label="Conversation">
      <div className="thread">
        {asked.length === 0 && <div className="prompt-start">
          <EmptyState icon={<Sparkles size={20} />} title="What would you like to change?">Try a sample instruction. Each one becomes a proposal on the right that changes nothing until you approve it.</EmptyState>
          <div className="prompt-list" role="list" aria-label="Sample instructions">{SAMPLES.map(t => <button key={t} type="button" role="listitem" className="prompt-card" onClick={() => send(t)}><Sparkles size={15} /><span className="grow">{t}</span></button>)}</div>
        </div>}
        {asked.map((a, i) => <div key={i} className="msg msg-user">{a}</div>)}
        {asked.length > 0 && <div className="msg msg-assistant">{plan ? <>Proposal ready: <strong>{plan.summary}</strong>. Review it on the right.</> : 'The demo parser understands “create zone Weekend”, “rename profile Field Kit” and “add receive channel 145.500”.'}</div>}
      </div>
      <form className="composer" onSubmit={e => { e.preventDefault(); send(text); }}>
        <Textarea rows={2} placeholder="Example: create zone Weekend" value={text} onChange={e => setText(e.target.value)} aria-label="Instruction for the demo parser" />
        <Button variant="primary" type="submit" icon={<Send size={14} />}>Plan changes</Button>
      </form>
    </section>
    <aside className="proposal" aria-label="Change review">
      <div className="inspector-head"><ShieldCheck size={15} /><span className="grow">Change review</span>{plan && <Badge tone="amber">Awaiting approval</Badge>}</div>
      {plan ? <div className="inspector-body" style={{ paddingTop: 12 }}>
        <h3 style={{ font: '600 15px/1.3 var(--font-display)' }}>{plan.summary}</h3>
        <p className="small muted">{plan.explanation}</p>
        <div className="stack">{plan.steps.map((s, i) => <div key={i} className="callout callout-teal"><Check size={15} /><div>{s.kind === 'create-zone' ? `Create zone “${s.name}”` : s.kind === 'rename-profile' ? `Rename profile to “${s.name}”` : <>Add receive-only channel <Freq mhz={s.channel.rxMHz} /></>}</div></div>)}</div>
        <div className="row"><Button variant="primary" icon={<Check size={14} />} onClick={onAccept}>Approve local draft</Button><Button icon={<X size={14} />} onClick={onReject}>Reject</Button></div>
        <p className="faint small">Applies to the local draft only. No device is contacted.</p>
      </div> : <EmptyState icon={<ShieldCheck size={20} />} title="No pending proposals">Proposals appear here with every change spelled out.</EmptyState>}
    </aside>
  </div>;
}
