/**
 * Squawk Messages: a familiar inbox for a Meshtastic node (ADR-009).
 *
 * Honest by design: delivery states say only what the mesh reported, people are "heard", not
 * "online", and nothing is sent unless the user presses Send (or Retry). While disconnected,
 * Send becomes "Save for later": the message is kept here, marked not sent, until the user
 * sends it. Group (channel) changes go through GroupDialogs, which show the exact change first.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AlertTriangle, Check, CheckCheck, Clock, Globe, Hash, Info, Link2, Lock, MessageSquarePlus, Plug, PlugZap, RefreshCw, Search, Send, ShieldCheck, SlidersHorizontal, Unplug, Users, UsersRound, X } from 'lucide-react';
import { describeError } from '../domain/adapterErrors';
import {
  avatar, freqText, groupTitle, heardText, nodeName, presetName, PRIVACY_TEXT, statusText, TEXT_LIMIT_BYTES, utf8Bytes,
  type Conversation, type MeshClient, type MeshEvent, type MeshNode, type MeshStatus, type Message, type PortInfo,
} from '../services/mesh';
import { Badge, Button, Callout, Dialog, EmptyState, IconButton, Input, Progress, SearchInput, cx } from '../ui/kit';
import { GroupWizard, InviteDialog, JoinDialog, PrivacyBadge } from './GroupDialogs';
import { NodeSettingsDialog } from './NodeSettings';
import { TeamDialog } from './TeamSetup';

type Notify = (m: string, kind?: 'info' | 'success' | 'error') => void;
type Modal = { kind: 'new' } | { kind: 'connect' } | { kind: 'team' } | { kind: 'node'; start?: 'overview' | 'public' } | { kind: 'group'; initial?: { name: string; privacy: 'private' | 'public' } } | { kind: 'join' } | { kind: 'invite'; index: number } | null;
/** From the assistant's buttons: open a conversation with a draft, or the group form filled in. The user still sends or approves. */
export type MessagesRequest =
  | { kind: 'draft'; conversationId: string | null; nodeNum: number | null; to: string; text: string; nonce: number }
  | { kind: 'group'; name: string; privacy: 'private' | 'public'; nonce: number };

const timeOf = (m: Message) => m.direction === 'in' && m.rxTime ? new Date(m.rxTime * 1000) : new Date(m.createdAt);
const clock = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function dayLabel(d: Date, now = new Date()) {
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86400000);
  return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: diff < 7 ? 'long' : undefined, month: 'short', day: 'numeric' });
}
function listTime(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  return dayLabel(d) === 'Today' ? clock(d) : dayLabel(d);
}

function Avatar({ seed, name, group, privacy, size = 36 }: { seed: string; name: string; group?: boolean; privacy?: string | null; size?: number }) {
  const a = avatar(seed, name);
  return <span className={cx('avatar', group && 'is-group', `hue-${a.hue}`)} style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden="true">
    {group ? (privacy === 'private' ? <Lock size={size * 0.42} /> : privacy ? <Globe size={size * 0.42} /> : <Hash size={size * 0.42} />) : a.initials}
  </span>;
}

