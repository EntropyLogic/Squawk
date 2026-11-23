/**
 * The second channel list shown beside the main one: its own draft, undo history and autosave.
 * Edits show at once and are saved 400 ms after the last change, as a new revision of that list
 * (saved with the expected head, one save at a time). A draft with validation errors is kept on
 * screen and not saved, like the main list.
 */
import { useCallback, useRef, useState } from 'react';
import type { RadioProfile } from '../domain/types';
import { parseProfile } from '../domain/profileCodec';
import { validateProfile } from '../domain/validation';
import { describeError } from '../domain/adapterErrors';
import type { RadioClient } from '../services/radio';

export function useSideList(radio: RadioClient | null, notify: (m: string, kind?: 'info' | 'success' | 'error') => void, onSaved?: () => void) {
  const [profile, setProfile] = useState<RadioProfile | null>(null);
  const current = useRef<RadioProfile | null>(null);
  const head = useRef<number | null>(null);
  const past = useRef<RadioProfile[]>([]);
  const future = useRef<RadioProfile[]>([]);
  const [, bump] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;

  const put = (p: RadioProfile | null) => { current.current = p; setProfile(p); };
  const save = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    chain.current = chain.current.then(async () => {
      const cur = current.current;
      if (!radio || !cur || head.current === null || cur.revision <= head.current) return;
      if (validateProfile(cur).some(i => i.level === 'error')) return;
      try { const out = await radio.saveProfile(cur, head.current); head.current = out.headRevision; savedRef.current?.(); }
      catch (e) { notify(`“${cur.name}” could not be saved: ${describeError(e)}`, 'error'); }
    }).catch(() => undefined);
    return chain.current;
  }, [radio, notify]);

  /** Shows a stored list (saving the one shown before). */
  const open = useCallback(async (id: string) => {
    await save();
    if (!radio) return;
    try {
      const parsed = parseProfile(await radio.loadProfile(id));
      if (!parsed.ok) throw { code: 'NOT_FOUND', message: 'That list could not be loaded.' };
      head.current = parsed.value.revision; past.current = []; future.current = []; put(parsed.value);
    } catch (e) { notify(`Could not open that list: ${describeError(e)}`, 'error'); }
  }, [radio, save, notify]);
  /** Shows a list that was just stored (e.g. a new list). */
  const show = useCallback(async (p: RadioProfile) => { await save(); head.current = p.revision; past.current = []; future.current = []; put(p); }, [save]);
  const close = useCallback(async () => { await save(); head.current = null; past.current = []; future.current = []; put(null); }, [save]);

  const edit = useCallback((next: RadioProfile, message?: string) => {
    const cur = current.current;
    if (!cur) return;
    past.current = [...past.current.slice(-99), cur]; future.current = [];
    put(next); bump(x => x + 1);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 400);
    if (message) notify(message);
  }, [save, notify]);
  /** Undo and redo keep the revision moving forward, so each step saves as a new revision. */
  const step = (from: { current: RadioProfile[] }, to: { current: RadioProfile[] }, label: string) => {
    const cur = current.current;
    const target = from.current[from.current.length - 1];
    if (!cur || !target) return;
    from.current = from.current.slice(0, -1); to.current = [...to.current, cur];
    put({ ...target, revision: cur.revision + 1, updatedAt: new Date().toISOString() }); bump(x => x + 1);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 400);
    notify(label, 'info');
  };
  const undo = () => step(past, future, 'Undid the last change in the list beside.');
  const redo = () => step(future, past, 'Redid the change in the list beside.');

  return { profile, open, show, close, edit, undo, redo, canUndo: past.current.length > 0, canRedo: future.current.length > 0, flush: save };
}
