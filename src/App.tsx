/**
 * Squawk app: profile state, persistence and the native clients, rendered in the workstation
 * shell (docs/design/UI-REDESIGN.md). Pages receive data and callbacks; the Rust core stays
 * authoritative for everything that touches devices.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Headphones, MessagesSquare } from 'lucide-react';
import { DEMO_PROFILE } from './domain/fixtures';
import { applyPlan, makeDemoPlan } from './domain/agent';
import type { AgentPlan, Channel, RadioProfile } from './domain/types';
import { validateProfile } from './domain/validation';
import { exportProfile } from './services/storage';
import { createRepository, isNativeShell, tauriInvoke, type ProfileRepository, type SaveStatus, type StorageInfo } from './services/repository';
import { DmrClient, RadioClient, type ModelInfo, type ProfileSummary } from './services/radio';
import { DigitalPage } from './dmr/DigitalPage';
import { AssistantPage } from './assistant/AssistantPage';
import { AgentClient, type Suggestion, type TuneSuggestion, type UiContext } from './services/agent';
import { AssistantProvider, useAssistant } from './assistant/session';
import { Copilot } from './assistant/Copilot';
import { SourcesClient, type RepeaterHit } from './services/sources';
import { DirectoryOffer, readAutoDirectory, useFirstRunDirectory, writeAutoDirectory } from './assistant/RepeaterDirectory';
import { RadiosPage } from './radio/RadiosPage';
import { TxDialog } from './radio/TxDialog';
import { describeError } from './domain/adapterErrors';
import { SignalLab } from './sdr/SignalLab';
import { SdrClient, tauriListen } from './services/sdr';
import { MeshClient, meshListen } from './services/mesh';
import { MessagesPage, type MessagesRequest } from './messages/MessagesPage';
import { Shell, NAV, type Command, type Page, type StatusItem } from './shell/Shell';
import { Badge, EmptyState, Button, Progress, Resizer, usePaneWidth, useToasts } from './ui/kit';
import { useTheme } from './ui/theme';
import { LibraryPage } from './library/LibraryPage';
import { SendToRadioDialog } from './library/SendToRadio';
import { ListModelDialog, NewListDialog, useModelFeatures } from './library/NewListDialog';
import { TeamPlanDialog } from './library/TeamPlanDialog';
import { TeamShareDialog } from './library/TeamShareDialog';
import { modelName } from './radio/ModelPicker';
import { fitReport } from './domain/fit';
import { useSideList } from './library/useSideList';
import { copyIntoList } from './domain/listCopy';
import { simplexTx } from './domain/bands';
import { amateurTxDefault, setAmateurTxDefault } from './services/prefs';
import { OverviewPage } from './pages/OverviewPage';
// Loaded on demand: it carries the 574-model CHIRP catalogue, which the rest of the app never needs.
const CompatibilityPage = lazy(() => import('./pages/CompatibilityPage').then(m => ({ default: m.CompatibilityPage })));
import { SettingsPage, WRITE_POLICY_TEXT } from './pages/SettingsPage';
import { AssistantDemo } from './pages/AssistantDemo';

/** Approved brand files used by the shell (tests/assets checks these references). */
const BRAND = { lockup: '/brand/squawk-logo-horizontal-white-type.svg', parrot: '/brand/squawk-parrot-full-color.svg', mark: '/brand/squawk-parrot-flat.svg' };

type NativeStatus = { app: string; version?: string; storage?: string; hardwareWritesEnabled: boolean; driverBackendsConnected: boolean; message: string };
type WorkerState = { ready: boolean; label: string } | null;