export function MessagesPage({ client, notify, parrot, request, onRequestHandled, onConversation }: {
  client: MeshClient; notify: Notify; parrot: string;
  request?: MessagesRequest | null; onRequestHandled?: () => void;
  /** The open conversation, for the assistant's context. */
  onConversation?: (id: string | null) => void;
}) {
  const [status, setStatus] = useState<MeshStatus | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [nodes, setNodes] = useState<MeshNode[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<Modal>(null);
  const [details, setDetails] = useState(true);
  const [lost, setLost] = useState<string | null>(null);
  const [seed, setSeed] = useState<{ id: string; text: string; nonce: number } | null>(null);
  // The USB port last connected in this session, for one-click Reconnect after an unplug.
  const [lastPort, setLastPort] = useState<string | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const refresh = useCallback(async () => {
    const [s, c, n] = await Promise.all([client.status(), client.conversations(), client.nodes()]);
    setStatus(s); setConversations(c); setNodes(n);
    return { s, c };
  }, [client]);
  const loadMessages = useCallback(async (id: string) => { setMessages(await client.messages(id)); }, [client]);

  useEffect(() => { refresh().catch(e => notify(describeError(e), 'error')); }, [refresh, notify]);
  useEffect(() => {
    let off: (() => void) | undefined;
    client.onEvent((e: MeshEvent) => {
      if (e.kind === 'message' || e.kind === 'status') {
        if (e.message.conversationId === selectedRef.current) {
          setMessages(ms => ms.some(m => m.id === e.message.id) ? ms.map(m => m.id === e.message.id ? e.message : m) : [...ms, e.message]);
          if (e.kind === 'message') void client.read(e.message.conversationId);
        }
        void client.conversations().then(setConversations);
      } else if (e.kind === 'connection') {
        if (e.state === 'lost') { setLost(e.detail ?? 'The node stopped answering.'); notify(`Lost the connection to your node. ${e.detail ?? ''} Messages not yet confirmed are marked.`, 'error'); }
        if (e.state === 'connected') setLost(null);
        void refresh();
      } else {
        void refresh();
      }
    }).then(u => { off = u; });
    return () => off?.();
  }, [client, refresh, notify]);

  // Open the first conversation once there are some.
  useEffect(() => { if (!selected && conversations.length) setSelected(conversations[0].id); }, [conversations, selected]);
  useEffect(() => {
    if (!selected) { setMessages([]); return; }
    void loadMessages(selected);
    const c = conversations.find(x => x.id === selected);
    if (c?.unread) void client.read(selected).then(() => client.conversations().then(setConversations));
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { onConversation?.(selected); }, [selected, onConversation]);
  // A seeded draft applies once: after leaving that conversation, its saved draft (if any) is what shows.
  useEffect(() => { if (seed && selected !== seed.id) setSeed(null); }, [selected, seed]);

  // The assistant's buttons. A draft goes into the composer; the group form opens filled in.
  // Neither sends nor writes anything: the user presses Send, or reviews and approves the change.
  useEffect(() => {
    if (!request || !status) return;
    onRequestHandled?.();
    if (request.kind === 'group') {
      if (!status.connected) { notify('Connect your node to set up a group. Nothing has changed.', 'info'); return; }
      setModal({ kind: 'group', initial: { name: request.name, privacy: request.privacy } });
      return;
    }
    void (async () => {
      try {
        const id = request.conversationId ?? (request.nodeNum != null ? await client.openDirect(request.nodeNum) : null);
        if (!id) return;
        await client.draft(id, request.text);
        await refresh();
        setSeed({ id, text: request.text, nonce: request.nonce });
        setSelected(id);
        notify(`Draft to ${request.to} is in the message box. Read it, then press Send if it is right.`, 'info');
      } catch (e) { notify(`Could not open the draft: ${describeError(e)}`, 'error'); }
    })();
  }, [request, status]); // eslint-disable-line react-hooks/exhaustive-deps

  const nodeByNum = useMemo(() => new Map(nodes.map(n => [n.num, n])), [nodes]);
  // An unnamed main channel goes by its preset ("LongFast"), as in the Meshtastic apps.
  const named = useMemo(() => conversations.map(c => ({ ...c, title: groupTitle(c, status?.lora) })), [conversations, status?.lora]);
  const current = named.find(c => c.id === selected) ?? null;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? named.filter(c => `${c.title} ${c.subtitle ?? ''} ${c.lastText ?? ''}`.toLowerCase().includes(q)) : named;
  }, [named, query]);
  const connected = !!status?.connected;
  const sameDevice = connected && !!current && current.deviceId === status?.device?.id;

  async function connect(transport: 'serial' | 'simulator', port?: string) {
    try {
      await client.connect(transport, port);
      if (port) setLastPort(port);
      setLost(null); setModal(m => m?.kind === 'connect' ? null : m); await refresh();
      return true;
    } catch (e) { notify(`Could not connect: ${describeError(e)}`, 'error'); return false; }
  }
  /** Reconnect the same node: the simulator, or the USB port used last. Otherwise choose a port. */
  async function reconnect() {
    const simulated = status?.transport === 'simulator' || (!status?.transport && !!(status?.device ?? status?.lastDevice)?.simulated);
    if (simulated) { await connect('simulator'); return; }
    if (lastPort && await connect('serial', lastPort)) return;
    setModal({ kind: 'connect' });
  }
  async function disconnect() { try { await client.disconnect(); await refresh(); } catch (e) { notify(describeError(e), 'error'); } }

  async function sendText(text: string) {
    if (!current) return false;
    try {
      const m = connected && sameDevice ? await client.send(current.id, text) : await client.queue(current.id, text);
      setMessages(ms => ms.some(x => x.id === m.id) ? ms : [...ms, m]);
      void client.conversations().then(setConversations);
      if (m.status === 'queued') notify('Saved. It is not sent until you send it while your node is connected.', 'info');
      return true;
    } catch (e) { notify(describeError(e), 'error'); return false; }
  }
  async function resend(m: Message) {
    try { const next = await client.resend(m.id); setMessages(ms => ms.map(x => x.id === next.id ? next : x)); }
    catch (e) { notify(describeError(e), 'error'); }
  }
  async function openDirect(num: number) {
    try { const id = await client.openDirect(num); await refresh(); setSelected(id); setModal(null); }
    catch (e) { notify(describeError(e), 'error'); }
  }
  async function afterGroup(index: number) {
    const { c } = await refresh();
    const ch = (await client.status()).channels.find(x => x.index === index);
    const conv = c.find(x => x.kind === 'group' && x.channelIndex === index && x.channelName === ch?.name);
    if (conv) setSelected(conv.id);
  }

  if (!status) return <div className="work-pad"><Progress label="Opening Messages" indeterminate /></div>;
  const neverConnected = !connected && !status.lastDevice;
  const device = status.device ?? status.lastDevice;

  return <div className={cx('messages', details && current && 'has-details')}>
    <aside className="msg-sidebar" aria-label="Conversations">
      <DevicePill status={status} lost={lost} onConnect={() => setModal({ kind: 'connect' })} onDisconnect={() => void disconnect()} onReconnect={() => void reconnect()}
        onSettings={() => setModal({ kind: 'node' })} />
      {!neverConnected && <>
        <div className="msg-search"><SearchInput size="sm" placeholder="Search messages" aria-label="Search conversations" value={query} onChange={e => setQuery(e.target.value)} /></div>
        <div className="msg-actions">
          <Button size="sm" variant="primary" icon={<MessageSquarePlus size={14} />} disabled={!nodes.length} onClick={() => setModal({ kind: 'new' })}>New message</Button>
          <Button size="sm" icon={<Users size={14} />} disabled={!connected} title={connected ? 'Create a group on your node' : 'Connect your node to create a group'} onClick={() => setModal({ kind: 'group' })}>New group</Button>
          <Button size="sm" variant="ghost" className="msg-team" icon={<UsersRound size={14} />} title="Give several radios the same private channels and settings, so they can talk to each other"
          onClick={() => setModal({ kind: 'team' })}>Team setup</Button>
        <IconButton label="Join a group from an invite link" icon={<Link2 size={15} />} disabled={!connected} onClick={() => setModal({ kind: 'join' })} />
        </div>
        {connected && status.queued > 0 && <div className="msg-queued" role="status"><Clock size={14} /><span className="grow">{status.queued} message{status.queued === 1 ? '' : 's'} saved while disconnected, not sent yet.</span></div>}
        <nav className="conv-list">{shown.map(c => <ConversationRow key={c.id} c={c} active={c.id === selected} onOpen={() => setSelected(c.id)} />)}
          {!shown.length && <p className="small muted conv-empty">{query ? 'No conversations match.' : 'No conversations yet.'}</p>}</nav>
      </>}
    </aside>

    <section className="msg-main" aria-label="Conversation">
      {neverConnected || (!connected && !current)
        ? <ConnectPanel client={client} status={status} parrot={parrot} onConnect={connect} onTeam={() => setModal({ kind: 'team' })} />
        : current
          ? <Thread key={current.id} c={current} messages={messages} nodes={nodeByNum} myNum={device?.num ?? 0} connected={connected && sameDevice}
              detailsOpen={details} onToggleDetails={() => setDetails(d => !d)} onSend={sendText} onResend={m => void resend(m)} client={client}
              seed={seed?.id === current.id ? seed : null} />
          : <div className="work-fill"><EmptyState icon={<MessageSquarePlus size={20} />} title="No conversation selected">Choose one on the left, or start a new message.</EmptyState></div>}
    </section>

    {details && current && <DetailsPanel c={current} node={current.peerNum != null ? nodeByNum.get(current.peerNum) ?? null : null} status={status} client={client} connected={connected && sameDevice}
      onClose={() => setDetails(false)} onInvite={index => setModal({ kind: 'invite', index })} onRenamed={() => void refresh()} notify={notify}
      onNodeSettings={() => setModal({ kind: 'node' })} />}

    {modal?.kind === 'connect' && <Dialog width={560} title="Connect a node" onClose={() => setModal(null)} footer={<Button onClick={() => setModal(null)}>Close</Button>}>
      <ConnectPanel client={client} status={status} parrot={parrot} onConnect={connect} compact /></Dialog>}
    {modal?.kind === 'node' && connected && <NodeSettingsDialog client={client} status={status} notify={notify} start={modal.start}
      onChanged={() => void refresh()} onClose={() => setModal(null)} />}
    {modal?.kind === 'team' && <TeamDialog client={client} status={status} notify={notify} connect={connect} lastPort={lastPort}
      onChanged={() => void refresh()} onClose={() => setModal(null)} />}
    {modal?.kind === 'new' && <NewMessageDialog nodes={nodes} onPick={num => void openDirect(num)} onClose={() => setModal(null)} />}
    {modal?.kind === 'group' && <GroupWizard client={client} status={status} notify={notify} initial={modal.initial} onClose={() => setModal(null)} onCreated={index => void afterGroup(index)} />}
    {modal?.kind === 'join' && <JoinDialog client={client} status={status} notify={notify} onClose={() => setModal(null)} onJoined={index => void afterGroup(index)} />}
    {modal?.kind === 'invite' && <InviteDialog client={client} index={modal.index} onClose={() => setModal(null)} />}
  </div>;
}

