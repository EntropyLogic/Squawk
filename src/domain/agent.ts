import type { AgentPlan, AgentStep, RadioProfile } from './types';
import { validateProfile } from './validation';
const randomId = () => `draft-${Math.random().toString(36).slice(2, 10)}`;
/** OFFLINE DEMO COMMAND PARSER. Not an LLM, not connected to radio hardware. */
export function makeDemoPlan(input: string, profile: RadioProfile): AgentPlan | null {
  const prompt = input.trim();
  if (!prompt) return null;
  const rename = prompt.match(/(?:rename (?:the )?profile|call (?:the )?profile)\s+(?:to\s+)?["']?([^"']+)["']?$/i);
  if (rename) return { id: randomId(), summary: `Rename profile to “${rename[1].trim()}”`, explanation: 'Changes local draft data only.', steps: [{ kind: 'rename-profile', name: rename[1].trim() }], requiresApproval: true, source: 'deterministic-demo' };
  const zone = prompt.match(/(?:create|make|add)\s+(?:a\s+)?zone(?:\s+called|\s+named)?\s+["']?([^"']+?)["']?\s*$/i);
  if (zone) return { id: randomId(), summary: `Create zone “${zone[1].trim()}”`, explanation: 'Adds a local zone using existing channels. No hardware write.', steps: [{ kind: 'create-zone', name: zone[1].trim(), channelIds: profile.channels.map(c => c.id) }], requiresApproval: true, source: 'deterministic-demo' };
  if (/add.*(?:receive|rx|listening).*channel/i.test(prompt)) {
    const frequency = prompt.match(/(\d{2,4}(?:\.\d{1,6})?)\s*(?:mhz)?/i);
    if (frequency) {
      const f = Number(frequency[1]);
      return { id: randomId(), summary: `Add receive-only channel at ${f.toFixed(4)} MHz`, explanation: 'Receive-only by design; never auto-generates a transmit frequency.', steps: [{ kind: 'add-channel', channel: { id: randomId(), name: `RX ${f.toFixed(3)}`, rxMHz: f, txMHz: null, mode: 'FM', source: 'agent-draft' } }], requiresApproval: true, source: 'deterministic-demo' };
    }
  }
  return null;
}
export function applyPlan(profile: RadioProfile, plan: AgentPlan): RadioProfile {
  let next = structuredClone(profile);
  for (const step of plan.steps) next = applyStep(next, step);
  const errors = validateProfile(next).filter(i => i.level === 'error');
  if (errors.length) throw new Error(`Draft rejected: ${errors.map(e => e.detail).join('; ')}`);
  return { ...next, revision: profile.revision + 1, updatedAt: new Date().toISOString() };
}
function applyStep(profile: RadioProfile, step: AgentStep): RadioProfile {
  switch (step.kind) {
    case 'rename-profile':
      if (!step.name || step.name.length > 70) throw new Error('Invalid profile name');
      return { ...profile, name: step.name };
    case 'create-zone':
      if (!step.name || step.name.length > 70) throw new Error('Invalid zone name');
      if (profile.zones.some(z => z.name.toLowerCase() === step.name.toLowerCase())) throw new Error('Zone already exists');
      return { ...profile, zones: [...profile.zones, { id: randomId(), name: step.name, channelIds: step.channelIds }] };
    case 'add-channel':
      return { ...profile, channels: [...profile.channels, step.channel] };
  }
}
