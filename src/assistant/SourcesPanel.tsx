import { useCallback, useEffect, useState } from 'react';
import { FileUp, Globe, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import type { Channel } from '../domain/types';
import { channelFromRepeater, listenMode } from '../domain/repeaterChannel';
import { amateurTxDefault } from '../services/prefs';
import { describeError } from '../domain/adapterErrors';
import { bytesToBase64 } from '../services/radio';
import { BANDS, mhzText, originText, type RepeaterHit, type SourceMeta, type SourcesClient } from '../services/sources';
import { Button, Callout, Checkbox, Dialog, EmptyState, FileButton, IconButton, Input, Select } from '../ui/kit';
import { DirectoryOffer } from './RepeaterDirectory';

const date = (s: string | null) => s ? s.replace('T', ' ').slice(0, 16) : 'never';

/**
 * Repeater lists the assistant may search. Nothing here runs by itself: files are imported
 * when chosen, and a web list is downloaded only when the user confirms Refresh.
 */
export function SourcesPanel({ client, notify, onAddChannel, onSourcesChanged, revision }: {
  client: SourcesClient; notify: (m: string) => void; onAddChannel: (c: Channel, from: RepeaterHit) => void;
  /** The number of lists changed (the parrot offers the directory only while there are none). */
  onSourcesChanged?: (count: number) => void;
  /** Changes when a list was added elsewhere (the first-start directory download). */
  revision?: number;
}) {
  const [sources, setSources] = useState<SourceMeta[]>([]);
  const [form, setForm] = useState<'file' | 'web' | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [url, setUrl] = useState('');
  const [ack, setAck] = useState(false);
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRefresh, setConfirmRefresh] = useState<SourceMeta | null>(null);
  const [query, setQuery] = useState('');
  const [band, setBand] = useState('');
  const [hits, setHits] = useState<RepeaterHit[] | null>(null);

  const reload = useCallback(async () => { try { const s = await client.list(); setSources(s); onSourcesChanged?.(s.length); } catch (e) { notify(describeError(e)); } }, [client, notify, onSourcesChanged]);
  useEffect(() => { reload(); }, [reload, revision]);
  const reset = () => { setForm(null); setName(''); setNote(''); setUrl(''); setAck(false); setFile(null); };

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    try { return await fn(); } catch (e) { notify(`${label} failed: ${describeError(e)}`); return undefined; } finally { setBusy(false); }
  }

  async function chooseFile(f: File | undefined) {
    if (!f) { setFile(null); return; }
    if (f.size > 16 * 1024 * 1024) { notify('Repeater lists can be at most 16 MB.'); return; }
    setFile({ name: f.name, b64: bytesToBase64(new Uint8Array(await f.arrayBuffer())) });
    if (!name) setName(f.name.replace(/\.[^.]+$/, '').slice(0, 80));
  }

  async function submit() {
    if (form === 'file' && file) {
      const r = await run('Import', () => client.importFile(name, note, ack, file.name, file.b64));
      if (r) { notify(`Imported ${r.source.recordCount} repeaters from “${r.source.name}”${r.skipped ? ` (${r.skipped} rows skipped, e.g. ${r.skippedExamples[0]})` : ''}.`); reset(); reload(); }
    } else if (form === 'web') {
      const r = await run('Add web list', () => client.addWeb(name, url, note, ack));
      if (r) { notify(`Added “${r.name}”. Nothing has been downloaded yet; press Refresh when you want a copy.`); reset(); reload(); }
    }
  }

  async function refresh(s: SourceMeta) {
    setConfirmRefresh(null);
    const r = await run('Refresh', () => client.refresh(s.id));
    if (r) { notify(`Downloaded ${r.source.recordCount} repeaters from ${originText(r.source)}${r.skipped ? ` (${r.skipped} rows skipped)` : ''}.`); reload(); }
  }

  async function search() {
    const r = await run('Search', () => client.search(query.trim() || null, band || null, null, 50));
    if (r) setHits(r);
  }

  function add(h: RepeaterHit) {
    const made = channelFromRepeater(h, `rpt-${h.sourceId}-${h.row}-${Date.now().toString(36)}`, amateurTxDefault());
    if (made) onAddChannel(made.channel, h);
  }

  const canSubmit = !busy && ack && name.trim() && note.trim() && (form === 'file' ? !!file : url.trim().startsWith('https://'));
  return <div className="inspector-body stack" style={{ paddingTop: 12 }}>
    <p className="small muted">The assistant can search these lists, never the internet. Lists can be out of date; check a repeater locally before relying on it.</p>
    {sources.length === 0 && !form && <EmptyState icon={<Globe size={20} />} title="No repeater lists yet">Squawk ships none. Download the free directory below, import a file you may use, or add a web list you download on request.</EmptyState>}
    {!sources.some(s => s.origin.includes('hearham.com')) && !form && <DirectoryOffer client={client} notify={notify} onReady={() => void reload()} />}
    {sources.map(s => <div key={s.id} className="pane"><div className="pane-body" style={{ padding: '8px 10px' }}>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div className="grow" style={{ minWidth: 0 }}><strong>{s.name}</strong>
          <div className="small muted">{s.kind === 'url' ? <Globe size={11} /> : <FileUp size={11} />} {originText(s)} · {s.recordCount} repeaters · updated {date(s.importedAt)}</div>
          <div className="faint small">Terms you recorded: {s.licenceNote}</div></div>
        {s.kind === 'url' && <Button size="sm" variant="ghost" disabled={busy} icon={<RefreshCw size={13} />} onClick={() => setConfirmRefresh(s)}>Refresh</Button>}
        <IconButton label={`Remove ${s.name}`} disabled={busy} icon={<Trash2 size={13} />} onClick={async () => { await run('Remove', () => client.remove(s.id)); reload(); }} />
      </div>
    </div></div>)}
    {!form && <div className="row"><Button size="sm" icon={<FileUp size={13} />} onClick={() => setForm('file')}>Import a file</Button><Button size="sm" icon={<Globe size={13} />} onClick={() => setForm('web')}>Add a web list</Button></div>}
    {form && <div className="pane"><div className="pane-body stack">
      {form === 'file' && <FileButton label={file ? file.name : 'Choose a CSV or JSON file…'} accept=".csv,.json,text/csv,text/plain,application/json" onFile={chooseFile} icon={<FileUp size={15} />} />}
      {form === 'web' && <Input size="sm" placeholder="https://… (a CSV file you may use)" aria-label="Web address of the list" value={url} onChange={e => setUrl(e.target.value)} />}
      <Input size="sm" placeholder="Name, e.g. Club repeaters" aria-label="Name of the list" maxLength={80} value={name} onChange={e => setName(e.target.value)} />
      <Input size="sm" placeholder="Where it comes from and its terms" aria-label="Source and terms" maxLength={300} value={note} onChange={e => setNote(e.target.value)} />
      <Checkbox label="I may use this data in Squawk (my own list, or one whose terms allow my use)." checked={ack} onChange={e => setAck(e.target.checked)} />
      <p className="faint small">{form === 'file' ? 'CHIRP CSV (for example a RepeaterBook “CHIRP” export, which RepeaterBook allows registered users for personal, non-commercial use), a CSV with columns such as Output, Input, Tone, Call, City, State, Mode, or a HearHam JSON file. Lat and Long columns let the assistant plan routes.'
        : 'Squawk downloads the address only when you press Refresh, without cookies or sign-in, and stores a copy here. Addresses on your own network are not allowed.'}</p>
      <div className="row"><Button size="sm" variant="primary" disabled={!canSubmit} icon={<Plus size={13} />} onClick={submit}>{form === 'file' ? 'Import' : 'Add list'}</Button><Button size="sm" variant="ghost" onClick={reset}>Cancel</Button></div>
    </div></div>}
    {sources.length > 0 && <>
      <form className="row" style={{ gap: 6 }} onSubmit={e => { e.preventDefault(); void search(); }}>
        <Input size="sm" placeholder="Name, callsign or town" aria-label="Search repeaters" value={query} onChange={e => setQuery(e.target.value)} />
        <Select size="sm" aria-label="Band" value={band} onChange={e => setBand(e.target.value)} style={{ width: 'auto' }}><option value="">Any band</option>{BANDS.map(b => <option key={b}>{b}</option>)}</Select>
        <Button size="sm" type="submit" disabled={busy} icon={<Search size={13} />}>Find</Button>
      </form>
      {hits && (hits.length === 0 ? <p className="small muted">No matching repeaters in your lists.</p> : <div className="stack" style={{ gap: 0 }}>{hits.map(h => <div key={`${h.sourceId}-${h.row}`} className="list-row" style={{ padding: '6px 2px' }}>
        <div className="grow" style={{ minWidth: 0 }}><strong>{h.name}</strong>{h.callsign && h.callsign !== h.name ? <span className="mono small"> {h.callsign}</span> : null}
          <div className="small muted">{h.location ?? ''} · listen {mhzText(h.outputHz)} · {h.mode}{h.accessToneHz ? ` · access tone ${h.accessToneHz} Hz` : ''}</div>
          <div className="faint small">From {h.sourceName}, row {h.row}, updated {date(h.importedAt)}</div></div>
        <Button size="sm" disabled={!listenMode(h.mode)} title={listenMode(h.mode) ? 'Adds a channel on the repeater output; amateur repeaters also transmit on their listed input' : 'Add DMR and other digital channels in the Digital studio'} icon={<Plus size={13} />} onClick={() => add(h)}>Add</Button>
      </div>)}</div>)}
      <Callout>“Add” puts the repeater in your channel list. Amateur repeaters also get the listed input frequency and access tone, so they transmit too (Settings › Channels turns this off). Lists can be out of date: check a repeater before you transmit, and transmit only where your licence allows.</Callout>
    </>}
    {confirmRefresh && <Dialog title={`Download “${confirmRefresh.name}”?`} onClose={() => setConfirmRefresh(null)}
      footer={<><Button onClick={() => setConfirmRefresh(null)}>Cancel</Button><Button variant="primary" icon={<RefreshCw size={14} />} onClick={() => refresh(confirmRefresh)}>Download now</Button></>}>
      <p>Download this address once and replace the stored copy of the list:</p>
      <p className="mono small" style={{ overflowWrap: 'anywhere' }}>{confirmRefresh.origin}</p>
      <p className="small muted">No sign-in, cookies or personal data are sent. The server sees your IP address, as with any download.</p>
    </Dialog>}
  </div>;
}