function DevicePill({ status, lost, onConnect, onDisconnect, onReconnect, onSettings }: { status: MeshStatus; lost: string | null; onConnect: () => void; onDisconnect: () => void; onReconnect: () => void; onSettings: () => void }) {
  const d = status.device ?? status.lastDevice;
  if (!d) return <div className="device-pill is-off"><Unplug size={15} /><span className="grow"><strong>No node connected</strong></span></div>;
  const name = d.longName ?? d.shortName ?? d.id;
  return <div className={cx('device-pill', status.connected ? 'is-on' : 'is-off')}>
    <span className="device-dot" aria-hidden="true" />
    <span className="grow" style={{ minWidth: 0 }}>
      <strong className="device-name" title={name}>{name}</strong>
      <span className="device-sub" title={d.firmware ? `Firmware ${d.firmware}` : undefined}>{status.connected ? (d.simulated ? 'Pretend mesh · no radio' : `Connected · USB${d.firmware ? ` · ${d.firmware.split('.').slice(0, 3).join('.')}` : ''}`) : lost ? 'Connection lost' : 'Not connected · history only'}</span>
    </span>
    {d.simulated && status.connected && <Badge tone="amber">Simulated</Badge>}
    {status.connected
      ? <><IconButton label="Node settings" icon={<SlidersHorizontal size={15} />} onClick={onSettings} />
        <IconButton label="Disconnect the node" icon={<Unplug size={15} />} onClick={onDisconnect} /></>
      : <><Button size="sm" icon={<RefreshCw size={13} />} onClick={onReconnect}>Reconnect</Button>
        <IconButton label="Connect a different node" icon={<Plug size={15} />} onClick={onConnect} /></>}
  </div>;
}

