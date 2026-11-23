import { describe, expect, it } from 'vitest';
import { avatar, BROADCAST, heardText, statusText, utf8Bytes } from '../src/services/mesh';

describe('Messages wording', () => {
  it('delivery states say what the mesh reported, no more', () => {
    const m = (status: Parameters<typeof statusText>[0]['status'], extra: Partial<Parameters<typeof statusText>[0]> = {}) => statusText({ status, statusDetail: null, proof: null, toNum: 0xa1, ...extra });
    expect(m('sending').label).toBe('Sending…');
    expect(m('relayed').label).toBe('Relayed · not confirmed yet');
    expect(m('delivered').label).toBe('Delivered');
    expect(m('delivered', { proof: 'pki' }).label).toBe('Delivered · confirmed by their key');
    expect(m('delivered', { toNum: BROADCAST }).label).toBe('Delivered to the mesh');
    expect(m('mesh').label).toBe('Delivered to the mesh');
    expect(m('failed', { statusDetail: 'No route to that node.' })).toEqual({ label: 'Failed · No route to that node', tone: 'bad', retry: true });
    expect(m('queued')).toMatchObject({ label: 'Not sent · saved for later', retry: true });
    expect(m('unconfirmed').retry).toBe(true);
    expect(m('delivered').retry).toBe(false);
    for (const s of ['sending', 'relayed', 'delivered', 'mesh', 'failed', 'queued', 'unconfirmed'] as const) expect(m(s).label.toLowerCase()).not.toMatch(/read|seen|online/);
  });

  it('nodes are "heard", never "online"', () => {
    const now = 1_000_000_000_000;
    expect(heardText(null, now)).toBe('not heard yet');
    expect(heardText(now / 1000 - 20, now)).toBe('heard just now');
    expect(heardText(now / 1000 - 600, now)).toBe('heard 10 min ago');
    expect(heardText(now / 1000 - 3 * 3600, now)).toBe('heard 3 h ago');
    expect(heardText(now / 1000 - 2 * 86400, now)).toBe('heard 2 d ago');
  });

  it('avatars are stable and readable; limits count bytes, not characters', () => {
    expect(avatar('!000000a1', 'Ana (base camp)')).toEqual(avatar('!000000a1', 'Ana (base camp)'));
    expect(avatar('!000000a1', 'Ana (base camp)').initials).toBe('AB');
    expect(avatar('!x', 'Cleo').initials).toBe('CL');
    expect(utf8Bytes('héllo')).toBe(6);
    expect(utf8Bytes('📡')).toBe(4);
  });
});
