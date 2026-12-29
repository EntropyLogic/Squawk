/** Settings: appearance, write policy, storage and audit, integrations, shortcuts, about. */
import { RotateCcw, Save } from 'lucide-react';
import type { StorageInfo } from '../services/repository';
import { Badge, Button, Callout, Checkbox, Input, Kbd, Pane, Segmented } from '../ui/kit';
import type { ThemeChoice } from '../ui/theme';
import { shortcut } from '../shell/Shell';

export const WRITE_POLICY_TEXT = 'Radio writes are limited to models that pass a supervised test (Baofeng BF-F8HP so far); AI hardware actions are not implemented; the Signal lab only receives.';

export function SettingsPage({ theme, onTheme, homeArea, onHomeArea, autoDirectory, onAutoDirectory, amateurTx, onAmateurTx, native, storage, backupCount, nativeMessage, onSnapshot, onReset, workers }: {
  theme: ThemeChoice; onTheme: (t: ThemeChoice) => void; homeArea: string; onHomeArea: (v: string) => void; autoDirectory: boolean; onAutoDirectory: (on: boolean) => void; amateurTx: boolean; onAmateurTx: (on: boolean) => void; native: boolean; storage: StorageInfo | null; backupCount: number; nativeMessage?: string;
  onSnapshot: () => void; onReset: () => void; workers: { name: string; purpose: string; state: string; tone: 'green' | 'amber' | 'neutral' | 'coral' }[];
}) {
  const sections = ['Appearance', 'Channels', 'Assistant', 'Write policy', 'Storage', 'Integrations', 'Shortcuts', 'About'];
  return <div className="settings">
    <nav className="settings-nav" aria-label="Settings sections">{sections.map(s => <a key={s} href={`#set-${s}`}>{s}</a>)}</nav>
    <div className="stack" style={{ gap: 16 }}>
      <Pane title="Appearance" id="set-Appearance">
        <div className="setting"><div className="label"><b>Theme</b><span>Follow the system, or always light or dark.</span></div>
          <Segmented label="Theme" value={theme} onChange={onTheme} options={[{ id: 'system', label: 'System' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]} /></div>
      </Pane>

      <Pane title="Channels" id="set-Channels">
        <div className="setting"><div className="label"><b>Amateur channels transmit too</b><span>New channels on amateur frequencies (10 m, 6 m, 2 m, 1.25 m, 70 cm, 33 cm, 23 cm; US band edges) transmit as well as receive: on the same frequency (simplex), or on a repeater's input and access tone from your repeater lists. Weather, marine, aviation and other non-amateur channels stay receive-only. You are responsible for transmitting only where your licence allows. Channels you already have are not changed.</span></div>
          <Checkbox label="Transmit on amateur channels" checked={amateurTx} onChange={e => onAmateurTx(e.target.checked)} /></div>
      </Pane>

      <Pane title="Assistant" id="set-Assistant">
        <div className="setting"><div className="label"><b>Your area</b><span>Used when you ask for repeaters near you. It stays on this computer: the assistant searches only the repeater lists you downloaded.</span></div>
          <Input size="sm" style={{ width: 220 }} aria-label="Your area (town and state)" placeholder="Town, state (e.g. Springfield, IL)" maxLength={60} value={homeArea} onChange={e => onHomeArea(e.target.value)} /></div>
        <div className="setting"><div className="label"><b>Free repeater directory</b><span>On first start, Squawk downloads the HearHam directory once (about 10 MB, no account) so the assistant can find repeaters. Update it later with Refresh in Assistant, Repeater lists.</span></div>
          <Checkbox label="Download on first start" checked={autoDirectory} onChange={e => onAutoDirectory(e.target.checked)} /></div>
      </Pane>

      <Pane title="Write policy" id="set-Write policy">
        <Callout tone="teal">{WRITE_POLICY_TEXT}</Callout>
        <div className="setting"><div className="label"><b>Radio writes</b><span>Enabled per model only after an operator-supervised write, read-back and recovery test on that radio, cable and OS.</span></div><Badge tone="amber">Baofeng BF-F8HP (under test)</Badge></div>
        <div className="setting"><div className="label"><b>DMR codeplug writes</b><span>Not available: no DMR radio has been tested.</span></div><Badge tone="coral">Disabled</Badge></div>
        <div className="setting"><div className="label"><b>Firmware and transmit</b><span>Squawk never flashes firmware. It transmits only when you send a message in Messages (through your Meshtastic node); the Signal lab only receives, and the assistant never sends.</span></div><Badge tone="amber">Only when you send</Badge></div>
        <div className="setting"><div className="label"><b>Network</b><span>The free repeater directory once on first start (switch above), and when you download or refresh a repeater list. Ollama is reached on this computer only.</span></div><Badge>Repeater lists only</Badge></div>
      </Pane>

      <Pane title="Storage" id="set-Storage">
        <div className="setting"><div className="label"><b>Profile storage</b><span>{storage?.detail ?? 'Loading…'}</span></div><Badge tone={native ? 'teal' : 'amber'}>{storage?.label ?? '…'}</Badge></div>
        {native && <div className="setting"><div className="label"><b>Audit log</b><span>Every save, read, approval and write is recorded in a hash chain.</span></div><Badge tone={storage?.auditIntact ? 'green' : 'coral'} dot>{storage?.auditIntact ? `Intact · ${storage.auditEntries ?? 0} entries` : 'Integrity check failed'}</Badge></div>}
        {native && <div className="setting"><div className="label"><b>Radio image backups</b><span>Originals read from radios or imported; never modified.</span></div><strong className="tabular">{storage?.deviceBackups ?? 0}</strong></div>}
        <div className="setting"><div className="label"><b>{native ? 'Frozen revisions of this profile' : 'Local draft snapshots'}</b><span>A snapshot is a profile revision, not a radio backup.</span></div><strong className="tabular">{backupCount}</strong><Button size="sm" icon={<Save size={13} />} onClick={onSnapshot}>Save snapshot</Button></div>
        <div className="setting"><div className="label"><b>Starter sample</b><span>{native ? 'Saves the starter sample as a new revision; earlier revisions are kept.' : 'Resets the demo profile; snapshots are kept.'}</span></div><Button size="sm" icon={<RotateCcw size={13} />} onClick={onReset}>Reset to sample</Button></div>
      </Pane>

      <Pane title="Integrations" id="set-Integrations">
        {workers.map(w => <div className="setting" key={w.name}><div className="label"><b>{w.name}</b><span>{w.purpose}</span></div><Badge tone={w.tone} dot>{w.state}</Badge></div>)}
        {nativeMessage && <p className="faint small">Native shell: {nativeMessage}</p>}
      </Pane>

      <Pane title="Shortcuts" id="set-Shortcuts">
        <dl className="kv">
          <dt>Command palette</dt><dd><Kbd>{shortcut('K')}</Kbd></dd>
          <dt>Go to a page</dt><dd><Kbd>{shortcut('1')}</Kbd> … <Kbd>{shortcut('8')}</Kbd></dd>
          <dt>Settings</dt><dd><Kbd>{shortcut(',')}</Kbd></dd>
          <dt>Collapse the sidebar</dt><dd><Kbd>{shortcut('\\')}</Kbd></dd>
          <dt>Show or hide the inspector (library)</dt><dd><Kbd>{shortcut('I')}</Kbd></dd>
          <dt>Undo, redo (library)</dt><dd><Kbd>{shortcut('Z')}</Kbd> <Kbd>{shortcut('⇧Z')}</Kbd></dd>
          <dt>Channel grid</dt><dd><Kbd>↑</Kbd> <Kbd>↓</Kbd> move · <Kbd>Space</Kbd> select · <Kbd>⇧</Kbd>+arrows extend · <Kbd>{shortcut('A')}</Kbd> all · <Kbd>Enter</Kbd> inspect · <Kbd>Delete</Kbd> remove</dd>
        </dl>
      </Pane>

      <Pane title="About" id="set-About">
        <dl className="kv"><dt>Version</dt><dd>Squawk 0.1.0, developer preview</dd><dt>Project status</dt><dd>Phases 0–4 (foundation, analog, DMR, local assistant, SDR) are merged; phase 5 (community) is next. Physical radio tests: the BF-F8HP read passed; its supervised write is next.</dd><dt>Licence</dt><dd>GPL-3.0-only. Upstream projects keep their own licences (docs/LICENSING.md).</dd><dt>Fonts</dt><dd>Inter, Space Grotesk, IBM Plex Mono (SIL Open Font License)</dd><dt>Docs</dt><dd>Design decisions, safety rules and test evidence live in <code>docs/</code>.</dd></dl>
      </Pane>
    </div>
  </div>;
}