function ConversationRow({ c, active, onOpen }: { c: Conversation; active: boolean; onOpen: () => void }) {
  return <button type="button" className={cx('conv', active && 'is-active', c.unread > 0 && 'is-unread')} onClick={onOpen} aria-current={active || undefined}>
    <Avatar seed={c.kind === 'group' ? `g${c.channelIndex}${c.channelName}` : String(c.peerNum)} name={c.title} group={c.kind === 'group'} privacy={c.privacy} />
    <span className="conv-text">
      <span className="conv-top"><span className="conv-title">{c.title}</span><span className="conv-time">{listTime(c.lastAt)}</span></span>
      <span className="conv-last">
        {c.draft ? <><span className="conv-draft">Draft:</span> {c.draft}</> : c.lastText ? <>{c.lastDirection === 'out' && <span className="faint">You: </span>}{c.lastText}</>
          : <span className="faint">{c.kind === 'group' ? (c.privacy ? PRIVACY_TEXT[c.privacy].label + ' group' : 'Group') : heardTextShort(c.lastHeard)}</span>}
      </span>
    </span>
    {c.unread > 0 && <span className="conv-unread" aria-label={`${c.unread} unread`}>{c.unread}</span>}
  </button>;
}
const heardTextShort = (t: number | null) => heardText(t).replace('heard ', 'Heard ');

