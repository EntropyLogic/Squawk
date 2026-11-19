/** Clear integration states prevent users confusing planned capabilities with working hardware. */
export const INTEGRATIONS = [
  { id: 'chirp', name: 'CHIRP', purpose: 'Analog driver worker', state: 'not-connected', phase: 'Phase 1' },
  { id: 'qdmr', name: 'QDMR / dmrconf', purpose: 'DMR codeplug worker', state: 'not-connected', phase: 'Phase 2' },
  { id: 'ollama', name: 'Ollama', purpose: 'Local AI tool-planning agent', state: 'not-connected', phase: 'Phase 3' },
  { id: 'sdrpp', name: 'SDR++ / SoapySDR', purpose: 'Spectrum receiver integration', state: 'not-connected', phase: 'Phase 4' },
] as const;
