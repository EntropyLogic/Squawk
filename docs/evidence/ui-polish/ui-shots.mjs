// UI redesign evidence: every main screen at the desktop window size (1440x920), in the native
// shell (IPC mocked with recorded/public data only) and in the browser preview.
// Usage: node ui-shots.mjs <repo> <outdir> [--theme=dark]
import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [repo, out, ...flags] = process.argv.slice(2);
const theme = (flags.find(f => f.startsWith('--theme=')) || '--theme=light').slice(8);
const only = (flags.find(f => f.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const [VW, VH] = (flags.find(f => f.startsWith('--size=')) || '--size=1440x900').slice(7).split('x').map(Number);
const suffix = (flags.find(f => f.startsWith('--suffix=')) || '--suffix=').slice(9);
mkdirSync(out, { recursive: true });
const ev = (p) => JSON.parse(readFileSync(join(repo, 'docs/evidence', p), 'utf8'));
const data = {
  chirpStatus: ev('phase-1/e2e/chirp-status.json'), backups: ev('phase-1/e2e/backups.json'), uv5r: ev('phase-1/e2e/uv5r-import.json'),
  uv5rPreview: ev('phase-1/e2e/uv5r-preview.json'), audit: ev('phase-1/e2e/audit-log.json'),
  dmrStatus: ev('phase-2/e2e/dmr-status.json'), dmrModels: ev('phase-2/e2e/dmr-models.json'), dmr: ev('phase-2/e2e/dmr-import.json'),
  agentStatus: ev('phase-3/e2e/agent-status.json'), agentDetails: ev('phase-3/e2e/agent-model-details.json'), turn: ev('phase-3/e2e/turn-add-channel.json'),
  sources: ev('phase-3/e2e/repeater-sources.json'),
  sdrCapture: readFileSync(join(repo, 'docs/evidence/phase-4/captures/simulated-session.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)),
  sdrDiscovery: ev('phase-4/captures/discovery-rtl-sdr-blog-v4.json'),
  chirpModels: JSON.parse(readFileSync(join(repo, 'docs/compatibility/chirp-inventory-86e9d31.json'), 'utf8')).models.slice(0, 600)
    .map(m => ({ id: m.id ?? m.modelId ?? `${m.vendor}_${m.model}`, vendor: m.vendor, model: m.model, variant: m.variant ?? '', cloneMode: m.cloneMode ?? true })),
};
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });

async function open(native) {
  const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, colorScheme: theme === 'dark' ? 'dark' : 'light' });
  const p = await ctx.newPage();
  // Privacy: frequencies and port names are blurred unless a scene typed a generic value itself.
  await p.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.id = 'evidence-blur'; st.textContent = '[data-private]{filter:blur(7px)!important}'; document.head.appendChild(st); }); });
  if (native) await p.addInitScript(({ model }) => { try { localStorage.setItem('squawk.assistant.model', model); } catch {} }, { model: data.turn.turn.model });
  if (native) await p.addInitScript(({ data }) => {
    const profiles = { [data.uv5r.profile.id]: data.uv5r.profile, [data.dmr.profile.id]: data.dmr.profile };
    // ---- Squawk Messages mock: a simulated node, synthetic people and messages (made-up ids) ----
    let meshListener = null;
    const ME = 0x5a0b0001, ANA = 0x5a0b00a1, BEN = 0x5a0b00b2, CLEO = 0x5a0b00c3, HILL = 0x5a0b00d4, B = 0xffffffff;
    const nowS = Math.floor(Date.now() / 1000);
    const iso = s => new Date((nowS - s) * 1000).toISOString();
    const mesh = {
      connected: null,
      device: { num: ME, id: '!5a0b0001', longName: 'Squawk simulator', shortName: 'SQK', hwModel: 'SIMULATED', firmware: 'simulated', simulated: true },
      channels: [{ index: 0, role: 'PRIMARY', name: '', privacy: 'public' }, { index: 1, role: 'SECONDARY', name: 'Trailhead', privacy: 'private' }, ...[2, 3, 4, 5, 6, 7].map(i => ({ index: i, role: 'DISABLED', name: '', privacy: null }))],
      lora: { usePreset: true, modemPreset: 'LONG_FAST', region: 'US', hopLimit: 3, txEnabled: true, channelNum: 0, overrideFrequency: 0, slot: 20, frequencyMhz: 906.875 },
      backups: [], teams: [],
      nodes: [
        { num: ANA, id: '!5a0b00a1', longName: 'Ana (base camp)', shortName: 'ANA', hwModel: 'T_ECHO', lastHeard: nowS - 120, snr: 7.5, hopsAway: 0, hasPublicKey: true, alias: null },
        { num: BEN, id: '!5a0b00b2', longName: 'Ben', shortName: 'BEN', hwModel: 'HELTEC_V3', lastHeard: nowS - 2400, snr: 2, hopsAway: 1, hasPublicKey: true, alias: null },
        { num: CLEO, id: '!5a0b00c3', longName: 'Cleo', shortName: 'CLO', hwModel: 'RAK4631', lastHeard: nowS - 3 * 3600, snr: -6, hopsAway: 3, hasPublicKey: true, alias: null },
        { num: HILL, id: '!5a0b00d4', longName: 'Hill relay', shortName: 'HIL', hwModel: 'STATION_G2', lastHeard: nowS - 300, snr: 4, hopsAway: 0, hasPublicKey: false, alias: null },
      ],
      convs: [
        { id: 'cv-ana', deviceId: '!5a0b0001', kind: 'direct', peerNum: ANA, channelIndex: null, channelName: null, title: 'Ana (base camp)', subtitle: '!5a0b00a1', privacy: null, lastText: 'Copy. Water is at the second switchback.', lastDirection: 'in', lastAt: iso(240), unread: 0, draft: null, lastHeard: nowS - 120 },
        { id: 'cv-ben', deviceId: '!5a0b0001', kind: 'direct', peerNum: BEN, channelIndex: null, channelName: null, title: 'Ben', subtitle: '!5a0b00b2', privacy: null, lastText: 'Are you on the trail net tonight?', lastDirection: 'in', lastAt: iso(900), unread: 1, draft: null, lastHeard: nowS - 2400 },
        { id: 'cv-trail', deviceId: '!5a0b0001', kind: 'group', peerNum: null, channelIndex: 1, channelName: 'Trailhead', title: 'Trailhead', subtitle: null, privacy: 'private', lastText: 'Lot is nearly full, park on the road.', lastDirection: 'in', lastAt: iso(3600), unread: 2, draft: null, lastHeard: null },
        { id: 'cv-cleo', deviceId: '!5a0b0001', kind: 'direct', peerNum: CLEO, channelIndex: null, channelName: null, title: 'Cleo', subtitle: '!5a0b00c3', privacy: null, lastText: 'Cleo, are you there?', lastDirection: 'out', lastAt: iso(5400), unread: 0, draft: 'Heading down at 4', lastHeard: nowS - 3 * 3600 },
        { id: 'cv-primary', deviceId: '!5a0b0001', kind: 'group', peerNum: null, channelIndex: 0, channelName: '', title: 'Primary channel', subtitle: null, privacy: 'public', lastText: 'Anyone copy on the north ridge?', lastDirection: 'in', lastAt: iso(26 * 3600), unread: 0, draft: null, lastHeard: null },
      ],
      msgs: {},
    };
    const mk = (id, conv, dir, from, to, ch, text, ago, status, extra = {}) => ({ id, conversationId: conv, direction: dir, packetId: 1000 + id.length, fromNum: from, toNum: to, channelIndex: ch, text, createdAt: iso(ago), rxTime: dir === 'in' ? nowS - ago : null, status, statusDetail: null, proof: null, hops: dir === 'in' ? 1 : null, snr: null, viaMqtt: false, attempts: dir === 'out' ? 1 : 0, ...extra });
    mesh.msgs['cv-ana'] = [
      mk('a1', 'cv-ana', 'in', ANA, ME, 0, 'Made it to camp. Signal is good up here.', 26 * 3600 + 40, 'received', { hops: 0 }),
      mk('a2', 'cv-ana', 'out', ME, ANA, 0, 'Great. We start up at 7 tomorrow.', 26 * 3600, 'delivered', { proof: 'pki' }),
      mk('a3', 'cv-ana', 'out', ME, ANA, 0, 'Where is the water stop?', 600, 'delivered', { proof: 'pki' }),
      mk('a4', 'cv-ana', 'in', ANA, ME, 0, 'Copy. Water is at the second switchback.', 240, 'received', { hops: 0 }),
      mk('a5', 'cv-ana', 'out', ME, ANA, 0, 'Thanks! Leaving the car now.', 120, 'relayed'),
      mk('a6', 'cv-ana', 'out', ME, ANA, 0, 'Spotted the trail marker, all good.', 30, 'failed', { statusDetail: 'Sent several times; the recipient never confirmed it.', attempts: 2 }),
    ];
    mesh.msgs['cv-trail'] = [
      mk('t1', 'cv-trail', 'in', BEN, B, 1, 'Morning all, conditions look clear.', 5 * 3600, 'received', { hops: 2 }),
      mk('t2', 'cv-trail', 'out', ME, B, 1, 'Heading out from the lower lot at 8.', 4 * 3600, 'mesh'),
      mk('t3', 'cv-trail', 'in', ANA, B, 1, 'See you at the top.', 3 * 3600, 'received', { hops: 0 }),
      mk('t4', 'cv-trail', 'in', HILL, B, 1, 'Lot is nearly full, park on the road.', 3600, 'received', { hops: 1 }),
    ];
    mesh.msgs['cv-ben'] = [mk('b1', 'cv-ben', 'in', BEN, ME, 0, 'Are you on the trail net tonight?', 900, 'received', { hops: 1 })];
    mesh.msgs['cv-cleo'] = [mk('c1', 'cv-cleo', 'out', ME, CLEO, 0, 'Cleo, are you there?', 5400, 'unconfirmed', { statusDetail: 'No answer from the mesh before the node disconnected.' })];
    mesh.msgs['cv-primary'] = [mk('p1', 'cv-primary', 'in', HILL, B, 0, 'Anyone copy on the north ridge?', 26 * 3600, 'received', { hops: 0 })];
    const meshInit = () => { if (mesh.connected !== null) return; mesh.connected = !window.__meshNone && !window.__meshOffline;
      if (window.__meshDup) { mesh.channels[1] = { index: 1, role: 'SECONDARY', name: '', privacy: 'public' }; mesh.channels[2] = { index: 2, role: 'SECONDARY', name: 'Basecamp', privacy: 'private' }; }
      if (window.__meshTeam) { mesh.channels[0] = { index: 0, role: 'PRIMARY', name: 'Basecamp', privacy: 'private' }; Object.assign(mesh.lora, { slot: 58, frequencyMhz: 916.375 });
        const c0 = mesh.convs.find(c => c.channelIndex === 0); if (c0) Object.assign(c0, { channelName: 'Basecamp', title: 'Basecamp', privacy: 'private' }); } if (window.__meshOffline) mesh.msgs['cv-ana'].push(mk('a7', 'cv-ana', 'out', ME, ANA, 0, 'Back at the car by 6.', 20, 'queued', { attempts: 0 })); };
    const meshStatus = () => (meshInit(), window.__meshNone)
      ? { installed: true, simulatorAvailable: true, connected: false, transport: null, device: null, channels: [], lora: null, nodes: 0, queued: 0, lastDevice: null, textLimitBytes: 200 }
      : { installed: true, simulatorAvailable: true, connected: mesh.connected, transport: mesh.connected ? 'simulator' : null, device: mesh.connected ? mesh.device : null, channels: mesh.channels, lora: mesh.lora,
          nodes: mesh.nodes.length, queued: Object.values(mesh.msgs).flat().filter(m => m.status === 'queued').length, lastDevice: mesh.device, textLimitBytes: 200 };
    const meshEmit = ev => meshListener && callbacks[meshListener]?.({ event: 'mesh-event', id: 2, payload: ev });
    const bindings = { [data.uv5r.profile.id]: data.uv5r.binding, [data.dmr.profile.id]: data.dmr.binding };
    const callbacks = {}; let nextCb = 1; let sdrListener = null;
    const respond = async (cmd, a = {}) => {
      switch (cmd) {
        case 'native_status': return { app: 'Squawk', version: '0.1.0', storage: 'sqlite', hardwareWritesEnabled: true, driverBackendsConnected: true, message: 'mock IPC (evidence render)' };
        case 'storage_status': return { backend: 'sqlite', schemaVersion: 5, profiles: Object.keys(profiles).length, revisions: 3, backups: data.backups.length, audit: { entries: data.audit.length, intact: true } };
        case 'profile_load': return profiles[a.id] ?? null;
        case 'profile_save': profiles[a.profile.id] = a.profile; window.__lastSaved = a.profile.id; window.__lastSavedName = a.profile.channels?.[1]?.name; return { profileId: a.profile.id, headRevision: a.profile.revision, created: false };
        case 'profile_snapshot': return { profileId: a.id, revision: profiles[a.id]?.revision ?? 1, sha256: 'a'.repeat(64), actor: 'user', createdAt: '2026-11-22T10:00:00Z' };
        case 'profile_revisions': return [];
        case 'profiles_list': return Object.values(profiles).map(p => ({ id: p.id, name: p.name, headRevision: p.revision, updatedAt: p.updatedAt, targetRadioModel: p.targetRadioModel ?? null, channelCount: p.channels.length }));
        case 'audit_recent': return data.audit;
        case 'backups_list': return data.backups;
        case 'backup_export': return { fileName: 'backup.img', imageB64: '', sha256: 'b'.repeat(64), restoreInstructions: 'mock' };
        case 'device_binding_get': return bindings[a.profileId] ?? null;
        case 'chirp_status': return data.chirpStatus;
        case 'chirp_models': return data.chirpModels;
        // Mock: standard UV-5R limits (memories 0–127, FM/NFM, 136–174 and 400–520 MHz, 7-character names).
        case 'chirp_capabilities': return { model: a.model, read: 'experimental', decode: 'experimental', encode: 'experimental', write: 'disabled', firmware: 'disabled', transmit: 'disabled', notes: null,
          features: { memoryBounds: [0, 127], validModes: ['FM', 'NFM'], validTmodes: ['', 'Tone', 'TSQL', 'DTCS'], validDuplexes: ['', '+', '-', 'split', 'off'], validCrossModes: [], validNameLength: 7, validCharacters: '', validBands: [[136000000, 174000000], [400000000, 520000000]], validSkips: ['', 'S'], hasSettings: true, rxOnlyRepresentable: true } };
        case 'chirp_discover': return [{ port: '/dev/cu.usbserial-A1', description: 'USB-Serial Controller', vid: 0x067b, pid: 0x2303, permission: 'ok', simulated: false }];
        case 'chirp_identify_image': return { model: null, vendor: null, modelName: null, variant: null, hasMetadata: false, metadata: {}, rawSize: 0 };
        case 'write_preview': return data.uv5rPreview;
        case 'write_approve': return { planId: a.planId, bindingSha256: 'c'.repeat(64), expiresInSeconds: 120 };
        case 'dmr_status': return data.dmrStatus;
        case 'dmr_models': return data.dmrModels;
        case 'dmr_discover': return [];
        case 'agent_status': return window.__noOllama ? { ...data.agentStatus, running: false, models: [] } : data.agentStatus;
        case 'agent_model_details': return data.agentDetails;
        case 'agent_run': {
          window.__lastContext = a.context;
          await new Promise(r => setTimeout(r, window.__slowTurn ? 4000 : 400));
          const cur = profiles[window.__lastSaved] ?? Object.values(profiles)[0];
          if (window.__draftTurn) return { ...data.turn.turn, plan: null, flags: [], sources: [{ topic: 'mesh-delivery', title: 'Message delivery on Meshtastic', text: '' }],
            reply: 'Your last message to Cleo was not confirmed: your node disconnected before the mesh answered, so Squawk cannot tell whether it arrived. Cleo was last heard about 3 hours ago, 3 hops away. Here is a short follow-up; open it, read it, and press Send if it is right.',
            suggestions: [{ kind: 'draft', conversationId: 'cv-cleo', nodeNum: 0x5a0b00c3, to: 'Cleo', text: 'Cleo, checking in again. We are at the trailhead until 5. Reply if you get this.', label: 'Open a draft to Cleo' }],
            trace: [{ step: 1, tool: 'explain_setting', outcome: 'ok', code: null, detail: '' }, { step: 2, tool: 'suggest_draft', outcome: 'ok', code: null, detail: '' }, { step: 3, tool: 'reply', outcome: 'ok', code: null, detail: '' }], steps: 3 };
          if (window.__tuneTurn) return { ...data.turn.turn, plan: null, reply: 'Press the button below to open the Signal lab at 146.520 MHz in NFM. You start the receiver yourself.', suggestions: [{ kind: 'tune', hz: 146520000, mode: 'nfm', label: '146.5200 MHz NFM' }],
            trace: [{ step: 1, tool: 'suggest_tune', outcome: 'ok', code: null, detail: '' }, { step: 2, tool: 'reply', outcome: 'ok', code: null, detail: '' }], steps: 2 };
          return { ...data.turn.turn, suggestions: [], plan: { ...data.turn.turn.plan, profileId: cur.id, baseRevision: cur.revision } };
        }
        case 'agent_apply': { const cur = profiles[window.__lastSaved] ?? Object.values(profiles)[0]; const next = { ...cur, channels: [...cur.channels, data.turn.turn.plan.proposals[0].entity], revision: cur.revision + 1 }; profiles[cur.id] = next; return next; }
        case 'agent_reset': case 'agent_cancel': case 'agent_reject': window.__rejected = (window.__rejected ?? 0) + 1; return null;
        // __noSources: a fresh install with no repeater lists (the first-start directory download runs).
        case 'sources_list': return window.__noSources ? (window.__directory ? [window.__directory] : []) : data.sources;
        case 'sources_add_preset': window.__directory = { id: 'rs-hearham', name: 'HearHam repeater directory', kind: 'url', origin: 'https://hearham.com/api/repeaters/v1', licenceNote: 'HearHam: free to use and free to use in your application.', createdAt: '2026-11-22T20:00:00Z', importedAt: null, contentSha256: null, contentBytes: 0, format: null, recordCount: 0 }; return window.__directory;
        case 'sources_refresh': await new Promise(r => setTimeout(r, window.__slowDirectory ? 60000 : 1500)); window.__directory = { ...window.__directory, importedAt: '2026-11-22T20:00:02Z', format: 'hearham-json', recordCount: 20924 }; return { source: window.__directory, skipped: 3474, skippedExamples: [] };
        case 'repeaters_search': return [];
        // Library add-channel search: synthetic records (made-up callsigns) around a placeholder town.
        case 'repeaters_lookup': {
          const lists = window.__noSources ? (window.__directory ? 1 : 0) : 1;
          if (!lists) return { method: a.near ? 'near' : a.query ? 'text' : 'none', place: null, results: [], weather: [], sources: 0 };
          const src = { sourceId: 'rs-demo', sourceName: 'HearHam repeater directory', sourceKind: 'url', origin: 'https://hearham.com/api/repeaters/v1', importedAt: '2026-11-22T20:00:02Z', inputHz: null, accessToneHz: null, dcsCode: null, comment: null, lat: null, lon: null };
          const all = [
            ['T9SPA', 'Springfield, IL', 146940000, 100.0, 'FM', 0.9], ['T9DMR', 'Springfield, IL', 442500000, null, 'DMR', 1.1], ['T9SPB', 'Springfield, IL', 444100000, 103.5, 'FM', 2.4],
            ['T9CHA', 'Chatham, IL', 147090000, null, 'FM', 14.6], ['T9RCH', 'Rochester, IL', 145290000, 88.5, 'FM', 12.1], ['T9PET', 'Petersburg, IL', 146820000, 100.0, 'FM', 31.8], ['T9TAY', 'Taylorville, IL', 147375000, 79.7, 'FM', 38.2],
          ].map(([c, loc, hz, tone, mode, km], i) => ({ ...src, row: i + 1, name: c, callsign: c, location: loc, outputHz: hz, outputToneHz: tone, mode, distanceKm: km,
            // Synthetic inputs with the usual offsets (2 m ±600 kHz, 70 cm +5 MHz) and the tone as the access tone.
            inputHz: hz > 400e6 ? hz + 5e6 : hz >= 147e6 ? hz + 6e5 : hz - 6e5, accessToneHz: tone }));
          const q = (a.query || '').trim().toLowerCase();
          const fq = /^\d{2,4}(\.\d{0,6})?$/.test(q) ? q : null;
          const hit = h => !q || (fq ? (h.outputHz / 1e6).toFixed(6).startsWith(fq) : `${h.callsign} ${h.location}`.toLowerCase().includes(q));
          const band = a.band === '2m' ? h => h.outputHz < 148e6 : a.band === '70cm' ? h => h.outputHz > 420e6 : () => true;
          if (a.near) {
            if (!/,|\s(il|illinois)$/i.test(a.near.trim())) return { method: 'near', place: { label: a.near.trim(), status: 'ambiguous' }, results: [], weather: [], sources: 1 };
            const weather = [{ channel: 'WX2', mhz: 162.4, callsign: 'WXZ01', site: 'Springfield, IL', powerW: 1000, distanceKm: 17.5, reception: 'good' }, { channel: 'WX5', mhz: 162.45, callsign: 'WXZ02', site: 'Decatur, IL', powerW: 1000, distanceKm: 61.2, reception: 'good' }];
            return { method: 'near', place: { label: a.near.trim(), status: 'located' }, results: all.filter(h => h.distanceKm <= a.radiusKm && hit(h) && band(h)).sort((x, y) => x.distanceKm - y.distanceKm), weather, sources: 1 };
          }
          if (!q) return { method: 'none', place: null, results: [], weather: [], sources: 1 };
          return { method: fq ? 'frequency' : 'text', place: null, results: all.filter(h => hit(h) && band(h)).map(h => ({ ...h, distanceKm: null })), weather: [], sources: 1 };
        }
        case 'sdr_status': return { state: 'idle', session: 0, kind: null, live: false, label: null, rateHz: null, centerHz: null, gainDb: null, gainRange: null, mode: 'off', offsetHz: 0, stats: null, recording: null, lastError: null };
        case 'sdr_discover': return data.sdrDiscovery;
        case 'sdr_presets_list': return [];
        case 'sdr_start': {
          // Replay the recorded simulator session around the requested (generic) centre frequency.
          const cap = data.sdrCapture.slice(0, data.sdrCapture.map(e => e.event).lastIndexOf('spectrum') + 1).map(e => e.centerHz != null ? { ...e, centerHz: a.centerHz } : e);
          let t = 30; for (const e of cap) { t += e.event === 'spectrum' ? 40 : 4; setTimeout(() => sdrListener && callbacks[sdrListener]?.({ event: 'sdr-event', id: 1, payload: e }), t); }
          return { state: 'starting', session: 1, kind: 'simulated', live: false, label: null, rateHz: a.rateHz, centerHz: a.centerHz, gainDb: null, gainRange: null, mode: 'off', offsetHz: 0, stats: null, recording: null, lastError: null };
        }
        case 'sdr_demod': case 'sdr_tune': case 'sdr_gain': case 'sdr_stop': return null;
        case 'plugin:event|listen': if (a.event === 'sdr-event') sdrListener = a.handler; if (a.event === 'mesh-event') meshListener = a.handler; return 1;
        case 'mesh_status': return meshStatus();
        case 'mesh_discover': return [{ port: '/dev/cu.usbmodem-DEMO', description: 'Meshtastic node (USB)', likely: true }];
        case 'mesh_connect': mesh.connected = true; window.__meshNone = false; return meshStatus();
        case 'mesh_disconnect': mesh.connected = false; return null;
        case 'mesh_conversations': return window.__meshNone ? [] : mesh.convs;
        case 'mesh_messages': meshInit(); return mesh.msgs[a.conversationId] ?? [];
        case 'mesh_nodes': return window.__meshNone ? [] : mesh.nodes;
        case 'mesh_read': { const c = mesh.convs.find(x => x.id === a.conversationId); if (c) c.unread = 0; return null; }
        case 'mesh_draft': { const c = mesh.convs.find(x => x.id === a.conversationId); if (c) c.draft = a.text; return null; }
        case 'mesh_open_direct': return mesh.convs.find(c => c.peerNum === a.num)?.id ?? 'cv-ana';
        case 'mesh_send': case 'mesh_queue': {
          const c = mesh.convs.find(x => x.id === a.conversationId);
          const m = mk('n' + Math.random().toString(36).slice(2, 7), a.conversationId, 'out', ME, c.peerNum ?? B, c.channelIndex ?? 0, a.text, 0, cmd === 'mesh_send' ? 'sending' : 'queued');
          (mesh.msgs[a.conversationId] ??= []).push(m); c.lastText = a.text; c.lastDirection = 'out'; c.lastAt = new Date().toISOString();
          if (cmd === 'mesh_send') setTimeout(() => { m.status = c.kind === 'group' ? 'mesh' : 'delivered'; if (c.kind !== 'group') m.proof = 'pki'; meshEmit({ kind: 'status', message: { ...m } }); }, 700);
          return { ...m };
        }
        case 'mesh_resend': { const m = Object.values(mesh.msgs).flat().find(x => x.id === a.messageId); m.status = 'sending'; m.attempts += 1; setTimeout(() => { m.status = 'delivered'; meshEmit({ kind: 'status', message: { ...m } }); }, 700); return { ...m }; }
        case 'mesh_alias': return null;
        case 'mesh_config_plan': if (a.request.recipe === 'apply_team') return { digest: 'd'.repeat(64), kind: 'apply_team', region: 'UNSET', restart: true, nothingToDo: false, blockers: [],
            channels: [{ slot: 0, before: { role: 'PRIMARY', name: '', privacy: 'public' }, after: { role: 'PRIMARY', name: 'ERT', privacy: 'private' }, key: "the team's key" },
                       { slot: 1, before: null, after: { role: 'SECONDARY', name: 'Command', privacy: 'private' }, key: "the team's key" },
                       { slot: 2, before: null, after: { role: 'SECONDARY', name: '', privacy: 'public' }, key: "the team's key" }],
            settings: [{ label: 'Radio name', before: 'Meshtastic 3f2a', after: a.request.longName }, { label: 'Short name', before: '3f2a', after: a.request.shortName },
                       { label: 'Region', before: 'UNSET', after: 'US' }, { label: 'Frequency slot', before: 'automatic (from the main channel)', after: 'slot 20' }],
            frequency: { before: null, after: { slot: 20, mhz: 906.875 } },
            notes: ['The region is set to US.'] };
          if (a.request.recipe === 'remove_channel') return { digest: 'c'.repeat(64), kind: 'remove_channel', region: 'US', restart: true, nothingToDo: false, blockers: [], settings: [],
            channels: [{ slot: 1, before: { role: 'SECONDARY', name: '', privacy: 'public' }, after: { role: 'SECONDARY', name: 'Basecamp', privacy: 'private' }, key: 'its own key, unchanged' },
                       { slot: 2, before: { role: 'SECONDARY', name: 'Basecamp', privacy: 'private' }, after: null, key: null }],
            frequency: { before: { slot: 20, mhz: 906.875 }, after: { slot: 20, mhz: 906.875 } },
            notes: ['“Basecamp” moves from slot 2 to slot 1 with the same key.', '“The unnamed channel” is removed from the node. Its key stays in the backup.'] };
          return { digest: 'a'.repeat(64), kind: 'public_longfast', region: 'US', restart: true, nothingToDo: false, blockers: [],
          channels: a.request.keepOldPrimary
            ? [{ slot: 0, before: { role: 'PRIMARY', name: 'Basecamp', privacy: 'private' }, after: { role: 'PRIMARY', name: '', privacy: 'public' }, key: 'the public default key' },
               { slot: 2, before: null, after: { role: 'SECONDARY', name: 'Basecamp', privacy: 'private' }, key: 'its own key, unchanged' }]
            : [{ slot: 0, before: { role: 'PRIMARY', name: 'Basecamp', privacy: 'private' }, after: { role: 'PRIMARY', name: '', privacy: 'public' }, key: 'the public default key' }],
          settings: [], frequency: { before: { slot: 58, mhz: 916.375 }, after: { slot: 20, mhz: 906.875 } },
          notes: [...(a.request.keepOldPrimary ? ['“Basecamp” moves to slot 2 with the same key, so you can still read and post in it.'] : ['The current main channel is removed from the node. Its key stays in the backup.']),
            'Anyone with Meshtastic nearby can read the public channel.', 'Your location is not shared on the public channel. You can change that in the Meshtastic app.',
            'People on your old frequency who don\'t make the same change will stop hearing this node.'] };
        case 'mesh_config_apply': if (a.request.recipe === 'apply_team') {
          await new Promise(r => setTimeout(r, 900));
          const t = mesh.teams.find(x => x.file === a.request.team);
          if (t) { t.members.push({ deviceId: '!5a0b0001', longName: a.request.longName, shortName: a.request.shortName, setUpAt: new Date().toISOString(), verified: true }); t.nextName = { longName: t.prefix + '-02', shortName: t.prefix.slice(0, 2).toUpperCase() + '02' }; }
          mesh.device = { ...mesh.device, longName: a.request.longName, shortName: a.request.shortName };
          return { verified: true, problems: [], backup: { file: 'meshtastic-!5a0b0001-20261124T031500Z.json', sha256: 'e'.repeat(64) }, status: meshStatus() };
        } else {
          await new Promise(r => setTimeout(r, window.__slowApply ? 6000 : 900));
          mesh.channels[0] = { index: 0, role: 'PRIMARY', name: '', privacy: 'public' }; mesh.channels[2] = { index: 2, role: 'SECONDARY', name: 'Basecamp', privacy: 'private' };
          Object.assign(mesh.lora, { slot: 20, frequencyMhz: 906.875 });
          const file = 'meshtastic-!5a0b0001-20261123T214500Z.json'; mesh.backups.unshift({ file, deviceId: '!5a0b0001', createdAt: '2026-11-23T21:45:00Z' });
          const c0 = mesh.convs.find(c => c.channelIndex === 0); if (c0) c0.privacy = 'public';
          return { verified: true, problems: [], backup: { file, sha256: 'b'.repeat(64) }, status: meshStatus() };
        }
        case 'mesh_backups': return mesh.backups;
        case 'mesh_teams': return mesh.teams;
        case 'mesh_team_create': { const sp = a.spec; const t = { file: 'team-ert-0a1b2c3d.json', name: sp.name, channels: [{ name: sp.name, privacy: 'private' }, ...sp.extraChannels.map(n => ({ name: n, privacy: 'private' })), ...(sp.publicChannel ? [{ name: '', privacy: 'public' }] : [])],
          region: sp.region, modemPreset: 'LONG_FAST', channelNum: 20, hopLimit: 3, frequency: { slot: 20, mhz: 906.875 }, prefix: sp.prefix, location: sp.location, publicChannel: sp.publicChannel, notes: [],
          createdAt: new Date().toISOString(), members: [], nextName: { longName: sp.prefix + '-01', shortName: sp.prefix.slice(0, 2).toUpperCase() + '01' } }; mesh.teams.unshift(t); return t; }
        case 'mesh_team_link': return { url: 'https://meshtastic.org/e/#CjESIDEyMzQ1Njc4OTBhYmNkZWZEZW1vT25seU5vdEFLZXkxMjM0GgNFUlQ6AggNEgsIARgBIAM4A0AUSAE', name: 'ERT' };
        case 'mesh_team_delete': mesh.teams = mesh.teams.filter(t => t.file !== a.file); return null;
        case 'mesh_group_add': { const ch = mesh.channels[a.index]; Object.assign(ch, { role: 'SECONDARY', name: a.name, privacy: a.privacy }); mesh.convs.unshift({ id: 'cv-g' + a.index, deviceId: '!5a0b0001', kind: 'group', peerNum: null, channelIndex: a.index, channelName: a.name, title: a.name, subtitle: null, privacy: a.privacy, lastText: null, lastDirection: null, lastAt: new Date().toISOString(), unread: 0, draft: null, lastHeard: null }); return { ...ch }; }
        case 'mesh_invite': { const ch = mesh.channels[a.index]; return { url: 'https://meshtastic.org/e/?add=true#CiQSIDEyMzQ1Njc4OTBhYmNkZWZEZW1vT25seU5vdEFLZXkxMjM0GglSaWRnZSBjcmV3EgYIARACOAM', name: ch.name, privacy: ch.privacy ?? 'public' }; }
        case 'mesh_invite_parse': return { token: 'tok', channels: [{ name: 'Valley net', privacy: 'private' }], lora: { usePreset: true, modemPreset: 'MEDIUM_FAST', region: 'US', hopLimit: 3, txEnabled: true, channelNum: 20 },
          differences: ['Modem preset: this node uses Long Fast, the group uses Medium Fast.', 'Frequency slot: this node uses slot 0, the group uses slot 20.'], freeSlots: [2, 3, 4, 5, 6, 7] };
        case 'plugin:event|unlisten': return null;
        default: throw { code: 'MOCK', message: `not mocked: ${cmd}` };
      }
    };
    window.__TAURI_INTERNALS__ = { invoke: respond, transformCallback: (cb) => { const id = nextCb++; callbacks[id] = cb; return id; }, unregisterCallback: (id) => { delete callbacks[id]; }, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.AudioContext = class { constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; } createGain() { return { gain: { value: 1 }, connect() {} }; } createBuffer() { return { copyToChannel() {} }; } createBufferSource() { return { connect() {}, start() {} }; } async resume() {} async close() {} };
  }, { data });
  await p.goto(process.env.SHOTS_URL || 'http://127.0.0.1:1420/', { waitUntil: 'load' });
  await p.waitForTimeout(700);
  // The mock database starts empty, so every run shows the one-off "created the starter profile" toast: dismiss it.
  for (const b of await p.getByRole('button', { name: 'Dismiss' }).all()) await b.click().catch(() => {});
  return { p, ctx };
}
const nav = (p, name) => p.getByRole('button', { name: new RegExp(`^${name}`, 'i') }).first().click().then(() => p.waitForTimeout(450));
const click = async (p, name) => { const b = p.getByRole('button', { name }).first(); if (await b.count()) { await b.click(); await p.waitForTimeout(350); return true; } return false; };
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.png` });
const unblur = p => p.evaluate(() => document.getElementById('evidence-blur')?.remove());
// 146.520 MHz is the generic 2 m simplex calling frequency: it says nothing about a location.
const generic = async p => { const f = p.getByLabel('Listening frequency (MHz)'); if (await f.count()) { await f.fill('146.5200'); await unblur(p); } };

const scenes = {
  'native-overview': async p => {},
  'native-radios': async p => { await nav(p, 'My radios'); await click(p, /Find serial ports/); },
  'native-radios-preview': async p => { await nav(p, 'My radios'); await click(p, /Preview write/); await p.waitForTimeout(600); },
  'native-radios-backups': async p => { await nav(p, 'My radios'); await p.getByRole('tab', { name: /^Backups/ }).click(); await p.waitForTimeout(300); },
  'native-library': async p => { await nav(p, 'Channel library'); },
  'native-library-select': async p => { await nav(p, 'Channel library'); const rows = p.locator('table tbody tr:not(.group-row)'); await rows.nth(1).click(); await rows.nth(3).click({ modifiers: ['Shift'] }); await p.waitForTimeout(300); },
  'native-palette': async p => { await nav(p, 'Channel library'); await p.keyboard.press('Meta+k'); await p.waitForTimeout(250); await p.keyboard.type('write'); await p.waitForTimeout(250); },
  'native-library-radio': async p => { await nav(p, 'My radios'); await click(p, /Edit in library/); await p.waitForTimeout(500); },
  'native-digital': async p => { await nav(p, 'Digital studio'); },
  'native-digital-codeplug': async p => { await nav(p, 'Digital studio'); await p.getByRole('radio', { name: new RegExp(data.dmr.profile.name) }).first().click(); await p.waitForTimeout(700); await nav(p, 'Contacts'); },
  'native-signal-idle': async p => { await nav(p, 'Signal lab'); await p.waitForTimeout(400); await generic(p); },
  'native-signal-streaming': async p => { await nav(p, 'Signal lab'); await generic(p); const sim = p.getByLabel('Receiver'); if (await sim.count()) { try { await sim.selectOption('sim'); } catch {} } await click(p, /Start (receiver|simulator)/); await p.waitForTimeout(2600); },
  'native-assistant': async p => { await nav(p, '(Squawk )?Assistant'); await p.waitForTimeout(500); const box = p.getByLabel('Message to the assistant'); if (await box.count()) { await box.fill(data.turn.prompt); await click(p, /^Send$/); await p.waitForTimeout(900); } },
  'native-assistant-setup': async p => { await p.evaluate(() => { window.__noOllama = true; }); await nav(p, '(Squawk )?Assistant'); await p.waitForTimeout(500); },
  'copilot-welcome': async p => { await nav(p, 'Channel library'); await p.locator('table tbody tr').first().click(); await p.keyboard.press('Meta+j'); await p.waitForTimeout(450); },
  'copilot-disconnected': async p => { await p.addInitScript(() => { window.__noOllama = true; }); await p.reload(); await p.waitForTimeout(900); for (const b of await p.getByRole('button', { name: 'Dismiss' }).all()) await b.click().catch(() => {}); await p.getByRole('button', { name: /^Ask Squawk/ }).click(); await p.waitForTimeout(450); },
  'copilot-thinking': async p => { await p.evaluate(() => { window.__slowTurn = true; }); await p.keyboard.press('Meta+j'); await p.waitForTimeout(300); await p.getByLabel('Message to Squawk').fill(data.turn.prompt); await p.keyboard.press('Enter'); await p.waitForTimeout(1600); },
  'copilot-proposal': async p => { await nav(p, 'Channel library'); await p.keyboard.press('Meta+j'); await p.waitForTimeout(300); await p.getByLabel('Message to Squawk').fill(data.turn.prompt); await p.keyboard.press('Enter'); await p.waitForTimeout(1200); },
  'copilot-applied': async p => { await nav(p, 'Channel library'); await p.keyboard.press('Meta+j'); await p.waitForTimeout(300); await p.getByLabel('Message to Squawk').fill(data.turn.prompt); await p.keyboard.press('Enter'); await p.waitForTimeout(1200); await p.locator('#copilot-panel').getByRole('button', { name: /^Apply 1 change/ }).click(); await p.waitForTimeout(900); },
  'copilot-rejected': async p => { await p.keyboard.press('Meta+j'); await p.waitForTimeout(300); await p.getByLabel('Message to Squawk').fill(data.turn.prompt); await p.keyboard.press('Enter'); await p.waitForTimeout(1200); await p.locator('#copilot-panel').getByRole('button', { name: /^Reject/ }).click(); await p.waitForTimeout(500); },
  'copilot-suggestion': async p => { await p.evaluate(() => { window.__tuneTurn = true; }); await nav(p, 'Signal lab'); await p.keyboard.press('Meta+j'); await p.waitForTimeout(300); await p.getByLabel('Message to Squawk').fill('Help me tune the SDR to the 2 m calling frequency, 146.520 MHz NFM'); await p.keyboard.press('Enter'); await p.waitForTimeout(1200); },
  'copilot-tuned': async p => { await p.evaluate(() => { window.__tuneTurn = true; }); await p.keyboard.press('Meta+j'); await p.waitForTimeout(300); await p.getByLabel('Message to Squawk').fill('Help me tune the SDR to the 2 m calling frequency, 146.520 MHz NFM'); await p.keyboard.press('Enter'); await p.waitForTimeout(1200); await p.locator('#copilot-panel').getByRole('button', { name: /Open Signal lab at/ }).click(); await p.waitForTimeout(900); await unblur(p); },
  'copilot-checks': async p => {
    const r = {};
    const focusInfo = () => p.evaluate(() => ({ tag: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label') }));
    const panelOpen = () => p.evaluate(() => document.getElementById('copilot-panel')?.classList.contains('is-open'));
    const launcher = () => p.locator('.copilot-launcher');
    await p.keyboard.press('Meta+j'); await p.waitForTimeout(250);
    r.openWithCmdJ = await panelOpen(); r.focusAfterOpen = await focusInfo();
    await p.keyboard.press('Escape'); await p.waitForTimeout(250);
    r.closedWithEsc = !(await panelOpen()); r.focusAfterClose = await focusInfo();
    r.inertWhenClosed = await p.evaluate(() => document.getElementById('copilot-panel')?.hasAttribute('inert'));
    // Send one message, close, move between pages, reopen: the conversation is still there.
    await p.keyboard.press('Meta+j'); await p.waitForTimeout(250);
    await p.getByLabel('Message to Squawk').fill(data.turn.prompt); await p.keyboard.press('Enter'); await p.waitForTimeout(1100);
    r.contextSent = await p.evaluate(() => window.__lastContext);
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    const pages = ['Overview', 'My radios', 'Channel library', 'Digital studio', 'Signal lab', 'Compatibility', 'Settings'];
    r.launcherOnPages = {};
    for (const name of pages) {
      await nav(p, name);
      const box = await launcher().boundingBox();
      // Is the launcher the topmost element at its centre (not hidden under anything)?
      const top = box ? await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.copilot-launcher') !== null, [box.x + box.width / 2, box.y + box.height / 2]) : false;
      r.launcherOnPages[name] = { visible: !!box, onTop: top };
    }
    await p.keyboard.press('Meta+j'); await p.waitForTimeout(300);
    r.historyKeptAfterNavigation = await p.locator('#copilot-panel .copilot-bubble.from-user').count();
    await p.getByRole('button', { name: 'Open the full assistant workspace' }).click(); await p.waitForTimeout(500);
    r.workspaceShowsSameConversation = await p.locator('.assistant-ws .msg-user').count();
    r.launcherHiddenOnAssistantPage = (await launcher().count()) === 0;
    await nav(p, 'Channel library');
    await p.keyboard.press('Meta+j'); await p.waitForTimeout(300);
    await p.locator('#copilot-panel').getByRole('button', { name: /^Reject/ }).click(); await p.waitForTimeout(300);
    r.rejectCalledCore = await p.evaluate(() => window.__rejected ?? 0);
    r.rejectedBadge = await p.locator('#copilot-panel').getByText('Rejected', { exact: true }).count();
    console.log('COPILOT-CHECKS ' + JSON.stringify(r, null, 1));
  },
  'copilot-context-checks': async p => {
    const r = {};
    await nav(p, 'Channel library'); await p.locator('table tbody tr').nth(2).click(); await p.waitForTimeout(200);
    await p.keyboard.press('Meta+j'); await p.waitForTimeout(250);
    await p.getByLabel('Message to Squawk').fill('explain this channel'); await p.keyboard.press('Enter'); await p.waitForTimeout(900);
    r.library = await p.evaluate(() => window.__lastContext);
    await p.keyboard.press('Escape'); await nav(p, 'Signal lab'); await generic(p); await p.waitForTimeout(300);
    await p.keyboard.press('Meta+j'); await p.waitForTimeout(250);
    await p.getByLabel('Message to Squawk').fill('what am I listening to'); await p.keyboard.press('Enter'); await p.waitForTimeout(900);
    r.signal = await p.evaluate(() => window.__lastContext);
    r.prompts = await p.locator('.copilot-chip').allTextContents();
    console.log('CONTEXT-CHECKS ' + JSON.stringify(r));
  },
  'native-radios-editor': async p => { await nav(p, 'My radios'); await p.locator('tr.row-link', { hasText: 'Baofeng UV-5R import' }).click(); await p.waitForTimeout(900); for (const b of await p.getByRole('button', { name: 'Dismiss' }).all()) await b.click().catch(() => {}); await p.locator('.radio-editor table tbody tr').nth(2).click(); await p.waitForTimeout(300); },
  // Opening a radio on My radios must not replace the Channel library's channels.
  'native-radio-then-library': async p => {
    const lib = async () => ({ title: (await p.locator('.toolbar, .page-head, header').first().textContent())?.slice(0, 120), rows: await p.locator('.library-grid tbody tr').count(), chip: await p.locator('.profile-chip, [class*=profile]').first().textContent().catch(() => null) });
    await nav(p, 'Channel library'); const before = await lib();
    await nav(p, 'My radios'); await p.locator('tr.row-link', { hasText: 'Baofeng UV-5R import' }).click(); await p.waitForTimeout(900);
    const editing = await p.locator('.radio-editor-title').textContent();
    await nav(p, 'Channel library'); await p.waitForTimeout(600); const after = await lib();
    await nav(p, 'My radios'); await p.locator('tr.row-link', { hasText: 'Baofeng UV-5R import' }).click(); await p.waitForTimeout(900);
    await p.getByRole('button', { name: 'Open in library' }).click(); await p.waitForTimeout(900); const explicit = await lib();
    console.log('native-radio-then-library', JSON.stringify({ before, editing, after, explicit }));
  },
  'native-radios-editor-checks': async p => {
    const r = {};
    await nav(p, 'My radios'); await p.locator('tr.row-link', { hasText: 'Baofeng UV-5R import' }).click(); await p.waitForTimeout(900);
    r.panelOpen = await p.locator('.radio-editor').count();
    await p.waitForTimeout(400);
    r.railAway = await p.evaluate(() => { const rail = document.querySelector('.split > .rail'); const r = rail.getBoundingClientRect(); const work = document.querySelector('.work').getBoundingClientRect(); return { inert: rail.hasAttribute('inert'), rightEdgeLeftOfWork: r.right <= work.left + 1, editorLeft: Math.round(document.querySelector('.radio-editor').getBoundingClientRect().left), workLeft: Math.round(work.left) }; });
    r.title = await p.locator('.radio-editor-title').textContent();
    r.channelRows = await p.locator('.radio-editor table tbody tr:not(.group-row)').count();
    const name = p.locator('.radio-editor table tbody tr').nth(1).locator('input.cell-input').first();
    await name.fill('EDITED 1'); await name.press('Tab'); await p.waitForTimeout(700);
    r.savedToCore = await p.evaluate(() => window.__lastSavedName ?? null);
    r.stillOnRadios = (await p.locator('.topbar-title h1').textContent()) === 'My radios';
    await p.keyboard.press('Meta+z'); await p.waitForTimeout(300);
    r.undoRestored = await p.locator('.radio-editor table tbody tr').nth(1).locator('input.cell-input').first().inputValue();
    await p.locator('.radio-editor-head').getByRole('button', { name: /^Close/ }).click(); await p.waitForTimeout(300);
    r.closed = (await p.locator('.radio-editor').count()) === 0;
    await p.waitForTimeout(400);
    r.railBack = await p.evaluate(() => { const rail = document.querySelector('.split > .rail'); return { inert: rail.hasAttribute('inert'), left: Math.round(rail.getBoundingClientRect().left), width: Math.round(rail.getBoundingClientRect().width) }; });
    r.profilesListBack = await p.locator('tr.row-link', { hasText: 'Baofeng UV-5R import' }).count();
    console.log('EDITOR-CHECKS ' + JSON.stringify(r));
  },
  'native-send-menu': async p => { await nav(p, 'Channel library'); const rows = p.locator('.library-grid table tbody tr:not(.group-row)'); await rows.nth(0).click(); await rows.nth(3).click({ modifiers: ['Shift'] }); await rows.nth(1).click({ button: 'right' }); await p.waitForTimeout(300); },
  'native-send-to-radio': async p => { await nav(p, 'Channel library'); const rows = p.locator('.library-grid table tbody tr:not(.group-row)'); await rows.nth(0).click(); await rows.nth(3).click({ modifiers: ['Shift'] }); await rows.nth(1).click({ button: 'right' }); await p.waitForTimeout(250); await p.getByRole('menuitem', { name: /Send 4 channels to a radio/ }).click(); await p.waitForTimeout(500); await p.getByRole('radio', { name: /Baofeng UV-5R import/ }).click(); await p.waitForTimeout(700); },
  'native-send-to-radio-checks': async p => {
    const r = {};
    await nav(p, 'Channel library'); const rows = p.locator('.library-grid table tbody tr:not(.group-row)'); await rows.nth(0).click(); await rows.nth(3).click({ modifiers: ['Shift'] });
    await p.getByRole('toolbar', { name: 'Bulk edit' }).getByRole('button', { name: /^Send to radio/ }).click(); await p.waitForTimeout(500);
    r.radiosListed = await p.locator('[role=dialog] [role=radio]').allTextContents();
    await p.getByRole('radio', { name: /Baofeng UV-5R import/ }).click(); await p.waitForTimeout(700);
    r.plan = await p.locator('.send-plan li').allInnerTexts();
    await p.getByRole('button', { name: /^Add \d+ to/ }).click(); await p.waitForTimeout(1200);
    r.saved = await p.evaluate(() => { const pr = Object.values(window.__profilesForCheck ?? {}); return null; });
    r.toast = (await p.locator('.toast-body').allTextContents()).find(t => t.startsWith('Added')) ?? null;
    r.page = await p.locator('.topbar-title h1').textContent();
    r.tab = await p.locator('.center > .tabs [aria-selected=true]').textContent();
    console.log('SEND-CHECKS ' + JSON.stringify(r));
  },
  'native-compatibility': async p => { await nav(p, 'Compatibility'); },
  'native-settings': async p => { await nav(p, 'Settings'); },
  // Channel lists: a new list made without a radio, with essentials for the area and a radio model.
  'native-list-new': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'New list', exact: true }).click(); await p.waitForTimeout(400);
    await p.getByLabel('Your area (town, state)').fill('Springfield, IL'); await p.waitForTimeout(1200); },
  'native-list-new-model': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'New list', exact: true }).click(); await p.waitForTimeout(400);
    await p.getByLabel('Your area (town, state)').fill('Springfield, IL'); await p.locator('#new-list-model').click(); await p.waitForTimeout(300);
    await p.getByRole('combobox', { name: /^Search \d+ models/ }).fill('UV-5R'); await p.waitForTimeout(200); await p.keyboard.press('Enter'); await p.waitForTimeout(1400);
    await p.getByRole('checkbox', { name: '6m' }).click().catch(() => {}); await p.waitForTimeout(900); },
  'native-list-created': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'New list', exact: true }).click(); await p.waitForTimeout(400);
    await p.locator('#new-list-name').fill('Home'); await p.getByLabel('Your area (town, state)').fill('Springfield, IL'); await p.locator('#new-list-model').click(); await p.waitForTimeout(300);
    await p.getByRole('combobox', { name: /^Search \d+ models/ }).fill('UV-5R'); await p.waitForTimeout(200); await p.keyboard.press('Enter'); await p.waitForTimeout(1400);
    await p.getByRole('button', { name: /^Create list/ }).click(); await p.waitForTimeout(1200);
    console.log('native-list-created', JSON.stringify(await p.evaluate(() => ({ bar: document.querySelector('.list-bar')?.textContent, rows: document.querySelectorAll('.library-grid tbody tr:not(.group-row)').length, lastList: localStorage.getItem('squawk.lastList') })))); },
  'native-list-switcher': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'New list', exact: true }).click(); await p.waitForTimeout(400);
    await p.locator('#new-list-name').fill('Road trip'); await p.getByRole('checkbox', { name: /Start with essentials/ }).click(); await p.getByRole('button', { name: 'Create empty list' }).click(); await p.waitForTimeout(1200);
    await p.locator('.list-switch').click(); await p.waitForTimeout(400); },
  'native-list-wontfit': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Choose a radio' }).click(); await p.waitForTimeout(300);
    await p.locator('#list-model').click(); await p.waitForTimeout(200); await p.getByRole('combobox', { name: /^Search \d+ models/ }).fill('UV-5R'); await p.waitForTimeout(200); await p.keyboard.press('Enter'); await p.waitForTimeout(200);
    await p.getByRole('button', { name: 'Use this radio' }).click(); await p.waitForTimeout(900); await p.locator('.fit-flag').click(); await p.waitForTimeout(400);
    await p.locator('.library-grid tbody tr').first().click(); await p.waitForTimeout(300);
    console.log('native-list-wontfit', JSON.stringify(await p.evaluate(() => ({ bar: document.querySelector('.list-bar')?.textContent, rows: [...document.querySelectorAll('.library-grid tbody tr')].map(r => r.textContent.slice(0, 40)), flag: document.querySelector('.fit-x')?.getAttribute('aria-label') })))); },
  // Amateur channels transmit too (ADR-008).
  'native-tx-add-repeater': async p => { await p.addInitScript(() => { try { localStorage.setItem('squawk.homeArea', 'Springfield, IL'); } catch {} }); await p.reload(); await p.waitForTimeout(800); await nav(p, 'Channel library');
    await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(700);
    await p.getByRole('list', { name: 'Repeaters' }).getByRole('button', { name: 'Add', exact: true }).first().click(); await p.waitForTimeout(300); await p.getByRole('button', { name: 'Done' }).click(); await p.waitForTimeout(500); },
  'native-tx-bulk-simplex': async p => { await nav(p, 'Channel library'); await p.getByRole('checkbox', { name: 'Select National Call (RX)' }).click(); await p.getByRole('checkbox', { name: 'Select UHF Calling (RX)' }).click(); await p.getByRole('checkbox', { name: 'Select Weather RX' }).click(); await p.waitForTimeout(200);
    await p.getByRole('button', { name: 'Transmit on receive' }).click(); await p.waitForTimeout(500);
    console.log('native-tx-bulk-simplex', JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('.library-grid tbody tr')].map(r => `${r.querySelector('input.cell-input')?.value} | ${r.children[4]?.textContent}`)))); },
  'native-settings-channels': async p => { await p.keyboard.press('Meta+Comma'); await p.waitForTimeout(500); await p.getByText('Amateur channels transmit too').scrollIntoViewIfNeeded(); await p.waitForTimeout(200); },
  // Side by side: a new list opens beside the main one; channels copy across.
  'native-list-beside': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'New list', exact: true }).click(); await p.waitForTimeout(400);
    await p.locator('#new-list-name').fill('Home'); await p.getByLabel('Your area (town, state)').fill('Springfield, IL'); await p.locator('#new-list-model').click(); await p.waitForTimeout(300);
    await p.getByRole('combobox', { name: /^Search \d+ models/ }).fill('UV-5R'); await p.waitForTimeout(200); await p.keyboard.press('Enter'); await p.waitForTimeout(1400);
    await p.getByRole('button', { name: /^Create list/ }).click(); await p.waitForTimeout(1200); },
  'native-list-beside-copied': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'New list', exact: true }).click(); await p.waitForTimeout(400);
    await p.locator('#new-list-name').fill('Home'); await p.getByLabel('Your area (town, state)').fill('Springfield, IL'); await p.waitForTimeout(1400);
    await p.getByRole('button', { name: /^Create list/ }).click(); await p.waitForTimeout(1200);
    // Copy two main channels across with the bulk button, and drag one more.
    const main = p.locator('.library-split > .library');
    await main.getByRole('checkbox', { name: 'Select UHF Calling (RX)' }).click(); await main.getByRole('checkbox', { name: 'Select DMR Example (RX)' }).click(); await p.waitForTimeout(200);
    await main.getByRole('toolbar', { name: 'Bulk edit' }).getByRole('button', { name: /^Copy to/ }).click(); await p.waitForTimeout(800);
    await p.evaluate(() => {
      // HTML5 drag and drop with a real DataTransfer: dragstart on the row, dragover and drop on the panel.
      const row = [...document.querySelectorAll('.library-split > .library .library-grid tbody tr')].find(r => r.querySelector('input.cell-input')?.value === 'Weather RX');
      const panel = document.querySelector('.library-split-side .library-grid'); const dt = new DataTransfer();
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      panel.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      panel.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }); await p.waitForTimeout(800);
    console.log('native-list-beside-copied', JSON.stringify(await p.evaluate(() => ({ beside: [...document.querySelectorAll('.library-split-side .library-grid tbody tr')].map(r => `${r.querySelector('input.cell-input')?.value} | ${r.children[4]?.textContent}`), main: document.querySelectorAll('.library-split > .library .library-grid tbody tr').length, headers: [...document.querySelectorAll('.library-split-side .library-grid thead th')].map(t => t.textContent).filter(Boolean) })))); },
  'native-list-beside-main': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'New list', exact: true }).click(); await p.waitForTimeout(400);
    await p.locator('#new-list-name').fill('Home'); await p.getByRole('checkbox', { name: /Start with essentials/ }).click(); await p.getByRole('button', { name: 'Create empty list' }).click(); await p.waitForTimeout(1000);
    await p.getByRole('button', { name: 'Make main', exact: true }).click(); await p.waitForTimeout(1200);
    console.log('native-list-beside-main', JSON.stringify(await p.evaluate(() => ({ main: document.querySelector('.library-split > .library .list-name')?.textContent, beside: document.querySelector('.library-split-side .list-name')?.textContent })))); },
  'native-list-details-drawer': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'New list', exact: true }).click(); await p.waitForTimeout(400);
    await p.locator('#new-list-name').fill('Home'); await p.getByLabel('Your area (town, state)').fill('Springfield, IL'); await p.waitForTimeout(1400);
    await p.getByRole('button', { name: /^Create list/ }).click(); await p.waitForTimeout(1200);
    const shown = () => p.evaluate(() => ({ details: document.querySelector('.library-split-details .library-inspector')?.getAttribute('aria-label') ?? null, name: document.querySelector('.library-split-details #insp-name')?.value ?? null }));
    const atStart = await shown();
    const side = p.locator('.library-split-side');
    await side.locator('.library-grid tbody tr').nth(4).click({ position: { x: 70, y: 12 } }); await p.waitForTimeout(400);
    const beside = await shown();
    await p.screenshot({ path: `${out}/native-list-details-beside.png` });
    await p.locator('.library-split > .library .library-grid tbody tr').nth(2).click({ position: { x: 70, y: 12 } }); await p.waitForTimeout(400);
    const main = await shown();
    await p.getByRole('button', { name: 'Hide details (Esc)' }).click(); await p.waitForTimeout(300);
    const hidden = await shown();
    await side.getByRole('button', { name: /^Show inspector/ }).click(); await p.waitForTimeout(300);
    console.log('native-list-details', JSON.stringify({ atStart, beside, main, hidden, reopened: await shown() })); },
  'native-list-beside-edit': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'New list', exact: true }).click(); await p.waitForTimeout(400);
    await p.locator('#new-list-name').fill('Home'); await p.getByRole('checkbox', { name: /Start with essentials/ }).click(); await p.getByRole('button', { name: 'Create empty list' }).click(); await p.waitForTimeout(1000);
    const side = p.locator('.library-split-side');
    await side.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(500); await p.getByRole('button', { name: 'Blank channel' }).click(); await p.waitForTimeout(300);
    await side.locator('input.cell-input').first().fill('Simplex 52'); await p.waitForTimeout(900);
    await side.getByRole('button', { name: /Undo/ }).click(); await p.waitForTimeout(900);
    console.log('native-list-beside-edit', JSON.stringify(await p.evaluate(() => ({ name: document.querySelector('.library-split-side input.cell-input')?.value, saved: (() => { const id = localStorage.getItem('squawk.beside.last'); return id; })(), rows: document.querySelectorAll('.library-split-side .library-grid tbody tr').length }))));
    console.log('native-list-beside-saved', JSON.stringify(await p.evaluate(() => window.__lastSaved))); },
  // Squawk Messages (simulated node; synthetic people and messages).
  'native-messages-connect': async p => { await p.addInitScript(() => { window.__meshNone = true; }); await p.reload(); await p.waitForTimeout(700); await nav(p, 'Messages'); await p.waitForTimeout(600); },
  'native-messages-thread': async p => { await nav(p, 'Messages'); await p.waitForTimeout(700); },
  'native-messages-sent': async p => { await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByLabel(/^Message Ana/).fill('On the summit now, coming down in an hour.'); await p.keyboard.press('Enter'); await p.waitForTimeout(250); await p.screenshot({ path: `${out}/native-messages-sending.png` }); await p.waitForTimeout(900); },
  'native-messages-group': async p => { await nav(p, 'Messages'); await p.waitForTimeout(400); await p.locator('.conv', { hasText: 'Trailhead' }).click(); await p.waitForTimeout(500); },
  'native-messages-new-group': async p => { await nav(p, 'Messages'); await p.waitForTimeout(400); await p.getByRole('button', { name: 'New group' }).click(); await p.waitForTimeout(300);
    await p.locator('#group-name').fill('Ridge crew'); await p.getByRole('button', { name: 'Review' }).click(); await p.waitForTimeout(300); },
  'native-messages-invite': async p => { await nav(p, 'Messages'); await p.waitForTimeout(400); await p.getByRole('button', { name: 'New group' }).click(); await p.waitForTimeout(300);
    await p.locator('#group-name').fill('Ridge crew'); await p.getByRole('button', { name: 'Review' }).click(); await p.waitForTimeout(200);
    await p.getByRole('checkbox', { name: /I understand/ }).click(); await p.getByRole('button', { name: /^Add group to/ }).click(); await p.waitForTimeout(700); },
  'native-messages-join-mismatch': async p => { await nav(p, 'Messages'); await p.waitForTimeout(400); await p.getByRole('button', { name: 'Join a group from an invite link' }).click(); await p.waitForTimeout(300);
    await p.locator('#invite-url').fill('https://meshtastic.org/e/?add=true#CgkSAQEaBVZhbGxleQ'); await p.getByRole('button', { name: 'Read invite' }).click(); await p.waitForTimeout(500); },
  'native-messages-assistant': async p => { await p.evaluate(() => { window.__draftTurn = true; }); await nav(p, 'Messages'); await p.waitForTimeout(400); await p.locator('.conv', { hasText: 'Cleo' }).click(); await p.waitForTimeout(400);
    await p.keyboard.press('Meta+j'); await p.waitForTimeout(300); await p.getByLabel('Message to Squawk').fill('Why did my message to Cleo not go through? Help me follow up.'); await p.keyboard.press('Enter'); await p.waitForTimeout(1200); },
  'native-messages-drafted': async p => { await p.evaluate(() => { window.__draftTurn = true; }); await nav(p, 'Messages'); await p.waitForTimeout(400); await p.locator('.conv', { hasText: 'Ana' }).click(); await p.waitForTimeout(300);
    await p.keyboard.press('Meta+j'); await p.waitForTimeout(300); await p.getByLabel('Message to Squawk').fill('Why did my message to Cleo not go through? Help me follow up.'); await p.keyboard.press('Enter'); await p.waitForTimeout(1200);
    await p.locator('#copilot-panel').getByRole('button', { name: /Open draft to/ }).click(); await p.waitForTimeout(900); },
  'native-node-settings': async p => { await p.addInitScript(() => { window.__meshTeam = true; }); await p.reload(); await p.waitForTimeout(700); await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: 'Node settings' }).click(); await p.waitForTimeout(400); },
  'native-public-plan': async p => { await p.addInitScript(() => { window.__meshTeam = true; }); await p.reload(); await p.waitForTimeout(700); await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: 'Node settings' }).click(); await p.waitForTimeout(300);
    await p.getByRole('button', { name: /Join the public mesh/ }).click(); await p.waitForTimeout(500); await p.getByRole('checkbox', { name: /I approve/ }).click(); await p.waitForTimeout(150); },
  'native-public-working': async p => { await p.addInitScript(() => { window.__meshTeam = true; window.__slowApply = true; }); await p.reload(); await p.waitForTimeout(700); await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: 'Node settings' }).click(); await p.waitForTimeout(300);
    await p.getByRole('button', { name: /Join the public mesh/ }).click(); await p.waitForTimeout(500); await p.getByRole('checkbox', { name: /I approve/ }).click(); await p.getByRole('button', { name: /^Back up and change/ }).click(); await p.waitForTimeout(800); },
  'native-public-done': async p => { await p.addInitScript(() => { window.__meshTeam = true; }); await p.reload(); await p.waitForTimeout(700); await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: 'Node settings' }).click(); await p.waitForTimeout(300);
    await p.getByRole('button', { name: /Join the public mesh/ }).click(); await p.waitForTimeout(500); await p.getByRole('checkbox', { name: /I approve/ }).click(); await p.getByRole('button', { name: /^Back up and change/ }).click(); await p.waitForTimeout(1600); },
  'native-node-channels': async p => { await p.addInitScript(() => { window.__meshDup = true; }); await p.reload(); await p.waitForTimeout(700); await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: 'Node settings' }).click(); await p.waitForTimeout(400); },
  'native-remove-plan': async p => { await p.addInitScript(() => { window.__meshDup = true; }); await p.reload(); await p.waitForTimeout(700); await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: 'Node settings' }).click(); await p.waitForTimeout(300);
    await p.getByRole('button', { name: /Remove/ }).first().click(); await p.waitForTimeout(500); },
  'native-team-create': async p => { await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: /^Team setup/ }).click(); await p.waitForTimeout(400);
    await p.locator('#team-name').fill('ERT'); await p.locator('#team-extra').fill('Command'); await p.waitForTimeout(150); },
  'native-team-view': async p => { await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: /^Team setup/ }).click(); await p.waitForTimeout(400);
    await p.locator('#team-name').fill('ERT'); await p.locator('#team-extra').fill('Command'); await p.getByRole('button', { name: 'Create team' }).click(); await p.waitForTimeout(500); },
  'native-team-setup': async p => { await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: /^Team setup/ }).click(); await p.waitForTimeout(400);
    await p.locator('#team-name').fill('ERT'); await p.locator('#team-extra').fill('Command'); await p.getByRole('button', { name: 'Create team' }).click(); await p.waitForTimeout(500);
    await p.getByRole('button', { name: /Set up radios/ }).click(); await p.waitForTimeout(900); },
  'native-team-done': async p => { await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: /^Team setup/ }).click(); await p.waitForTimeout(400);
    await p.locator('#team-name').fill('ERT'); await p.locator('#team-extra').fill('Command'); await p.getByRole('button', { name: 'Create team' }).click(); await p.waitForTimeout(500);
    await p.getByRole('button', { name: /Set up radios/ }).click(); await p.waitForTimeout(900); await p.getByRole('button', { name: /^Back up and set up as/ }).click(); await p.waitForTimeout(1500); },
  'native-team-qr': async p => { await nav(p, 'Messages'); await p.waitForTimeout(500); await p.getByRole('button', { name: /^Team setup/ }).click(); await p.waitForTimeout(400);
    await p.locator('#team-name').fill('ERT'); await p.getByRole('button', { name: 'Create team' }).click(); await p.waitForTimeout(500);
    await p.getByRole('button', { name: /QR code for phones/ }).click(); await p.waitForTimeout(600); },
  'native-radio-team-plan': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Team plan', exact: true }).click(); await p.waitForTimeout(400);
    await p.locator('#team-plan-name').fill('ERT channels'); await p.locator('#team-plan-area').fill('Springfield, IL'); await p.waitForTimeout(1400);
    await p.locator('.team-preview').scrollIntoViewIfNeeded(); await p.waitForTimeout(200); },
  'native-radio-team-share': async p => { await nav(p, 'Channel library'); await p.waitForTimeout(300); await p.getByRole('button', { name: /Share with team/ }).click(); await p.waitForTimeout(400);
    await p.locator('#share-model').click(); await p.waitForTimeout(300); await p.getByRole('combobox', { name: /^Search \d+ models/ }).fill('UV-5R'); await p.waitForTimeout(200); await p.keyboard.press('Enter'); await p.waitForTimeout(1400); },
  'native-messages-offline': async p => { await p.addInitScript(() => { window.__meshOffline = true; }); await p.reload(); await p.waitForTimeout(700); await nav(p, 'Messages'); await p.waitForTimeout(700); },
  // Library: Add channel opens the repeater search (starts near Your area).
  'native-add-channel-near': async p => { await p.addInitScript(() => { try { localStorage.setItem('squawk.homeArea', 'Springfield, IL'); } catch {} }); await p.reload(); await p.waitForTimeout(800); await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(700); },
  'native-add-channel-added': async p => { await p.addInitScript(() => { try { localStorage.setItem('squawk.homeArea', 'Springfield, IL'); } catch {} }); await p.reload(); await p.waitForTimeout(800); await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(700);
    const list = p.getByRole('list', { name: 'Repeaters' }); await list.getByRole('button', { name: 'Add', exact: true }).first().click(); await p.waitForTimeout(300); await list.getByRole('button', { name: 'Add', exact: true }).nth(1).click(); await p.waitForTimeout(400); },
  'native-add-channel-done': async p => { await p.addInitScript(() => { try { localStorage.setItem('squawk.homeArea', 'Springfield, IL'); } catch {} }); await p.reload(); await p.waitForTimeout(800); await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(700);
    await p.getByRole('list', { name: 'Repeaters' }).getByRole('button', { name: 'Add', exact: true }).first().click(); await p.waitForTimeout(300); await p.getByRole('button', { name: 'Done' }).click(); await p.waitForTimeout(500); },
  'native-add-channel-frequency': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(300); await p.getByLabel(/Find a repeater by callsign/).fill('146.9'); await p.waitForTimeout(700); },
  'native-add-channel-near-weather-added': async p => { await p.addInitScript(() => { try { localStorage.setItem('squawk.homeArea', 'Springfield, IL'); } catch {} }); await p.reload(); await p.waitForTimeout(800); await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(700);
    await p.getByRole('region', { name: /^Weather for/ }).getByRole('button', { name: 'Add', exact: true }).first().click(); await p.waitForTimeout(500); },
  'native-add-channel-weather': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(300); await p.getByLabel(/Find a repeater by callsign/).fill('weather'); await p.waitForTimeout(700); },
  'native-add-channel-weather-added': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(300); await p.getByLabel(/Find a repeater by callsign/).fill('weather'); await p.waitForTimeout(700);
    await p.getByRole('region', { name: 'Weather channels' }).getByRole('button', { name: /^Add all/ }).click(); await p.waitForTimeout(500); },
  'native-add-channel-ambiguous': async p => { await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(300); await p.getByLabel('Near a town (town, state)').fill('Springfield'); await p.waitForTimeout(700); },
  'native-add-channel-nolists': async p => { await p.addInitScript(() => { window.__noSources = true; try { localStorage.setItem('squawk.directoryAuto', 'off'); } catch {} }); await p.reload(); await p.waitForTimeout(800); await nav(p, 'Channel library'); await p.getByRole('button', { name: 'Add channel', exact: true }).click(); await p.waitForTimeout(700); },
  // Repeater finder: the free directory downloads once on first start (a fresh install has no lists).
  'copilot-first-run': async p => { await p.addInitScript(() => { window.__noSources = true; window.__slowDirectory = true; }); await p.reload(); await p.waitForTimeout(500); await p.getByRole('button', { name: /^Ask Squawk/ }).click(); await p.waitForTimeout(450); },
  'copilot-first-run-done': async p => { await p.addInitScript(() => { window.__noSources = true; }); await p.reload(); await p.waitForTimeout(2400); },
  'copilot-directory-offer': async p => { await p.addInitScript(() => { window.__noSources = true; try { localStorage.setItem('squawk.directoryAuto', 'off'); } catch {} }); await p.reload(); await p.waitForTimeout(800); await p.getByRole('button', { name: /^Ask Squawk/ }).click(); await p.waitForTimeout(450); },
  'native-settings-area': async p => { await nav(p, 'Settings'); await p.getByLabel('Your area (town and state)').fill('Springfield, IL'); await p.waitForTimeout(200); },
  'copilot-near-me': async p => { await nav(p, 'Settings'); await p.getByLabel('Your area (town and state)').fill('Springfield, IL'); await nav(p, 'Overview'); await p.keyboard.press('Meta+j'); await p.waitForTimeout(300);
    await p.locator('#copilot-panel').getByRole('button', { name: 'Find repeaters near me' }).click(); await p.waitForTimeout(900);
    console.log('copilot-near-me context', JSON.stringify(await p.evaluate(() => window.__lastContext))); },
  'browser-overview': async p => {},
  'browser-signal': async p => { await nav(p, 'Signal lab'); },
  'browser-assistant': async p => { await nav(p, '(Squawk )?Assistant'); },
};
for (const [name, run] of Object.entries(scenes)) {
  if (only.length && !only.includes(name)) continue;
  const { p, ctx } = await open(name.startsWith('native') || name.startsWith('copilot'));
  try { await run(p); } catch (e) { console.log(name, 'step failed:', String(e).split('\n')[0]); }
  // Layout QA: any scroll container wider than its box, or anything poking past the window edge.
  const issues = await p.evaluate(() => {
    const out = [];
    const W = window.innerWidth;
    if (document.documentElement.scrollWidth > W + 1) out.push(`page scrolls horizontally (${document.documentElement.scrollWidth} > ${W})`);
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const id = el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '') + (el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : '');
      if (/(auto|scroll)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 2) out.push(`h-scroll ${id} (${el.scrollWidth}>${el.clientWidth})`);
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > W + 1 && !el.closest('.toasts')) out.push(`past right edge ${id} (${Math.round(r.right)})`);
    }
    return [...new Set(out)].slice(0, 12);
  });
  if (issues.length) console.log(name, 'LAYOUT', JSON.stringify(issues));
  await shot(p, `${name}${theme === 'dark' ? '-dark' : ''}${suffix}`);
  console.log('shot', name);
  await ctx.close();
}
await browser.close();