function Thread({ c, messages, nodes, myNum, connected, detailsOpen, onToggleDetails, onSend, onResend, client, seed }: {
  c: Conversation; messages: Message[]; nodes: Map<number, MeshNode>; myNum: number; connected: boolean; detailsOpen: boolean;
  onToggleDetails: () => void; onSend: (text: string) => Promise<boolean>; onResend: (m: Message) => void; client: MeshClient;
  /** A draft from the assistant's button, put in the composer (not sent). */
  seed: { text: string; nonce: number } | null;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages.length]);
  const peer = c.peerNum != null ? nodes.get(c.peerNum) : undefined;
  const sub = c.kind === 'direct'
    ? [c.subtitle, heardText(peer?.lastHeard ?? c.lastHeard), peer?.hopsAway != null ? (peer.hopsAway === 0 ? 'direct link' : `${peer.hopsAway} hop${peer.hopsAway === 1 ? '' : 's'} away`) : null].filter(Boolean).join(' · ')
    : c.privacy ? `${PRIVACY_TEXT[c.privacy].label} group · slot ${c.channelIndex}${c.privacy !== 'private' ? ' · anyone nearby can read it' : ''}` : 'This group is no longer on your node';
  let lastDay = '';
  return <div className="msg-thread">
    <header className="msg-thread-head">
      <Avatar seed={c.kind === 'group' ? `g${c.channelIndex}${c.channelName}` : String(c.peerNum)} name={c.title} group={c.kind === 'group'} privacy={c.privacy} size={34} />
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="msg-thread-title">{c.title} {c.kind === 'group' && <PrivacyBadge privacy={c.privacy} />}</div>
        <div className="msg-thread-sub">{sub}</div>
      </div>
      <IconButton label={detailsOpen ? 'Hide details' : 'Show details'} icon={<Info size={16} />} pressed={detailsOpen} onClick={onToggleDetails} />
    </header>
    <div className="msg-thread-body" role="log" aria-live="polite" aria-label={`Messages with ${c.title}`}>
      {messages.length === 0 && <p className="msg-thread-empty small muted">{c.kind === 'group' ? 'No messages in this group yet.' : `No messages with ${c.title} yet. Messages travel hop by hop over the mesh; there are no read receipts.`}</p>}
      {messages.map((m, i) => {
        const when = timeOf(m);
        const day = dayLabel(when);
        const showDay = day !== lastDay;
        lastDay = day;
        const prev = messages[i - 1];
        const sameRun = !showDay && prev && prev.direction === m.direction && prev.fromNum === m.fromNum && (when.getTime() - timeOf(prev).getTime()) < 5 * 60000;
        const sender = m.direction === 'in' && c.kind === 'group' && !sameRun ? (nodes.get(m.fromNum) ? nodeName(nodes.get(m.fromNum)!) : `!${(m.fromNum >>> 0).toString(16).padStart(8, '0')}`) : null;
        return <div key={m.id}>
          {showDay && <div className="day-sep"><span>{day}</span></div>}
          <Bubble m={m} sender={sender} senderSeed={String(m.fromNum)} tight={!!sameRun} onResend={connected ? () => onResend(m) : undefined} />
        </div>;
      })}
      <div ref={end} />
    </div>
    <Composer key={`${c.id}:${seed?.nonce ?? 0}`} c={c} initial={seed?.text} connected={connected} myNum={myNum} onSend={onSend} client={client} />
  </div>;
}

function Bubble({ m, sender, senderSeed, tight, onResend }: { m: Message; sender: string | null; senderSeed: string; tight: boolean; onResend?: () => void }) {
  const out = m.direction === 'out';
  const st = out ? statusText(m) : null;
  const Icon = !st ? null : m.status === 'sending' ? Clock : m.status === 'delivered' ? (m.proof === 'pki' ? ShieldCheck : CheckCheck) : m.status === 'mesh' || m.status === 'relayed' ? Check : m.status === 'queued' ? Clock : AlertTriangle;
  const meta = !out ? [clock(timeOf(m)), m.hops != null ? (m.hops === 0 ? 'direct' : `${m.hops} hop${m.hops === 1 ? '' : 's'}`) : null, m.viaMqtt ? 'via the internet (MQTT)' : null].filter(Boolean).join(' · ') : clock(timeOf(m));
  return <div className={cx('bubble-row', out ? 'is-out' : 'is-in', tight && 'is-tight')}>
    <div className="bubble-col">
      {sender && <span className={cx('bubble-sender', `hue-${avatar(senderSeed, sender).hue}`)}>{sender}</span>}
      <div className={cx('bubble', out && `st-${m.status}`)}>{m.text}</div>
      <div className={cx('bubble-meta', st && `tone-${st.tone}`)}>
        <span className="meta-line">{Icon && <Icon size={12} aria-hidden="true" />} {st ? `${st.label} · ${meta}` : meta}</span>
        {st?.retry && onResend && <button type="button" className="link-btn" onClick={onResend}>{m.status === 'queued' ? 'Send now' : 'Retry'}</button>}
        {m.attempts > 1 && <span className="faint">attempt {m.attempts}</span>}
      </div>
    </div>
  </div>;
}

