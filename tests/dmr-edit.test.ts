import { describe, expect, it } from 'vitest';
import type { RadioProfile } from '../src/domain/types';
import { validateProfile } from '../src/domain/validation';
import { parseProfile } from '../src/domain/profileCodec';
import {
  DmrEditError, addContact, addGroupList, addRadioId, addZone, addZoneMember, makeReceiveOnly, matches, referencesTo,
  removeContact, removeGroupList, removeRadioId, removeZoneMember, setDefaultRadioId, toggleGroupMember, updateContact, updateDmrChannel,
} from '../src/domain/dmrEdit';

const base = (): RadioProfile => ({
  schemaVersion: 3, id: 'radio-x', name: 'GD-77 import', revision: 1, targetRadioModel: 'qdmr:gd77',
  channels: [
    { id: 'ch1', name: 'DMR', rxMHz: 439.5625, txMHz: 431.9625, mode: 'DMR', colorCode: 1, timeSlot: 1, contactId: 'cont1', groupListId: 'grp1', admit: 'color-code', source: 'import', slot: 0 },
    { id: 'ch2', name: 'FM', rxMHz: 145.6, txMHz: 145.0, mode: 'NFM', source: 'import', slot: 1 },
  ],
  contacts: [{ id: 'cont1', name: 'TG 9', dmrId: 9, kind: 'group' }, { id: 'cont2', name: 'Buddy', dmrId: 1234569, kind: 'private' }],
  zones: [{ id: 'zone1', name: 'Zone', channelIds: ['ch1'] }],
  radioIds: [{ id: 'id1', name: 'ME', dmrId: 1234567 }], defaultRadioId: 'id1',
  groupLists: [{ id: 'grp1', name: 'Local', contactIds: ['cont1'] }],
  updatedAt: '2026-11-20T00:00:00.000Z',
});

/** Every result must still be a valid, strictly parseable v3 profile. */
function valid(p: RadioProfile) {
  expect(validateProfile(p).filter(i => i.level === 'error')).toEqual([]);
  expect(parseProfile(JSON.parse(JSON.stringify(p))).ok).toBe(true);
  return p;
}

describe('DMR editing', () => {
  it('adds entities with schema-valid ids and bumps the revision', () => {
    let p = valid(addRadioId(base(), 'SECOND', 1234568));
    expect(p.revision).toBe(2);
    p = valid(addContact(p, 'TG 3100', 3100, 'group'));
    p = valid(addGroupList(p, 'Wide'));
    const gl = p.groupLists[1].id;
    p = valid(toggleGroupMember(p, gl, p.contacts[2].id));
    expect(p.groupLists[1].contactIds).toEqual([p.contacts[2].id]);
    p = valid(toggleGroupMember(p, gl, p.contacts[2].id));
    expect(p.groupLists[1].contactIds).toEqual([]);
    p = valid(addZone(p, 'Second'));
    expect(p.revision).toBe(7);
  });

  it('all-call contacts always use the reserved ID', () => {
    let p = valid(addContact(base(), 'All', 5, 'all-call'));
    expect(p.contacts[2].dmrId).toBe(16_777_215);
    p = valid(updateContact(p, 'cont2', { kind: 'all-call' }));
    expect(p.contacts[1].dmrId).toBe(16_777_215);
    p = valid(updateContact(p, 'cont2', { dmrId: 99 }));
    expect(p.contacts[1].dmrId).toBe(16_777_215);
  });

  it('refuses removals that would leave dangling references, and names the users', () => {
    expect(() => removeContact(base(), 'cont1')).toThrow(/channel DMR, group list Local/);
    expect(() => removeGroupList(base(), 'grp1')).toThrow(DmrEditError);
    expect(() => removeRadioId(base(), 'id1')).toThrow(/default radio ID/);
    expect(referencesTo(base(), 'channel', 'ch1')).toEqual(['zone Zone']);
    expect(valid(removeContact(base(), 'cont2')).contacts.map(c => c.id)).toEqual(['cont1']);
  });

  it('edits DMR channel settings within range and never touches TX frequencies', () => {
    let p = valid(updateDmrChannel(base(), 'ch1', { colorCode: 15, timeSlot: 2, contactId: 'cont2', groupListId: null, radioId: 'id1', admit: 'channel-free' }));
    const c = p.channels[0];
    expect(c).toMatchObject({ colorCode: 15, timeSlot: 2, contactId: 'cont2', radioId: 'id1', admit: 'channel-free', txMHz: 431.9625 });
    expect('groupListId' in c).toBe(false);
    expect(() => updateDmrChannel(base(), 'ch1', { colorCode: 16 })).toThrow(/0 to 15/);
    expect(() => updateDmrChannel(base(), 'ch1', { contactId: 'nope' })).toThrow(DmrEditError);
    expect(() => updateDmrChannel(base(), 'ch2', { colorCode: 1 })).toThrow(/not a DMR channel/);
    p = valid(makeReceiveOnly(p, 'ch1'));
    expect(p.channels[0].txMHz).toBeNull();
  });

  it('zone B lists appear with their first member and disappear with their last', () => {
    let p = valid(addZoneMember(base(), 'zone1', 'B', 'ch2'));
    expect(p.zones[0].channelIdsB).toEqual(['ch2']);
    expect(() => addZoneMember(p, 'zone1', 'B', 'ch2')).toThrow(/already/);
    p = valid(removeZoneMember(p, 'zone1', 'B', 'ch2'));
    expect('channelIdsB' in p.zones[0]).toBe(false);
  });

  it('default radio ID must exist; search matches names and IDs', () => {
    expect(() => setDefaultRadioId(base(), 'id9')).toThrow(DmrEditError);
    expect(matches('123', 'ME', 1234567)).toBe(true);
    expect(matches('tg', 'TG 9', 9)).toBe(true);
    expect(matches('zzz', 'TG 9', 9)).toBe(false);
    expect(matches('  ', 'anything')).toBe(true);
  });
});

describe('entity diff summary', () => {
  it('lists only the leaves that change', async () => {
    const { leafDiff } = await import('../src/dmr/DigitalPage');
    expect(leafDiff({ dmr: { name: 'A', power: 'High', extended: { sms: true } } }, { dmr: { name: 'B', power: 'High', extended: { sms: true }, rxOnly: true } }))
      .toEqual(['dmr.name: "A" → "B"', 'dmr.rxOnly: (absent) → true']);
  });
});
