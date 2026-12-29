import { describe, expect, it, vi } from 'vitest';
import { BrowserDemoRepository, BROWSER_KEYS, NativeSqliteRepository, type Invoke, type NativeCommand } from '../src/services/repository';
import { DEMO_PROFILE } from '../src/domain/fixtures';
import type { RadioProfile } from '../src/domain/types';

class MemoryStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}
const blocked = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceeded'); }, removeItem() { throw new Error('SecurityError'); } };

describe('BrowserDemoRepository (localStorage demo)', () => {
  it('falls back to the starter sample for hostile or corrupt stored data', async () => {
    for (const raw of ['not json', '[]', '{"__proto__":{"x":1},"schemaVersion":1}', JSON.stringify({ ...DEMO_PROFILE, extra: true }), JSON.stringify({ ...DEMO_PROFILE, schemaVersion: 9 })]) {
      const storage = new MemoryStorage();
      storage.setItem(BROWSER_KEYS.profile, raw);
      const r = await new BrowserDemoRepository(storage).load();
      expect(r.source).toBe('starter-sample');
      expect(r.notice).toMatch(/unreadable/);
      expect(r.profile).toEqual(DEMO_PROFILE);
      expect(storage.getItem(BROWSER_KEYS.profile)).toBe(raw); // not silently deleted
    }
  });
  it('round-trips a saved profile and keeps drafts with semantic errors', async () => {
    const storage = new MemoryStorage();
    const repo = new BrowserDemoRepository(storage);
    const draft: RadioProfile = { ...structuredClone(DEMO_PROFILE), revision: 7, channels: [{ ...DEMO_PROFILE.channels[0], rxMHz: 0 }] };
    expect((await repo.save(draft)).state).toBe('saved');
    expect((await repo.load()).profile).toEqual(draft);
  });
  it('keeps at most 25 snapshots and drops malformed entries', async () => {
    const storage = new MemoryStorage();
    storage.setItem(BROWSER_KEYS.snapshots, JSON.stringify([{ timestamp: 'x', profile: { bad: true } }, 'junk']));
    const repo = new BrowserDemoRepository(storage);
    for (let i = 1; i <= 30; i++) await repo.snapshot({ ...DEMO_PROFILE, revision: i });
    const list = await repo.listSnapshots();
    expect(list).toHaveLength(25);
    expect(list[0].revision).toBe(30);
  });
  it('never throws when storage is blocked', async () => {
    const repo = new BrowserDemoRepository(blocked);
    expect((await repo.load()).source).toBe('starter-sample');
    expect((await repo.save(DEMO_PROFILE)).state).toBe('error');
    expect(await repo.listSnapshots()).toEqual([]);
    await expect(repo.reset()).resolves.toEqual(DEMO_PROFILE);
  });
  it('labels itself as unencrypted demo storage', async () => {
    const info = await new BrowserDemoRepository(new MemoryStorage()).info();
    expect(info.detail).toMatch(/Not encrypted/);
    expect(info.detail).toMatch(/not radio backups/);
  });
});

function fakeNative(initial: unknown = null) {
  let head: RadioProfile | null = initial === null ? null : structuredClone(initial as RadioProfile);
  const calls: Array<{ command: NativeCommand; args?: Record<string, unknown> }> = [];
  const invoke = vi.fn(async (command: NativeCommand, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === 'profile_load') return head;
    if (command === 'profile_save') {
      const p = args!.profile as RadioProfile;
      const expected = (args!.expectedHead ?? null) as number | null;
      if ((head?.revision ?? null) !== expected) throw { code: 'REVISION_CONFLICT', message: `expected ${expected}` };
      head = structuredClone(p);
      return { profileId: p.id, headRevision: p.revision, created: expected === null };
    }
    if (command === 'profile_snapshot') return { profileId: 'demo-home', revision: head!.revision, sha256: 'a'.repeat(64), actor: 'user', createdAt: '2026-11-19T00:00:00Z' };
    if (command === 'profile_revisions') return [];
    if (command === 'storage_status') return { backend: 'sqlite', schemaVersion: 1, profiles: 1, revisions: 0, backups: 0, audit: { entries: 1, intact: true } };
    throw new Error(`unexpected ${command}`);
  }) as unknown as Invoke;
  return { invoke, calls, head: () => head };
}