function Composer({ c, initial, connected, onSend, client }: { c: Conversation; initial?: string; connected: boolean; myNum: number; onSend: (t: string) => Promise<boolean>; client: MeshClient }) {
  const [text, setText] = useState(initial ?? c.draft ?? '');
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const bytes = utf8Bytes(text.trimEnd());
  const over = bytes > TEXT_LIMIT_BYTES;
  const groupGone = c.kind === 'group' && !c.privacy;
  // The box grows with its text (typed, restored or drafted by the assistant) and shrinks after sending.
  useLayoutEffect(() => { const el = area.current; if (!el) return; el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 140)}px`; }, [text]);
  // A draft from the assistant: put the cursor at its end, ready for the user to read and edit.
  useEffect(() => { if (initial && area.current) { area.current.focus(); area.current.setSelectionRange(initial.length, initial.length); } }, [initial]);
  // Drafts are saved locally while typing.
  useEffect(() => { const t = setTimeout(() => { void client.draft(c.id, text || null); }, 600); return () => clearTimeout(t); }, [text, c.id, client]);
  async function submit() {
    if (!text.trim() || over || busy || groupGone) return;
    setBusy(true);
    const ok = await onSend(text.trimEnd());
    setBusy(false);
    if (ok) { setText(''); void client.draft(c.id, null); area.current?.focus(); }
  }
  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } };
  return <div className="msg-composer">
    {!connected && <p className="msg-composer-note"><Unplug size={13} aria-hidden="true" /> Not connected: messages you write are saved here and are not sent until you send them.</p>}
    {groupGone && <p className="msg-composer-note">This group is no longer set up on your node, so you can't post in it.</p>}
    <div className="msg-composer-box">
      <textarea ref={area} className="msg-composer-input" rows={1} value={text} maxLength={600} disabled={groupGone} aria-label={`Message ${c.title}`}
        placeholder={c.kind === 'group' ? `Message ${c.title}` : `Message ${c.title}`} onKeyDown={onKey}
        onChange={e => setText(e.target.value)} />
      {bytes > TEXT_LIMIT_BYTES - 40 && <span className={cx('msg-composer-count', over && 'is-over')} aria-live="polite">{bytes}/{TEXT_LIMIT_BYTES}</span>}
      <Button variant="primary" className="msg-composer-send" loading={busy} disabled={!text.trim() || over || busy || groupGone} icon={connected ? <Send size={15} /> : <Clock size={15} />}
        onClick={() => void submit()} title={connected ? 'Send (Enter) · Shift+Enter for a new line' : 'Save it here to send later'}>{connected ? 'Send' : 'Save for later'}</Button>
    </div>
    {over && <p className="msg-composer-note is-bad">One message fits {TEXT_LIMIT_BYTES} bytes on the mesh. Shorten it or split it.</p>}
  </div>;
}

function DetailsPanel({ c, node, status, client, connected, onClose, onInvite, onRenamed, notify, onNodeSettings }: {
  c: Conversation; node: MeshNode | null; status: MeshStatus; client: MeshClient; connected: boolean;
  onClose: () => void; onInvite: (index: number) => void; onRenamed: () => void; notify: Notify; onNodeSettings: () => void;
}) {
  const [alias, setAlias] = useState(node?.alias ?? '');
  useEffect(() => setAlias(node?.alias ?? ''), [node?.alias, c.id]);
  const lora = status.lora;
  return <aside className="msg-details" aria-label="Details">
    <header className="details-head"><span className="grow small muted">Details</span><IconButton label="Close details" icon={<X size={15} />} onClick={onClose} /></header>
    <div className="details-body">
      <div className="details-hero">
        <Avatar seed={c.kind === 'group' ? `g${c.channelIndex}${c.channelName}` : String(c.peerNum)} name={c.title} group={c.kind === 'group'} privacy={c.privacy} size={56} />
        <h3>{c.title}</h3>
        {c.kind === 'direct' && <span className="mono small faint">{node?.id ?? c.subtitle}</span>}
        {c.kind === 'group' && <PrivacyBadge privacy={c.privacy} />}
      </div>

      {c.kind === 'direct' && <>
        <dl className="kv details-kv">
          <dt>Last heard</dt><dd>{heardText(node?.lastHeard ?? null).replace('heard ', '')}</dd>
          <dt>Distance</dt><dd>{node?.hopsAway == null ? 'Unknown' : node.hopsAway === 0 ? 'Direct link' : `${node.hopsAway} hop${node.hopsAway === 1 ? '' : 's'} away`}</dd>
          {node?.snr != null && <><dt>Signal (SNR)</dt><dd>{node.snr.toFixed(1)} dB</dd></>}
          {node?.longName && node.alias && <><dt>Their name</dt><dd>{node.longName}</dd></>}
          {node?.hwModel && <><dt>Radio</dt><dd>{node.hwModel.replace(/_/g, ' ')}</dd></>}
        </dl>
        <p className="small muted">{node?.hasPublicKey ? <><Lock size={12} aria-hidden="true" /> Direct messages are encrypted with this person's key.</> : 'Their node has not shared a key yet; direct messages use the primary channel key.'}</p>
        {node && <form className="details-alias" onSubmit={e => { e.preventDefault(); void client.alias(node.num, alias.trim() || null).then(() => { notify('Saved the name on this computer.', 'success'); onRenamed(); }, err => notify(describeError(err), 'error')); }}>
          <label className="field-label" htmlFor="alias">Your name for them</label>
          <div className="row"><Input id="alias" size="sm" maxLength={40} value={alias} placeholder={node.longName ?? node.id} onChange={e => setAlias(e.target.value)} /><Button size="sm" type="submit">Save</Button></div>
          <span className="faint small">Only on this computer; their node is not changed.</span>
        </form>}
      </>}

      {c.kind === 'group' && <>
        <p className="small">{c.privacy ? PRIVACY_TEXT[c.privacy].detail : 'This group is no longer set up on your node.'}</p>
        {c.privacy && <Button size="sm" icon={<Link2 size={14} />} disabled={!connected || c.channelIndex == null} onClick={() => onInvite(c.channelIndex!)}>Invite people…</Button>}
        <p className="small muted">Meshtastic groups have no member list. Anyone with the group's key can read and post.</p>
        <details className="details-advanced">
          <summary>Radio settings</summary>
          <dl className="kv details-kv">
            <dt>Slot</dt><dd>{c.channelIndex} of 0–7 · {c.channelIndex === 0 ? 'primary' : 'secondary'}</dd>
            {lora && <><dt>Region</dt><dd>{lora.region}</dd><dt>Modem preset</dt><dd>{lora.usePreset === false ? 'Custom' : presetName(lora.modemPreset)}</dd>
              <dt>Frequency</dt><dd>{freqText(lora.frequencyMhz != null ? { slot: lora.slot ?? null, mhz: lora.frequencyMhz } : null)}{lora.channelNum ? '' : ' (from the main channel name)'}</dd>
              <dt>Hop limit</dt><dd>{lora.hopLimit}</dd></>}
          </dl>
          <p className="faint small">These are radio-wide: every group on your node shares them, and everyone in a group needs the same ones.</p>
          <Button size="sm" icon={<SlidersHorizontal size={14} />} disabled={!connected} onClick={onNodeSettings}>Node settings…</Button>
        </details>
      </>}

      <details className="details-advanced">
        <summary>What the delivery marks mean</summary>
        <ul className="msg-legend small">
          <li><Clock size={12} /> Sending: handed to your node.</li>
          <li><Check size={12} /> Delivered to the mesh / relayed: another node was heard passing it on.</li>
          <li><CheckCheck size={12} /> Delivered: the recipient's node confirmed it.</li>
          <li><ShieldCheck size={12} /> Confirmed by their key: the confirmation was encrypted by their node.</li>
          <li><AlertTriangle size={12} /> Failed: the mesh reported a problem. Retry sends it again.</li>
        </ul>
        <p className="faint small">There are no read receipts on Meshtastic.</p>
      </details>
    </div>
  </aside>;
}

function ConnectPanel({ client, status, parrot, onConnect, compact, onTeam }: { client: MeshClient; status: MeshStatus; parrot: string; onConnect: (t: 'serial' | 'simulator', port?: string) => Promise<unknown>; compact?: boolean; onTeam?: () => void }) {
  const [ports, setPorts] = useState<PortInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const look = useCallback(async () => { setPorts(null); setPorts(await client.discover().catch(() => [])); }, [client]);
  useEffect(() => { if (status.installed) void look(); }, [status.installed, look]);
  const go = async (t: 'serial' | 'simulator', port?: string) => { setBusy(port ?? t); await onConnect(t, port); setBusy(null); };
  const likely = (ports ?? []).filter(p => p.likely);
  const others = (ports ?? []).filter(p => !p.likely);
  return <div className={cx('connect-panel', compact && 'is-compact')}>
    {!compact && <><img src={parrot} alt="" className="connect-parrot" />
    <h2>Message over the mesh</h2>
    <p className="muted">Connect a Meshtastic node by USB to see who's nearby and send messages. No account or internet needed: everything stays on this computer and your radio.</p></>}
    {compact && <p className="small muted">Connecting reads the node's settings and the nodes it has heard. Nothing is sent or changed.</p>}
    {status.installed ? <div className="connect-ports">
      {ports === null && <Progress label="Looking for nodes" indeterminate />}
      {ports && ports.length === 0 && <p className="small muted">No USB serial devices found. Plug in your node (a data cable, not charge-only) and look again.</p>}
      {[...likely, ...others].map(p => <div key={p.port} className="port-row">
        <PlugZap size={16} aria-hidden="true" />
        <span className="grow" style={{ minWidth: 0 }}><strong>{p.description || 'USB serial device'}</strong>{p.likely && <Badge tone="teal">Looks like a Meshtastic node</Badge>}<span className="mono small faint port-path">{p.port.replace(/^\/dev\//, '')}</span></span>
        <Button size="sm" variant={p.likely ? 'primary' : 'secondary'} loading={busy === p.port} disabled={!!busy} icon={<Plug size={13} />} onClick={() => void go('serial', p.port)}>Connect</Button>
      </div>)}
      {ports && <Button size="sm" variant="ghost" icon={<RefreshCw size={13} />} onClick={() => void look()}>Look again</Button>}
    </div>
      : <Callout tone="amber">The Meshtastic client isn't set up on this computer yet. Set it up once with <code>scripts/meshtastic-dev-setup.sh</code>, then reopen Messages.</Callout>}
    {onTeam && <div className="connect-sim">
      <Button variant="ghost" icon={<UsersRound size={14} />} onClick={onTeam}>Set up a team's radios…</Button>
      <span className="faint small">Give several radios the same private channels and settings, so they can talk to each other.</span>
    </div>}
    {status.simulatorAvailable && <div className="connect-sim">
      <Button variant="ghost" loading={busy === 'simulator'} disabled={!!busy} onClick={() => void go('simulator')}>Try a simulated mesh</Button>
      <span className="faint small">No radio: a pretend mesh for trying Messages. It is always labelled Simulated.</span>
    </div>}
  </div>;
}

function NewMessageDialog({ nodes, onPick, onClose }: { nodes: MeshNode[]; onPick: (num: number) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const list = nodes.filter(n => `${nodeName(n)} ${n.longName ?? ''} ${n.shortName ?? ''} ${n.id}`.toLowerCase().includes(q.trim().toLowerCase()));
  return <Dialog width={480} title="New message" onClose={onClose}>
    <div className="stack" style={{ gap: 8 }}>
      <SearchInput size="sm" autoFocus placeholder="Search people your node has heard" aria-label="Search people" value={q} onChange={e => setQ(e.target.value)} />
      <div className="people">{list.map(n => <button key={n.num} type="button" className="person" onClick={() => onPick(n.num)}>
        <Avatar seed={String(n.num)} name={nodeName(n)} size={32} />
        <span className="grow" style={{ minWidth: 0 }}><strong>{nodeName(n)}</strong><span className="small muted">{[n.id, heardText(n.lastHeard), n.hopsAway != null ? (n.hopsAway === 0 ? 'direct link' : `${n.hopsAway} hop${n.hopsAway === 1 ? '' : 's'}`) : null].filter(Boolean).join(' · ')}</span></span>
      </button>)}
        {!list.length && <p className="small muted">{nodes.length ? 'Nobody matches.' : 'Your node has not heard anyone yet. Nodes appear as they announce themselves.'}</p>}</div>
      <p className="faint small"><Search size={11} /> People appear here when your node hears them. "Heard" is the last time their radio was heard, not whether they're online.</p>
    </div>
  </Dialog>;
}

