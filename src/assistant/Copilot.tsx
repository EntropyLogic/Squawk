/**
 * The floating parrot: a launcher in the bottom-right corner and a chat panel anchored to the
 * right edge. It is a view of the one assistant session (session.tsx): same conversation,
 * same model, same approval handler as the full Assistant workspace. It never runs anything
 * on its own; every proposal waits for Apply, and suggestions are buttons the user presses.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Maximize2, RotateCcw, Send, Square, X } from 'lucide-react';
import { requestWarnings, type Suggestion } from '../services/agent';
import { Callout, IconButton, cx } from '../ui/kit';
import { shortcut } from '../shell/Shell';
import type { AssistantSession } from './session';
import { ModelSetup, PlanCard, TurnView } from './parts';

type Availability = 'ready' | 'setup' | 'checking' | 'off';
const availability = (s: AssistantSession | null): Availability =>
  !s ? 'off' : !s.status ? 'checking' : s.status.running && s.status.versionSupported && s.chosen ? 'ready' : 'setup';
const AVAILABILITY_TEXT: Record<Availability, string> = {
  ready: 'Local model ready', setup: 'Local model not connected', checking: 'Checking for the local model…', off: 'Desktop app only',
};

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <span className="tabular">{Math.max(0, Math.round((now - since) / 1000))} s</span>;
}

export function Copilot({ session, hidden, parrot, prompts, contextLabel, onExpand, onSuggestion, directory }: {
  session: AssistantSession | null;
  /** True on the full Assistant page, which shows the same session. */
  hidden: boolean;
  parrot: string;
  /** Starter requests for the current page (built from real state, never invented data). */
  prompts: string[];
  /** What Squawk will share with the model, in words ("Channel library · 1 selected channel"). */
  contextLabel: string;
  onExpand: () => void;
  onSuggestion: (s: Suggestion) => void;
  /** Shown while the user has no repeater lists: the one-click free directory. */
  directory?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const panel = useRef<HTMLElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const state = availability(session);
  const history = session?.history ?? [];

  const close = (restoreFocus = true) => { setOpen(false); if (restoreFocus) setTimeout(() => launcher.current?.focus(), 0); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        if (hidden) return;
        setOpen(o => { if (o) setTimeout(() => launcher.current?.focus(), 0); return !o; });
      }
      if (e.key === 'Escape' && open && panel.current?.contains(document.activeElement)) { e.preventDefault(); close(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, hidden]);
  useEffect(() => { if (hidden && open) setOpen(false); }, [hidden, open]);
  // Notifications move out from under the open panel.
  useEffect(() => { document.documentElement.toggleAttribute('data-copilot-open', open); return () => document.documentElement.removeAttribute('data-copilot-open'); }, [open]);
  // Closed panels are inert: not focusable, not read out, not clickable.
  useLayoutEffect(() => { if (open) panel.current?.removeAttribute('inert'); else panel.current?.setAttribute('inert', ''); }, [open]);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => (input.current ?? panel.current?.querySelector<HTMLElement>('button, [href], select'))?.focus(), 60);
    return () => clearTimeout(t);
  }, [open]);
  useEffect(() => { if (open) end.current?.scrollIntoView({ block: 'end' }); }, [history, open]);

  const send = (prompt = text) => {
    if (!session || !prompt.trim() || session.busy) return;
    setText('');
    if (input.current) input.current.style.height = 'auto';
    void session.send(prompt);
  };
  const busyExchange = session?.busy ? history[history.length - 1] : undefined;

  return <>
    {!hidden && !open && <button ref={launcher} type="button" className={cx('copilot-launcher', `is-${state}`, session?.busy && 'is-busy')} onClick={() => setOpen(true)}
      aria-label={`Ask Squawk (${shortcut('J')}). ${AVAILABILITY_TEXT[state]}`} title={`Ask Squawk · ${shortcut('J')}\n${AVAILABILITY_TEXT[state]}`} aria-expanded={open} aria-controls="copilot-panel">
      <img src={parrot} alt="" draggable={false} />
      <span className="copilot-dot" aria-hidden="true" />
    </button>}

    <section ref={panel} id="copilot-panel" className={cx('copilot', open && 'is-open')} role="dialog" aria-modal="false" aria-label="Squawk assistant" aria-hidden={!open}>
      <header className="copilot-head">
        <img src={parrot} alt="" className="copilot-mark" draggable={false} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="copilot-title">Squawk</div>
          <div className={cx('copilot-status', `is-${state}`)}><span className="copilot-status-dot" aria-hidden="true" />
            {state === 'ready' && session!.usable.length > 1
              ? <select className="copilot-model" value={session!.model} onChange={e => session!.setModel(e.target.value)} aria-label="Local model">
                  {session!.usable.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}</select>
              : <span>{state === 'ready' ? `${session!.chosen!.name} · on this computer` : AVAILABILITY_TEXT[state]}</span>}
          </div>
        </div>
        {session && <IconButton label="Start a new conversation" icon={<RotateCcw size={15} />} disabled={!history.length || session.busy} onClick={() => void session.reset()} />}
        <IconButton label="Open the full assistant workspace" icon={<Maximize2 size={15} />} onClick={() => { close(false); onExpand(); }} />
        <IconButton label="Close (Esc)" icon={<X size={16} />} onClick={() => close()} />
      </header>
      {session && state === 'ready' && <div className="copilot-context" title="Squawk tells the local model which page you are on and what is selected, checked against the open profile. Nothing leaves this computer.">
        Sharing with the local model: {contextLabel}</div>}

      <div className="copilot-body" aria-live="polite">
        {!session && <div className="setup setup-compact">
          <h3>The assistant runs in the desktop app</h3>
          <p className="muted">It uses a local model through Ollama, which this browser preview cannot reach. The full assistant page has a demo parser that shows how proposals work.</p>
        </div>}
        {session && state !== 'ready' && history.length === 0 && <ModelSetup compact status={session.status} usable={session.usable.map(m => m.name)} checking={session.checking}
          onCheck={() => void session.recheck()} onChoose={session.setModel} />}
        {session && state === 'ready' && history.length === 0 && <>
          <div className="copilot-row">
            <img src={parrot} alt="" className="copilot-avatar" />
            <div className="copilot-bubble from-squawk">
              <p className="copilot-hello">Hey! What are we working on?</p>
              <p className="small muted">I can look through “{session.profile.name}”, explain radio settings and prepare changes for you to review. I can’t write to radios or transmit.</p>
            </div>
          </div>
          <div className="copilot-prompts" aria-label="Suggested requests">{prompts.map(p => <button key={p} type="button" className="copilot-chip" onClick={() => send(p)}>{p}</button>)}</div>
        </>}
        {session && history.map((x, i) => <div key={i} className="stack" style={{ gap: 10 }}>
          <div className="copilot-bubble from-user">{x.prompt}</div>
          {requestWarnings(x.prompt).map(w => <Callout key={w} tone="amber">{w}</Callout>)}
          <div className="copilot-row">
            <img src={parrot} alt="" className="copilot-avatar" />
            <div className="copilot-bubble from-squawk">
              {!x.turn && !x.error && <div className="copilot-thinking"><span className="spinner" /> <span>Working with {session.chosen?.name ?? 'the local model'}… <Elapsed since={x.startedAt} /></span></div>}
              {x.error && <Callout tone="coral">{x.error}</Callout>}
              {x.turn && <TurnView turn={x.turn} planState={x.planState} onSuggestion={s => { close(false); onSuggestion(s); }}
                plan={x.turn.plan ? <PlanCard plan={x.turn.plan} profileName={session.profile.name} state={x.planState} onDecide={approve => { if (x.turn?.plan) void session.decide(i, x.turn.plan, approve); }} /> : undefined} />}
            </div>
          </div>
        </div>)}
        {session && state === 'ready' && directory}
        {session?.draftInvalid && <Callout tone="amber">This profile has validation errors, so your latest edits are not saved. The assistant works from the last saved revision.</Callout>}
        <div ref={end} />
      </div>

      {session && <form className="copilot-composer" onSubmit={e => { e.preventDefault(); send(); }}>
        <textarea ref={input} className="textarea" rows={1} maxLength={2000} value={text} disabled={state !== 'ready'} aria-label="Message to Squawk"
          placeholder={state === 'ready' ? 'Ask Squawk…' : 'Connect a local model to start'} title="Enter sends · Shift+Enter starts a new line"
          onChange={e => { setText(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`; }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
        {busyExchange
          ? <IconButton label="Stop" icon={<Square size={15} />} onClick={session.cancel} className="copilot-send" />
          : <IconButton label="Send (Enter)" icon={<Send size={15} />} type="submit" disabled={state !== 'ready' || !text.trim()} className="copilot-send is-primary" />}
      </form>}
      <p className="copilot-foot">Runs on this computer. Proposals change nothing until you apply them; Squawk never writes radios or transmits for you.</p>
    </section>
  </>;
}