describe('NativeSqliteRepository (Tauri commands)', () => {
  it('seeds the starter sample once when the database is empty', async () => {
    const f = fakeNative();
    const r = await new NativeSqliteRepository(f.invoke).load();
    expect(r.source).toBe('starter-sample');
    expect(f.calls.map(c => c.command)).toEqual(['profile_load', 'profile_save']);
    expect(f.calls[1].args!.expectedHead).toBeNull();
  });
  it('two concurrent first loads (StrictMode double effect) both succeed and seed exactly once', async () => {
    const f = fakeNative();
    const [a, b] = await Promise.all([new NativeSqliteRepository(f.invoke).load(), new NativeSqliteRepository(f.invoke).load()]);
    expect([a.profile, b.profile]).toEqual([DEMO_PROFILE, DEMO_PROFILE]);
    const saves = f.calls.filter(c => c.command === 'profile_save');
    expect(saves.length).toBe(2); // the second attempt hits REVISION_CONFLICT and falls back to the stored profile
    expect(f.head()).toEqual(DEMO_PROFILE);
  });
  it('rejects a malformed profile coming back from the core', async () => {
    const f = fakeNative({ ...DEMO_PROFILE, channels: 'nope' });
    await expect(new NativeSqliteRepository(f.invoke).load()).rejects.toMatchObject({ code: 'INTEGRITY' });
  });
  it('does not persist drafts with validation errors and does not call the core', async () => {
    const f = fakeNative(DEMO_PROFILE);
    const repo = new NativeSqliteRepository(f.invoke);
    await repo.load();
    const bad = { ...DEMO_PROFILE, revision: 2, contacts: [{ ...DEMO_PROFILE.contacts[0], dmrId: 0 }] };
    const status = await repo.save(bad);
    expect(status.state).toBe('skipped-invalid');
    expect(f.calls.filter(c => c.command === 'profile_save')).toHaveLength(0);
  });
  it('serializes saves with the expected head so no write is lost or reordered', async () => {
    const f = fakeNative(DEMO_PROFILE);
    const repo = new NativeSqliteRepository(f.invoke);
    await repo.load();
    const results = await Promise.all([2, 3, 4].map(rev => repo.save({ ...DEMO_PROFILE, revision: rev, name: `R${rev}` })));
    expect(results.map(r => r.state)).toEqual(['saved', 'saved', 'saved']);
    expect(f.calls.filter(c => c.command === 'profile_save').map(c => c.args!.expectedHead)).toEqual([1, 2, 3]);
    expect(f.head()!.name).toBe('R4');
  });
  it('surfaces revision conflicts as a normalized error instead of overwriting', async () => {
    const f = fakeNative(DEMO_PROFILE);
    const repo = new NativeSqliteRepository(f.invoke);
    await repo.load();
    // Another writer advanced the head behind our back.
    (f.head() as RadioProfile).revision = 9;
    const status = await repo.save({ ...DEMO_PROFILE, revision: 2 });
    expect(status).toMatchObject({ state: 'error', error: { code: 'REVISION_CONFLICT', title: 'Profile changed elsewhere' } });
  });
  it('reset appends a new revision rather than deleting history', async () => {
    const f = fakeNative(DEMO_PROFILE);
    const repo = new NativeSqliteRepository(f.invoke);
    await repo.load();
    const next = await repo.reset({ ...DEMO_PROFILE, revision: 1 });
    expect(next.revision).toBe(2);
    expect(f.head()!.revision).toBe(2);
  });
});

/** A core with several stored profiles, keyed by id. */
function fakeStore(initial: RadioProfile[]) {
  const store = new Map(initial.map(p => [p.id, structuredClone(p)]));
  const invoke = vi.fn(async (command: NativeCommand, args?: Record<string, unknown>) => {
    if (command === 'profile_load') return store.get(args!.id as string) ?? null;
    if (command === 'profile_save') {
      const p = args!.profile as RadioProfile;
      const expected = (args!.expectedHead ?? null) as number | null;
      if ((store.get(p.id)?.revision ?? null) !== expected) throw { code: 'REVISION_CONFLICT', message: `expected ${expected}` };
      store.set(p.id, structuredClone(p));
      return { profileId: p.id, headRevision: p.revision, created: expected === null };
    }
    throw new Error(`unexpected ${command}`);
  }) as unknown as Invoke;
  return { invoke, store };
}

describe('NativeSqliteRepository with several lists', () => {
  const list = (id: string, name: string): RadioProfile => ({ ...structuredClone(DEMO_PROFILE), id, name, targetRadioModel: null });
  it('creates a new list, switches to it, and keeps saving it with its own head', async () => {
    const f = fakeStore([DEMO_PROFILE]);
    const repo = new NativeSqliteRepository(f.invoke);
    await repo.load();
    const out = await repo.create(list('list-abc', 'Road trip'));
    expect([out.profile.name, repo.activeProfileId]).toEqual(['Road trip', 'list-abc']);
    expect((await repo.save({ ...out.profile, revision: 2, name: 'Road trip 2' })).state).toBe('saved');
    expect(f.store.get('list-abc')!.name).toBe('Road trip 2');
    expect(f.store.get('demo-home')!.revision).toBe(1);
    await expect(repo.create(list('list-abc', 'Again'))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    await expect(repo.create({ ...list('list-bad', ''), name: '' })).rejects.toMatchObject({ code: 'INVALID_PROFILE' });
  });
  it('reopens the last list, or the starter profile if that list is gone', async () => {
    const f = fakeStore([DEMO_PROFILE, list('list-home', 'Home')]);
    const a = new NativeSqliteRepository(f.invoke, 'list-home');
    expect((await a.load()).profile.name).toBe('Home');
    const b = new NativeSqliteRepository(f.invoke, 'list-gone');
    expect((await b.load()).profile.id).toBe('demo-home');
    expect(b.activeProfileId).toBe('demo-home');
  });
  it('reset puts the starter sample back without touching the open list', async () => {
    const f = fakeStore([DEMO_PROFILE, list('list-home', 'Home')]);
    const repo = new NativeSqliteRepository(f.invoke, 'list-home');
    const open = (await repo.load()).profile;
    const next = await repo.reset(open);
    expect([next.id, repo.activeProfileId]).toEqual(['demo-home', 'demo-home']);
    expect(f.store.get('demo-home')!.revision).toBe(2);
    expect(f.store.get('list-home')!.revision).toBe(1);
  });
});
