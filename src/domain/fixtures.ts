import type { RadioProfile } from './types';

export const DEMO_PROFILE: RadioProfile = {
  schemaVersion: 3,
  id: 'demo-home', name: 'Starter radio profile', revision: 1,
  targetRadioModel: 'DEMO DEVICE — NO HARDWARE',
  channels: [
    { id: 'ch1', name: 'National Call (RX)', rxMHz: 146.520, txMHz: null, mode: 'FM', source: 'manual' },
    { id: 'ch2', name: 'UHF Calling (RX)', rxMHz: 446.000, txMHz: null, mode: 'FM', source: 'manual' },
    { id: 'ch3', name: 'Weather RX', rxMHz: 162.550, txMHz: null, mode: 'NFM', source: 'manual' },
    { id: 'ch4', name: 'DMR Example (RX)', rxMHz: 441.000, txMHz: null, mode: 'DMR', colorCode: 1, timeSlot: 1, contactId: 'ct1', source: 'manual' },
  ],
  contacts: [{ id: 'ct1', name: 'Example Talkgroup', dmrId: 9, kind: 'group' }],
  zones: [{ id: 'z1', name: 'Local listening', channelIds: ['ch1', 'ch2', 'ch3'] }],
  radioIds: [],
  groupLists: [],
  updatedAt: '2026-11-19T00:00:00.000Z',
};