export default function App() {
  const { push: notify } = useToasts();
  const [theme, setTheme] = useTheme();
  const [page, setPage] = useState<Page>('Overview');
  const [profile, setProfile] = useState<RadioProfile>(() => structuredClone(DEMO_PROFILE));
  const [backupCount, setBackupCount] = useState(0);
  const [repo, setRepo] = useState<ProfileRepository | null>(null);
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus | null>(null);
  const [radioClient, setRadioClient] = useState<RadioClient | null>(null);
  const [dmrClient, setDmrClient] = useState<DmrClient | null>(null);
  const [agentClient, setAgentClient] = useState<AgentClient | null>(null);
  const [sourcesClient, setSourcesClient] = useState<SourcesClient | null>(null);
  /** How many repeater lists the user has (null until known); the parrot offers the free directory at 0. */
  const [sourceCount, setSourceCount] = useState<number | null>(null);
  /** The user's area from Settings, for "repeaters near me". Kept in this browser profile only. */
  const [homeArea, setHomeArea] = useState(() => { try { return localStorage.getItem(AREA_KEY) ?? ''; } catch { return ''; } });
  const [sdrClient, setSdrClient] = useState<SdrClient | null>(null);
  const [meshClient, setMeshClient] = useState<MeshClient | null>(null);
  const [txChannel, setTxChannel] = useState<Channel | null>(null);
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  /** A radio profile whose write preview My radios should open (from the library's button). */
  const [previewRequest, setPreviewRequest] = useState<string | null>(null);
  const [nativeStatus, setNativeStatus] = useState<NativeStatus | null>(null);
  const [chirpState, setChirpState] = useState<WorkerState>(null);
  const [dmrState, setDmrState] = useState<WorkerState>(null);
  const [sdrBadge, setSdrBadge] = useState<{ label: string; tone: string } | null>(null);
  const issues = useMemo(() => validateProfile(profile), [profile]);
  // What the assistant may be told about the user's view (checked again by the core).
  const [selectedChannels, setSelectedChannels] = useState<string[]>([]);
  const [digitalView, setDigitalView] = useState<string | undefined>();
  const [sdrContext, setSdrContext] = useState<UiContext['sdr']>();
  /** A frequency the user chose to open from an assistant suggestion (the Signal lab only fills it in). */
  const [tuneRequest, setTuneRequest] = useState<{ hz: number; mode: TuneSuggestion['mode']; nonce: number } | null>(null);
  const [messagesRequest, setMessagesRequest] = useState<MessagesRequest | null>(null);
  const [meshConversation, setMeshConversation] = useState<string | null>(null);
  /** The radio profile whose channels are open in the editor panel on My radios. */
  const [radioEditor, setRadioEditor] = useState<string | null>(null);
  const editorOpen = page === 'Radios' && radioEditor !== null && radioEditor === profile.id;
  /** Channels the user chose to send to a radio profile (the dialog is open while set). */
  const [sendChannels, setSendChannels] = useState<Channel[] | null>(null);
  /** Channel lists (desktop app): every stored profile, the New list dialog, the radio-model dialog. */
  const [lists, setLists] = useState<ProfileSummary[]>([]);
  const [newList, setNewList] = useState(false);
  const [newTeam, setNewTeam] = useState(false);
  const [sharing, setSharing] = useState<{ name: string; channels: Channel[] } | null>(null);
  const [choosingModel, setChoosingModel] = useState(false);
  const [models, setModels] = useState<ModelInfo[] | null>(null);

  // ---- undo / redo (library edits) -----------------------------------------------------
  const past = useRef<RadioProfile[]>([]);
  const future = useRef<RadioProfile[]>([]);
  const [, bump] = useState(0);
  const resetHistory = () => { past.current = []; future.current = []; bump(x => x + 1); };
  const editProfile = useCallback((next: RadioProfile, message?: string) => {
    setProfile(cur => { past.current = [...past.current.slice(-99), cur]; future.current = []; return next; });
    bump(x => x + 1);
    if (message) notify(message);
  }, [notify]);
  const undo = useCallback(() => {
    const prev = past.current.pop(); if (!prev) return;
    setProfile(cur => { future.current.push(cur); return { ...prev, revision: cur.revision + 1, updatedAt: new Date().toISOString() }; });
    bump(x => x + 1); notify('Undid the last change.', 'info');
  }, [notify]);
  const redo = useCallback(() => {
    const next = future.current.pop(); if (!next) return;
    setProfile(cur => { past.current.push(cur); return { ...next, revision: cur.revision + 1, updatedAt: new Date().toISOString() }; });
    bump(x => x + 1); notify('Redid the change.', 'info');
  }, [notify]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(page === 'Library' || editorOpen) || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      e.preventDefault(); if (e.shiftKey) redo(); else undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [page, editorOpen, undo, redo]);

  // ---- persistence and clients ------------------------------------------------------------
  const native = repo?.backend === 'native-sqlite';
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await createRepository(readLastList());
        if (isNativeShell()) { const invoke = await tauriInvoke(); setRadioClient(new RadioClient(invoke)); setDmrClient(new DmrClient(invoke)); setAgentClient(new AgentClient(invoke)); setSourcesClient(new SourcesClient(invoke)); setSdrClient(new SdrClient(invoke, await tauriListen())); setMeshClient(new MeshClient(invoke, await meshListen())); }
        const loaded = await r.load();
        if (!live) return;
        setProfile(loaded.profile);
        setRepo(r);
        if (loaded.notice) notify(loaded.notice);
        r.info().then(setStorageInfo).catch(() => setStorageInfo(null));
        r.listSnapshots().then(list => setBackupCount(list.length)).catch(() => undefined);
      } catch (error) {
        if (live) notify(`Storage unavailable: ${describeError(error)}`, 'error');
      }
    })();
    return () => { live = false; };
  }, [notify]);
  useEffect(() => {
    if (!repo) return;
    const timer = setTimeout(() => { repo.save(profile).then(setSaveStatus); }, repo.backend === 'native-sqlite' ? 400 : 0);
    return () => clearTimeout(timer);
  }, [profile, repo]);
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    import('@tauri-apps/api/core').then(({ invoke }) => invoke<NativeStatus>('native_status')).then(setNativeStatus).catch(() => setNativeStatus(null));
  }, []);
  useEffect(() => { if (saveStatus?.state === 'error') notify(`Not saved: ${saveStatus.error.title}`, 'error'); }, [saveStatus, notify]);

  async function createBackup() {
    if (!repo) return;
    try {
      const meta = await repo.snapshot(profile);
      setBackupCount((await repo.listSnapshots()).length);
      notify(meta.sha256
        ? `Revision ${meta.revision} frozen in the local database (SHA-256 ${meta.sha256.slice(0, 12)}…). This is not a radio EEPROM backup.`
        : 'Local profile snapshot saved in this browser. This is not a radio EEPROM backup.', 'success');
      repo.info().then(setStorageInfo).catch(() => undefined);
    } catch (error) { notify(`Snapshot not saved: ${describeError(error)}`, 'error'); }
  }
  async function openProfile(profileId: string, target: Page = 'Library', quiet = false) {
    if (!repo?.switchTo) return;
    try {
      const r = await repo.switchTo(profileId);
      setProfile(r.profile); setPlan(null); setPage(target); resetHistory();
      if (!quiet) notify(`Editing “${r.profile.name}”. Changes stay in the local database until you preview and approve a write.`);
      if (!profileId.startsWith('radio-')) rememberList(profileId);
      repo.listSnapshots().then(list => setBackupCount(list.length)).catch(() => undefined);
    } catch (error) { notify(`Could not open that profile: ${describeError(error)}`, 'error'); }
  }
  const hasChannel = (c: Channel) => profile.channels.some(x => Math.round(x.rxMHz * 1e6) === Math.round(c.rxMHz * 1e6) && x.mode === c.mode);
  /** "Add" on a repeater from the user's lists (transmitting on its listed input if amateur), as a normal local edit. */
  function addListenChannel(c: Channel, from: RepeaterHit) {
    if (hasChannel(c)) { notify(`A ${c.mode} channel at ${c.rxMHz.toFixed(4)} MHz already exists.`); return; }
    editProfile({ ...profile, channels: [...profile.channels, c], revision: profile.revision + 1, updatedAt: new Date().toISOString() },
      c.txMHz !== null ? `Added “${c.name}” from ${from.sourceName} (row ${from.row}): receive ${c.rxMHz.toFixed(4)}, transmit ${c.txMHz.toFixed(4)} MHz from the list. Lists can be out of date; check it before you transmit.`
        : `Added receive-only channel “${c.name}” from ${from.sourceName} (row ${from.row}). Repeater lists can be out of date.`);
  }
  function addSdrChannel(heard: Channel) {
    // The Signal lab only receives; the channel it saves transmits too on an amateur frequency (ADR-008).
    const tx = simplexTx(heard.rxMHz, amateurTxDefault());
    const c: Channel = { ...heard, txMHz: tx };
    if (hasChannel(c)) { notify(`A ${c.mode} channel at ${c.rxMHz.toFixed(4)} MHz already exists.`); return; }
    editProfile({ ...profile, channels: [...profile.channels, c], revision: profile.revision + 1, updatedAt: new Date().toISOString() },
      tx !== null ? `Added “${c.name}” (${c.mode}) from the Signal lab, transmitting and receiving on ${c.rxMHz.toFixed(4)} MHz (simplex). If it's a repeater's output, set its input in the inspector.` : `Added receive-only channel “${c.name}” (${c.mode}) from the Signal lab.`);
  }
  /** The core saved an approved assistant change: reload it so local edits continue from that revision. */
  async function adoptStored(p: RadioProfile) {
    resetHistory();
    if (!repo?.switchTo) { setProfile(p); return; }
    const r = await repo.switchTo(p.id);
    setProfile(r.profile);
    repo.listSnapshots().then(list => setBackupCount(list.length)).catch(() => undefined);
  }
  function submitAssistant(input: string) {
    const draft = makeDemoPlan(input, profile);
    setPlan(draft);
    if (draft) notify('Proposal generated locally by the demo parser; review it before applying.');
  }
  function acceptPlan() {
    if (!plan) return;
    try { editProfile(applyPlan(profile, plan), 'Approved proposal applied to the local draft only. No device write occurred.'); setPlan(null); }
    catch (error) { notify(error instanceof Error ? error.message : 'Could not apply the plan.', 'error'); }
  }
  async function reset() {
    if (!repo) return;
    try {
      const initial = await repo.reset(profile);
      setProfile(initial); setPlan(null); resetHistory(); rememberList(initial.id);
      notify(native ? 'Starter sample saved as a new revision; earlier revisions are kept.' : 'Starter demo profile reset; existing demo snapshots preserved.', 'success');
    } catch (error) { notify(`Reset failed: ${describeError(error)}`, 'error'); }
  }
  const radioBound = !!repo?.activeProfileId.startsWith('radio-');
  async function previewWrite() { if (!repo) return; await repo.flush?.(); setRadioEditor(null); setPreviewRequest(repo.activeProfileId); setPage('Radios'); }
  /**
   * My radios: open a radio profile's channels in the editor panel. The radio's profile becomes
   * the open one while it is edited there, but the Channel library keeps the user's own
   * collection: leaving My radios, or closing the panel, switches back to the profile the
   * library showed before. Only "Open in library" (an explicit choice) keeps the radio open there.
   */
  const libraryReturn = useRef<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  async function editInRadios(profileId: string) {
    if (profile.id !== profileId) {
      if (libraryReturn.current === null) libraryReturn.current = profile.id;
      await openProfile(profileId, 'Radios', true);
    }
    setRadioEditor(profileId);
  }
  async function restoreLibraryProfile(target: Page) {
    const id = libraryReturn.current;
    libraryReturn.current = null;
    if (!id || id === profile.id) return;
    setRestoring(true);
    try { await openProfile(id, target, true); } finally { setRestoring(false); }
  }
  useEffect(() => { if (page !== 'Radios' && libraryReturn.current) void restoreLibraryProfile(page); }, [page]);
  /** True while the library's profile is being put back (pages that show it wait a moment). */
  const switchingBack = restoring || (page !== 'Radios' && libraryReturn.current !== null && libraryReturn.current !== profile.id);

  // ---- assistant context ------------------------------------------------------------------------
  /** Bumped when a list is added outside the lists panel, so an open panel reloads. */
  const [sourcesRevision, setSourcesRevision] = useState(0);
  useEffect(() => { if (sourcesClient) sourcesClient.list().then(s => setSourceCount(s.length), () => setSourceCount(null)); }, [sourcesClient, sourcesRevision]);
  const directoryReady = useCallback(() => setSourcesRevision(r => r + 1), []);
  const directoryDownloading = useFirstRunDirectory(sourcesClient, sourceCount, notify, directoryReady);
  const [autoDirectory, setAutoDirectory] = useState(() => readAutoDirectory() !== 'off');
  const [amateurTx, setAmateurTx] = useState(amateurTxDefault);
  const changeAmateurTx = useCallback((on: boolean) => { setAmateurTx(on); setAmateurTxDefault(on); }, []);
  const changeAutoDirectory = useCallback((on: boolean) => { setAutoDirectory(on); writeAutoDirectory(on ? 'on' : 'off'); }, []);
  const changeHomeArea = useCallback((v: string) => {
    setHomeArea(v);
    try { if (v.trim()) localStorage.setItem(AREA_KEY, v); else localStorage.removeItem(AREA_KEY); } catch { /* convenience only */ }
  }, []);
  const uiContext = useMemo<UiContext>(() => ({
    page,
    ...((page === 'Library' || editorOpen) && selectedChannels.length ? { selectedChannelIds: selectedChannels.slice(0, 50) } : {}),
    ...(page === 'Digital' && digitalView ? { digitalView } : {}),
    ...(sdrContext ? { sdr: sdrContext } : {}),
    ...(homeArea.trim() ? { homeArea: homeArea.trim().slice(0, 60) } : {}),
    amateurTx,
    ...(page === 'Messages' && meshConversation ? { conversationId: meshConversation } : {}),
  }), [page, editorOpen, selectedChannels, digitalView, sdrContext, homeArea, amateurTx, meshConversation]);
  const contextRef = useRef(uiContext);
  contextRef.current = uiContext;
  const getContext = useCallback(() => contextRef.current, []);
  const selected = profile.channels.filter(c => selectedChannels.includes(c.id));
  const contextLabel = [PAGE_LABEL[page], (page === 'Library' || editorOpen) && selected.length ? (selected.length === 1 ? `“${selected[0].name}” selected` : `${selected.length} channels selected`) : null,
    page === 'Signal Lab' && sdrContext ? (sdrContext.running ? 'receiver running' : 'receiver stopped') : null,
    page === 'Messages' && meshConversation ? 'the open conversation’s name and delivery state (not its messages)' : null, `“${profile.name}”`, homeArea.trim() ? `your area (${homeArea.trim().slice(0, 60)})` : null].filter(Boolean).join(' · ');
  const prompts = useMemo(() => {
    const one = page === 'Library' && selected.length === 1 ? selected[0] : null;
    switch (page) {
      case 'Library': return one ? [`Explain the settings of “${one.name}”`, `Tune the Signal lab to “${one.name}”`, 'Organise my channels into zones by band']
        : ['Find repeaters near me', 'Add the NOAA weather channels', 'Organise my channels into zones by band', 'What’s the difference between CTCSS and DCS?'];
      case 'Digital': return ['Explain colour codes and time slots', 'Create a zone called Local Repeaters', 'What is an RX group list for?'];
      case 'Signal Lab': return sdrContext?.listenHz ? ['Save this frequency as a channel', 'What’s the difference between WFM and NFM?', 'Tune to 162.550 MHz in NFM']
        : ['Tune to 162.550 MHz in NFM', 'What’s the difference between WFM and NFM?'];
      case 'Messages': return meshConversation ? ['Why did my last message fail?', 'Help me write a reply', 'How do private groups work?', 'Who has my node heard recently?']
        : ['How do private groups work?', 'Who has my node heard recently?', 'Set up a private group called Ridge crew', 'What does “Relayed” mean?'];
      case 'Radios': return ['Which of my radios can Squawk write to?', 'What does a write plan check before writing?', 'What is a codeplug backup?'];
      default: return ['Find repeaters near me', 'Build me a channel list for a road trip', 'Add a receive-only channel at 146.520 MHz called National Calling', 'Which of my radios can Squawk write to?'];
    }
  }, [page, selected, sdrContext, meshConversation]);
  /** The user pressed one of the assistant's buttons: open the place it names, filled in. Nothing is sent or written. */
  const onSuggestion = useCallback((s: Suggestion) => {
    if (s.kind === 'tune') {
      setTuneRequest({ hz: s.hz, mode: s.mode, nonce: Date.now() });
      setPage('Signal Lab');
      notify(`Signal lab set to ${s.label}. Press Start to listen; Squawk only receives.`, 'info');
      return;
    }
    if (!native || !meshClient) { notify('Messages runs in the desktop app.', 'info'); return; }
    setMessagesRequest({ ...s, nonce: Date.now() });
    setPage('Messages');
  }, [notify, native, meshClient]);

  // ---- channel lists ----------------------------------------------------------------------
  const refreshLists = useCallback(() => { radioClient?.profiles().then(setLists, () => undefined); }, [radioClient]);
  useEffect(() => { if (page === 'Library') refreshLists(); }, [page, refreshLists, profile.id]);
  // The radio model list (CHIRP), for choosing the radio a list is for: loaded once, when needed.
  useEffect(() => { if (native && radioClient && models === null && (page === 'Library' || newList || sharing)) radioClient.models().then(setModels, () => setModels([])); }, [native, radioClient, models, page, newList, sharing]);
  const listModel = profile.targetRadioModel && models?.some(m => m.id === profile.targetRadioModel) ? profile.targetRadioModel : '';
  const { features: listFeatures, loading: listFeaturesLoading } = useModelFeatures(radioBound ? null : radioClient, listModel);
  const listFit = useMemo(() => listFeatures ? fitReport(profile.channels, listFeatures) : null, [listFeatures, profile.channels]);
  const labelFor = (id: string | null | undefined) => {
    if (!id || id === DEMO_PROFILE.targetRadioModel) return null;
    const m = models?.find(x => x.id === id);
    return m ? modelName(m) : id.replace(/^qdmr:/, '').replace(/_/g, ' ');
  };
  const modelLabel = labelFor(profile.targetRadioModel);
  /** A new list opens beside the one you are in, so channels can be copied across. */
  async function createList(p: RadioProfile) {
    if (!radioClient) return;
    await radioClient.saveProfile(p, null);
    setNewList(false); setPage('Library'); await side.show(p); refreshLists();
    notify(`Created “${p.name}”${p.channels.length ? ` with ${p.channels.length} channels` : ''}, beside “${profile.name}”. Drag or copy channels across, or choose Make main to work in it.`, 'success');
  }

  // ---- a second list beside the main one (the same library grid, its own history and autosave) --
  const side = useSideList(radioClient, notify, refreshLists);
  const beside = side.profile;
  const newChannelId = () => `sq-${Math.random().toString(36).slice(2, 10)}`;
  const copiedText = (n: number, already: number, to: string) => `Copied ${n} channel${n === 1 ? '' : 's'} to “${to}”${already ? `; ${already} ${already === 1 ? 'was' : 'were'} already there` : ''}.`;
  function copyToBeside(chs: Channel[]) {
    if (!beside) return;
    const r = copyIntoList(beside, chs, newChannelId);
    if (!r.copied.length) { notify(`Already in “${beside.name}”.`); return; }
    side.edit(r.next, copiedText(r.copied.length, r.already, beside.name));
  }
  function copyToMain(chs: Channel[]) {
    const r = copyIntoList(profile, chs, newChannelId);
    if (!r.copied.length) { notify(`Already in “${profile.name}”.`); return; }
    editProfile(r.next, copiedText(r.copied.length, r.already, profile.name));
  }
  async function makeBesideMain() {
    if (!beside) return;
    const other = profile.id, target = beside.id;
    await side.close();
    await openProfile(target, 'Library', true);
    await side.open(other);
  }
  function openSideBySide() {
    const other = lists.find(l => !l.id.startsWith('radio-') && l.id !== profile.id);
    if (other) void side.open(other.id); else setNewList(true);
  }
  // The main grid switched to the list that was beside it: one copy of it is enough.
  const closeSide = side.close;
  useEffect(() => { if (beside && beside.id === profile.id) void closeSide(); }, [beside, profile.id, closeSide]);
  const besideModel = beside?.targetRadioModel && models?.some(m => m.id === beside.targetRadioModel) ? beside.targetRadioModel : '';
  const { features: besideFeatures, loading: besideFeaturesLoading } = useModelFeatures(beside ? radioClient : null, besideModel);
  const besideFit = useMemo(() => beside && besideFeatures ? fitReport(beside.channels, besideFeatures) : null, [beside, besideFeatures]);
  /**
   * Side by side, channel details are one column to the right of both lists (open by default,
   * like the single list's inspector), showing the channel you last selected in either list.
   */
  const [details, setDetails] = useState<{ open: boolean; side: 'main' | 'beside' }>({ open: true, side: 'main' });
  const [detailsSlot, setDetailsSlot] = useState<HTMLDivElement | null>(null);
  const [detailsW, setDetailsW] = usePaneWidth('squawk.details.w', 340, 280, 520);
  const drawerFor = (which: 'main' | 'beside') => ({
    open: details.open && details.side === which, anyOpen: details.open, container: detailsSlot,
    onOpen: () => setDetails({ open: true, side: which }),
    onClose: () => setDetails(d => ({ ...d, open: false })),
    onActivate: () => setDetails(d => d.open && d.side !== which ? { open: true, side: which } : d),
  });
  /** Which list a transmit dialog or radio-model dialog is for. */
  const [txFor, setTxFor] = useState<'main' | 'beside'>('main');
  const [modelFor, setModelFor] = useState<'main' | 'beside'>('main');

  function renameList(name: string) {
    editProfile({ ...profile, name, revision: profile.revision + 1, updatedAt: new Date().toISOString() }, `Renamed the list to “${name}”.`);
    setLists(ls => ls.map(l => l.id === profile.id ? { ...l, name } : l));
  }
  function setListRadio(model: string) {
    editProfile({ ...profile, targetRadioModel: model || null, revision: profile.revision + 1, updatedAt: new Date().toISOString() },
      model ? `“${profile.name}” is now for the ${models?.find(m => m.id === model) ? modelName(models.find(m => m.id === model)!) : model}. Channels it can't hold are marked.` : `“${profile.name}” is no longer for a particular radio.`);
  }
  const listBar = native && repo?.create ? {
    name: profile.name, currentId: profile.id, radioBound, modelLabel,
    lists: lists.filter(l => !l.id.startsWith('radio-') || l.id === profile.id),
    fit: radioBound ? null : listFit ?? (listModel && listFeaturesLoading ? 'loading' as const : modelLabel ? 'unknown' as const : null),
    onSwitch: (id: string) => void openProfile(id, 'Library'), onNew: () => setNewList(true), onRename: renameList,
    onNewTeam: () => setNewTeam(true),
    onShare: profile.channels.length ? () => setSharing({ name: profile.name, channels: profile.channels }) : undefined,
    onChooseModel: !radioBound && models?.length ? () => { setModelFor('main'); setChoosingModel(true); } : undefined,
    onSendList: radioClient && profile.channels.length ? () => { void repo?.flush?.(); setSendChannels(profile.channels); } : undefined,
    onSideBySide: beside ? undefined : openSideBySide,
  } : undefined;

  const libraryProps = {
    profile, onChange: editProfile, canUndo: past.current.length > 0, canRedo: future.current.length > 0, onUndo: undo, onRedo: redo,
    radioBound, onPreviewWrite: previewWrite, onSnapshot: createBackup, onExport: () => exportProfile(profile), onSetTransmit: (c: Channel) => { setTxFor('main'); setTxChannel(c); },
    onOpenDigital: () => setPage('Digital'), notify, onSelectionChange: setSelectedChannels,
    onSendToRadio: native && radioClient ? (chs: Channel[]) => { void repo?.flush?.(); setSendChannels(chs); } : undefined,
    repeaterSearch: sourcesClient ? { client: sourcesClient, homeArea, downloading: directoryDownloading, onDirectoryReady: directoryReady } : undefined,
    listBar,
  };

  // ---- shell: commands, status, context ------------------------------------------------------
  const commands: Command[] = [
    ...NAV.flatMap(g => g.items).map(i => ({ id: `go-${i.id}`, group: 'Go to', label: i.label, shortcut: `⌘${i.key}`, run: () => setPage(i.id) })),
    { id: 'go-settings', group: 'Go to', label: 'Settings', shortcut: '⌘,', run: () => setPage('Settings') },
    ...(listBar ? [{ id: 'new-list', group: 'Profile', label: 'New channel list…', run: () => setNewList(true) }] : []),
    { id: 'snapshot', group: 'Profile', label: 'Save a snapshot of this profile', run: createBackup },
    { id: 'export', group: 'Profile', label: 'Export this profile as JSON', run: () => exportProfile(profile) },
    ...(radioBound ? [{ id: 'preview', group: 'Profile', label: 'Preview a write to the radio', run: previewWrite }] : []),
    { id: 'undo', group: 'Profile', label: 'Undo the last library change', shortcut: '⌘Z', run: undo },
    { id: 'redo', group: 'Profile', label: 'Redo the last undone change', shortcut: '⇧⌘Z', run: redo },
    { id: 'read', group: 'Radios', label: 'Read a radio or import an image', run: () => setPage('Radios') },
    { id: 'radio-write', group: 'Radios', label: 'Write plans and radio writes (My radios)', run: () => setPage('Radios') },
    { id: 'radio-backups', group: 'Radios', label: 'Original radio backups and restore', run: () => setPage('Radios') },
    { id: 'dmr-write', group: 'Radios', label: 'DMR codeplug write plan (Digital studio)', run: () => setPage('Digital') },
    { id: 'compat', group: 'Radios', label: 'Is my radio supported? (Compatibility)', run: () => setPage('Compatibility') },
    { id: 'sdr', group: 'Radios', label: 'Listen with an SDR receiver', run: () => setPage('Signal Lab') },
    { id: 'policy', group: 'Safety', label: 'Write policy: what Squawk may write', run: () => setPage('Settings') },
    { id: 'ask', group: 'Assistant', label: 'Ask Squawk (the parrot)', shortcut: '⌘J', run: () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, ctrlKey: !/Mac/.test(navigator.platform) })) },
    { id: 'theme-system', group: 'Appearance', label: 'Theme: follow the system', run: () => setTheme('system') },
    { id: 'theme-light', group: 'Appearance', label: 'Theme: light', run: () => setTheme('light') },
    { id: 'theme-dark', group: 'Appearance', label: 'Theme: dark', run: () => setTheme('dark') },
  ];
  const errorCount = issues.filter(i => i.level === 'error').length;
  const saveLabel = !repo ? 'Loading…' : saveStatus?.state === 'saved' ? `Saved · revision ${profile.revision}` : saveStatus?.state === 'skipped-invalid' ? 'Not saved: fix errors' : saveStatus?.state === 'error' ? 'Not saved' : `Revision ${profile.revision}`;
  const status: StatusItem[] = [
    { id: 'save', label: <><span className={`dot ${saveStatus?.state === 'saved' ? 'dot-green' : saveStatus ? 'dot-coral' : ''}`} />{saveLabel}</>, title: errorCount ? `${errorCount} validation errors` : 'Profile saved automatically', onClick: () => setPage('Library') },
    { id: 'store', label: native ? <>{storageInfo?.auditIntact === false ? 'Audit check failed' : 'Local database'}</> : 'Browser storage (demo)', title: storageInfo?.detail, onClick: () => setPage('Settings') },
    ...(native ? [
      { id: 'chirp', label: <>CHIRP <strong>{chirpState ? (chirpState.ready ? 'ready' : 'not set up') : '—'}</strong></>, title: chirpState?.label ?? 'Checked when you open My radios', onClick: () => setPage('Radios') },
      { id: 'qdmr', label: <>QDMR <strong>{dmrState ? (dmrState.ready ? 'ready' : 'not set up') : '—'}</strong></>, title: dmrState?.label ?? 'Checked when you open Digital studio', onClick: () => setPage('Digital') },
      { id: 'sdr', label: <><Activity size={11} />SDR <strong>{sdrBadge?.label.toLowerCase() ?? 'idle'}</strong></>, onClick: () => setPage('Signal Lab') },
    ] : []),
  ];
  const policy: StatusItem = native
    ? { id: 'policy', label: 'Writes: tested models only', title: WRITE_POLICY_TEXT, onClick: () => setPage('Settings') }
    : { id: 'policy', label: 'Browser preview · Hardware access disabled', title: 'The browser preview cannot reach radios, SDRs or the local model. ' + WRITE_POLICY_TEXT, onClick: () => setPage('Settings') };
  const context = page === 'Library' || page === 'Digital'
    ? <>{profile.name} · revision {profile.revision}{radioBound && profile.targetRadioModel ? ` · ${profile.targetRadioModel}` : ''}</> : undefined;

  return <AssistantProvider client={native ? agentClient : null} profile={profile} flush={async () => { await repo?.flush?.(); }} onApplied={adoptStored} notify={notify} context={getContext}>
  <Shell page={page} onNavigate={setPage} context={context} theme={theme} onTheme={setTheme} commands={commands} status={status} policy={policy}
    brand={BRAND} profileChip={{ name: profile.name, sub: `${profile.channels.length} channels · rev ${profile.revision}`, onClick: () => setPage('Library') }}
    actions={page === 'Library' && errorCount > 0 ? <Badge tone="coral" dot>{errorCount} validation error{errorCount === 1 ? '' : 's'}</Badge> : undefined}>
    {switchingBack && (page === 'Overview' || page === 'Library' || page === 'Digital') && <div className="work-pad"><Progress label="Opening your channel library" indeterminate /></div>}
    {page === 'Overview' && !switchingBack && <OverviewPage profile={profile} native={native} radio={radioClient} sdr={sdrClient} onNavigate={setPage} onOpenProfile={id => openProfile(id)} backupCount={backupCount} heroImage={BRAND.parrot} />}
    {page === 'Radios' && <RadiosPage client={radioClient} onOpenProfile={id => { libraryReturn.current = null; setRadioEditor(null); void openProfile(id); }} notify={notify} previewRequest={previewRequest} onPreviewHandled={() => setPreviewRequest(null)}
      onEditProfile={id => void editInRadios(id)} onCloseEditor={() => { setRadioEditor(null); void restoreLibraryProfile('Radios'); }}
      editor={editorOpen ? { id: profile.id, name: profile.name, revision: profile.revision, model: profile.targetRadioModel ?? null, node: <LibraryPage {...libraryProps} embedded />, onPreviewWrite: () => void previewWrite() } : null}
      onStatus={s => setChirpState({ ready: s.ready, label: s.upstream ? `${s.upstream.name} ${s.upstream.version?.slice(0, 7) ?? ''}` : s.missing.join('; ') })} />}
    {page === 'Library' && !switchingBack && (beside
      ? <div className="library-split">
          <LibraryPage {...libraryProps} onNavigate={setPage} inspectorClosed drawer={drawerFor('main')} copyTarget={{ name: beside.name, onCopy: copyToBeside }} onDropChannels={copyToMain} />
          <div className="library-split-side">
            <LibraryPage key={beside.id} side="beside" inspectorClosed drawer={drawerFor('beside')} profile={beside} onChange={side.edit} canUndo={side.canUndo} canRedo={side.canRedo} onUndo={side.undo} onRedo={side.redo}
              radioBound={false} onPreviewWrite={() => undefined} onSnapshot={() => undefined} onExport={() => exportProfile(beside)}
              onSetTransmit={c => { setTxFor('beside'); setTxChannel(c); }} onOpenDigital={() => notify(`Make “${beside.name}” the main list to edit its DMR settings in the Digital studio.`)}
              notify={notify} onSendToRadio={libraryProps.onSendToRadio} repeaterSearch={libraryProps.repeaterSearch}
              copyTarget={{ name: profile.name, onCopy: copyToMain }} onDropChannels={copyToBeside}
              listBar={{ name: beside.name, currentId: beside.id, radioBound: false, modelLabel: labelFor(beside.targetRadioModel),
                lists: lists.filter(l => !l.id.startsWith('radio-') && l.id !== profile.id),
                fit: besideFit ?? (besideModel && besideFeaturesLoading ? 'loading' : labelFor(beside.targetRadioModel) ? 'unknown' : null),
                onSwitch: id => void side.open(id), onRename: name => { side.edit({ ...beside, name, revision: beside.revision + 1, updatedAt: new Date().toISOString() }, `Renamed the list to “${name}”.`); },
                onChooseModel: models?.length ? () => { setModelFor('beside'); setChoosingModel(true); } : undefined,
                onSendList: radioClient && beside.channels.length ? () => { void side.flush(); setSendChannels(beside.channels); } : undefined,
                onMakeMain: () => void makeBesideMain(), onClose: () => void side.close() }} />
          </div>
          {details.open && <Resizer pane="after" value={detailsW} onChange={setDetailsW} min={280} max={520} initial={340} label="Resize channel details" />}
          <div className="library-split-details" ref={setDetailsSlot} style={{ width: detailsW }} hidden={!details.open} />
        </div>
      : <LibraryPage {...libraryProps} onNavigate={setPage} />)}
    {page === 'Digital' && !switchingBack && <DigitalPage profile={profile} onChange={p => editProfile(p)} dmr={dmrClient} radio={radioClient} notify={notify} onOpenProfile={id => openProfile(id, 'Digital')}
      onStatus={s => setDmrState({ ready: s.ready, label: s.upstream ? `${s.upstream.name} ${s.upstream.version ?? ''}` : s.missing.join('; ') })} onViewChange={setDigitalView} />}
    {page === 'Messages' && (native && meshClient
      ? <MessagesPage client={meshClient} notify={notify} parrot={BRAND.parrot} request={messagesRequest} onRequestHandled={() => setMessagesRequest(null)} onConversation={setMeshConversation} />
      : <div className="work-fill"><EmptyState icon={<MessagesSquare size={20} />} title="Messages runs in the desktop app">
          Squawk Messages talks to a Meshtastic node by USB through a separate process, which this browser preview cannot reach. Nothing here is sent anywhere.</EmptyState></div>)}
    {page === 'Signal Lab' && (native && sdrClient
      ? <SignalLab client={sdrClient} onAddChannel={addSdrChannel} notify={notify} onBadge={setSdrBadge} onContext={setSdrContext} tuneRequest={tuneRequest} onTuneHandled={() => setTuneRequest(null)} />
      : <div className="work-fill"><EmptyState icon={<Activity size={20} />} title="No receiver in the browser preview"
          actions={<Button disabled icon={<Headphones size={14} />}>Start receiver (desktop app only)</Button>}>
          The Signal lab runs in the desktop app: the receiver works in a separate native process that this browser preview cannot reach. No spectrum is drawn here, so nothing can be mistaken for received data.</EmptyState></div>)}
    {page === 'Assistant' && (native && agentClient && sourcesClient
      ? <AssistantRoute sources={sourcesClient} onAddChannel={addListenChannel} notify={notify} onSuggestion={onSuggestion} onSourcesChanged={setSourceCount} sourcesRevision={sourcesRevision} />
      : <AssistantDemo profile={profile} plan={plan} onSubmit={submitAssistant} onAccept={acceptPlan} onReject={() => setPlan(null)} />)}
    {page === 'Compatibility' && <Suspense fallback={<div className="work-pad"><Progress label="Loading the compatibility catalogue" indeterminate /></div>}><CompatibilityPage /></Suspense>}
    {page === 'Settings' && <SettingsPage theme={theme} onTheme={setTheme} homeArea={homeArea} onHomeArea={changeHomeArea} autoDirectory={autoDirectory} onAutoDirectory={changeAutoDirectory} amateurTx={amateurTx} onAmateurTx={changeAmateurTx} native={native} storage={storageInfo} backupCount={backupCount} nativeMessage={nativeStatus?.message} onSnapshot={createBackup} onReset={reset}
      workers={[
        { name: 'CHIRP', purpose: 'Analog radios: read, back up, plan writes (pinned upstream driver)', state: !native ? 'Desktop app only' : chirpState ? (chirpState.ready ? 'Ready' : 'Not set up') : 'Not checked yet', tone: chirpState?.ready ? 'green' : native ? 'amber' : 'neutral' },
        { name: 'QDMR / dmrconf', purpose: 'DMR codeplugs: import, read, edit, preview', state: !native ? 'Desktop app only' : dmrState ? (dmrState.ready ? 'Ready' : 'Not set up') : 'Not checked yet', tone: dmrState?.ready ? 'green' : native ? 'amber' : 'neutral' },
        { name: 'Ollama', purpose: 'Local assistant model, reached on this computer only', state: native ? 'Shown on the parrot (⌘J)' : 'Desktop app only', tone: 'neutral' },
        { name: 'SoapySDR', purpose: 'SDR receivers, receive only, in a separate process', state: native ? (sdrBadge?.label ?? 'Idle') : 'Desktop app only', tone: 'neutral' },
      ]} />}
    {newList && <NewListDialog radio={radioClient} sources={sourcesClient} models={models} homeArea={homeArea} onHomeArea={changeHomeArea} existingNames={lists.map(l => l.name)}
      onCreate={createList} onClose={() => setNewList(false)} notify={notify} directoryDownloading={directoryDownloading} onDirectoryReady={directoryReady} />}
    {newTeam && <TeamPlanDialog sources={sourcesClient} homeArea={homeArea} onHomeArea={changeHomeArea} existingNames={lists.map(l => l.name)}
      onCreate={async p => { await createList(p); setNewTeam(false); }} onClose={() => setNewTeam(false)} notify={notify} directoryDownloading={directoryDownloading} onDirectoryReady={directoryReady} />}
    {sharing && <TeamShareDialog name={sharing.name} channels={sharing.channels} radio={radioClient} models={models} notify={notify} onClose={() => setSharing(null)} />}
    {choosingModel && models && <ListModelDialog models={models} value={modelFor === 'beside' ? besideModel : listModel} onClose={() => setChoosingModel(false)}
      onSave={m => { if (modelFor === 'beside' && beside) side.edit({ ...beside, targetRadioModel: m || null, revision: beside.revision + 1, updatedAt: new Date().toISOString() }, m ? `“${beside.name}” is now for the ${labelFor(m)}.` : `“${beside.name}” is no longer for a particular radio.`); else setListRadio(m); }} />}
    {sendChannels && radioClient && <SendToRadioDialog channels={sendChannels} radio={radioClient} currentProfileId={profile.id} notify={notify}
      onClose={() => setSendChannels(null)}
      onSent={(id, preview) => { setSendChannels(null); if (preview) { setRadioEditor(null); setPreviewRequest(id); setPage('Radios'); } }} />}
    {txChannel && <TxDialog channel={txChannel} onCancel={() => setTxChannel(null)} onApply={f => {
      const target = txFor === 'beside' && beside ? beside : profile;
      const next = { ...target, channels: target.channels.map(c => c.id === txChannel.id ? { ...c, txMHz: f } : c), revision: target.revision + 1, updatedAt: new Date().toISOString() };
      const msg = 'Transmit frequency set. It is listed in the write preview and reaches a radio only through a write plan you approve.';
      if (target === profile) editProfile(next, msg); else side.edit(next, msg);
      setTxChannel(null);
    }} />}
  </Shell>
  <CopilotDock hidden={page === 'Assistant'} parrot={BRAND.parrot} prompts={prompts} contextLabel={contextLabel} onExpand={() => setPage('Assistant')} onSuggestion={onSuggestion}
    directory={sourcesClient && sourceCount === 0 ? <DirectoryOffer compact client={sourcesClient} notify={notify} downloading={directoryDownloading} onReady={directoryReady} /> : undefined} />
  </AssistantProvider>;
}

const AREA_KEY = 'squawk.homeArea';
/** The channel list open last time (lists only, never a radio's profile), reopened at start-up. */
const LIST_KEY = 'squawk.lastList';
const readLastList = () => { try { return localStorage.getItem(LIST_KEY); } catch { return null; } };
const rememberList = (id: string) => { try { localStorage.setItem(LIST_KEY, id); } catch { /* convenience only */ } };
const PAGE_LABEL: Record<Page, string> = { Overview: 'Overview', Radios: 'My radios', Library: 'Channel library', Digital: 'Digital studio', Messages: 'Messages', 'Signal Lab': 'Signal lab', Assistant: 'Assistant', Compatibility: 'Compatibility', Settings: 'Settings' };

/** The full Assistant workspace, on the shared session. */
function AssistantRoute(props: Omit<Parameters<typeof AssistantPage>[0], 'session'>) {
  const session = useAssistant();
  return session ? <AssistantPage session={session} {...props} /> : null;
}
/** The floating parrot, on the same session. */
function CopilotDock(props: Omit<Parameters<typeof Copilot>[0], 'session'>) {
  return <Copilot session={useAssistant()} {...props} />;
}
