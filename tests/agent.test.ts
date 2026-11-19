import { describe, expect, it } from 'vitest';
import { DEMO_PROFILE } from '../src/domain/fixtures';
import { applyPlan, makeDemoPlan } from '../src/domain/agent';

describe('offline demo assistant restrictions', () => {
  it('proposes zone creation but changes nothing without approval', () => {
    const p = structuredClone(DEMO_PROFILE);
    const plan = makeDemoPlan('create zone Weekend', p)!;
    expect(plan.steps[0].kind).toBe('create-zone');
    expect(p.zones).toHaveLength(1);
    expect(applyPlan(p, plan).zones).toHaveLength(2);
  });
  it('cannot generate write, TX or firmware actions', () => {
    for (const command of ['flash the firmware', 'upload to radio', 'transmit on 146.520', 'sudo rm -rf /']) {
      expect(makeDemoPlan(command, DEMO_PROFILE)).toBeNull();
    }
  });
  it('only proposes receive-only channels', () => {
    const plan = makeDemoPlan('add receive channel 145.500', DEMO_PROFILE)!;
    expect(plan.steps[0].kind).toBe('add-channel');
    if (plan.steps[0].kind === 'add-channel') expect(plan.steps[0].channel.txMHz).toBeNull();
  });
  it('refuses duplicate zones during apply', () => {
    const plan = makeDemoPlan('create zone Local listening', DEMO_PROFILE)!;
    expect(() => applyPlan(DEMO_PROFILE, plan)).toThrow(/already exists/i);
  });
});
