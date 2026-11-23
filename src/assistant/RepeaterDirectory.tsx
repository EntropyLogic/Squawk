/**
 * The free HearHam repeater directory: no account, no key. The address lives in the Rust core
 * (a built-in source). Squawk downloads it once when it first starts (ADR-007, amended
 * 2026-11-22), unless the user turned that off in Settings; the button here downloads it on
 * request. Each start makes at most one attempt, and only while the directory has never been
 * downloaded; removing the list later does not bring it back.
 */
import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { describeError } from '../domain/adapterErrors';
import type { ImportOutcome, SourceMeta, SourcesClient } from '../services/sources';
import { Button, Dialog } from '../ui/kit';

const AUTO_KEY = 'squawk.directoryAuto';
type AutoState = 'on' | 'off' | 'done';
export function readAutoDirectory(): AutoState {
  try { const v = localStorage.getItem(AUTO_KEY); return v === 'off' || v === 'done' ? v : 'on'; } catch { return 'on'; }
}
export function writeAutoDirectory(v: AutoState) { try { localStorage.setItem(AUTO_KEY, v); } catch { /* convenience only */ } }

/** Records the built-in source (no network) and downloads it once (the one network command). */
export async function downloadDirectory(client: SourcesClient): Promise<ImportOutcome> {
  const source = await client.addPreset('hearham', true);
  const out = await client.refresh(source.id);
  writeAutoDirectory(readAutoDirectory() === 'off' ? 'off' : 'done');
  return out;
}
const doneText = (r: ImportOutcome) => `Downloaded ${r.source.recordCount.toLocaleString()} repeaters from the free HearHam directory. Ask the assistant for repeaters near a town or along a trip.`;

/**
 * First start: download the directory once, in the background, with a visible notice. Runs
 * only when the user has no repeater lists, has not turned it off, and it has never succeeded.
 */
export function useFirstRunDirectory(client: SourcesClient | null, sourceCount: number | null, notify: (m: string, kind?: 'info' | 'success' | 'error') => void, onReady: () => void) {
  const [downloading, setDownloading] = useState(false);
  const tried = useRef(false);
  useEffect(() => {
    if (!client || sourceCount !== 0 || tried.current || readAutoDirectory() !== 'on') return;
    tried.current = true;
    setDownloading(true);
    notify('Downloading the free HearHam repeater directory (about 10 MB, first start only). You can turn this off in Settings, Assistant.', 'info');
    downloadDirectory(client)
      .then(r => { notify(doneText(r), 'success'); onReady(); })
      .catch(e => notify(`The free repeater directory could not be downloaded: ${describeError(e)}. Squawk tries once more next time it starts, or press Download in the assistant.`, 'error'))
      .finally(() => setDownloading(false));
  }, [client, sourceCount, notify, onReady]);
  return downloading;
}

export function DirectoryOffer({ client, notify, onReady, compact = false, downloading = false }: {
  client: SourcesClient; notify: (m: string) => void; onReady: (s: SourceMeta) => void; compact?: boolean;
  /** The first-start download is already running. */
  downloading?: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const [running, setRunning] = useState(false);
  const busy = running || downloading;

  async function download() {
    setConfirm(false); setRunning(true);
    try { const r = await downloadDirectory(client); notify(doneText(r)); onReady(r.source); }
    catch (e) { notify(`The HearHam directory could not be downloaded: ${describeError(e)}`); } finally { setRunning(false); }
  }

  return <div className={compact ? 'directory-offer is-compact' : 'directory-offer'}>
    <div className="grow" style={{ minWidth: 0 }}>
      <strong>Free repeater directory</strong>
      <p className="small muted">About 24,000 repeaters worldwide from HearHam, with locations, so the assistant can find repeaters near you or along a trip. About 10 MB, no account.</p>
    </div>
    <Button size="sm" variant="primary" loading={busy} disabled={busy} icon={<Download size={13} />} onClick={() => setConfirm(true)}>{busy ? 'Downloading…' : 'Download'}</Button>
    {confirm && <Dialog title="Download the HearHam directory?" onClose={() => setConfirm(false)}
      footer={<><Button onClick={() => setConfirm(false)}>Cancel</Button><Button variant="primary" icon={<Download size={14} />} onClick={() => void download()}>Download now</Button></>}>
      <p>Squawk downloads the repeater list from hearham.com once and keeps a copy on this computer. Press Refresh on the list later to update it.</p>
      <p className="small muted">HearHam says its data is free to use, including in applications. It is crowd-sourced, so some entries are out of date; check a repeater locally before relying on it.</p>
      <p className="small muted">No sign-in, cookies or personal data are sent, and your location never leaves this computer. HearHam sees your IP address, as with any download.</p>
    </Dialog>}
  </div>;
}
