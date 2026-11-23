/**
 * Radio model picker: a field that opens a searchable model dialog (keyboard: type, ↑/↓,
 * Enter). An HTML datalist element shows no suggestions in the macOS app's WebKit view, which
 * once made every model look missing; see tests/model-picker.test.ts.
 */
import { useMemo, useState } from 'react';
import { ChevronsUpDown } from 'lucide-react';
import type { ModelInfo } from '../services/radio';
import { PickerDialog } from '../ui/kit';

export const modelName = (m: ModelInfo) => `${m.vendor} ${m.model}${m.variant ? ` (${m.variant})` : ''}`;
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Every word must match vendor, model, variant or id; "uv5r" also matches "UV-5R". */
export function filterModels(models: ModelInfo[], query: string): ModelInfo[] {
  const words = query.toLowerCase().split(/[\s_]+/).filter(Boolean);
  if (words.length === 0) return models;
  return models.filter(m => {
    const text = `${m.vendor} ${m.model} ${m.variant} ${m.id}`.toLowerCase().replace(/_/g, ' ');
    const flat = squash(text);
    return words.every(w => text.includes(w) || flat.includes(squash(w)));
  });
}

export function ModelPicker({ id, models, value, onChange, label, example }: { id: string; models: ModelInfo[]; value: string; onChange: (v: string) => void; label: string; example: string }) {
  const [open, setOpen] = useState(false);
  const selected = models.find(m => m.id === value);
  const options = useMemo(() => models.map(m => ({ id: m.id, label: m.variant ? `${m.model} (${m.variant})` : m.model, group: m.vendor, meta: m.cloneMode ? undefined : 'live' })), [models]);
  return <div className="field">
    <label className="field-label" htmlFor={id}>{label}</label>
    <button id={id} type="button" className="combo-trigger" disabled={models.length === 0} onClick={() => setOpen(true)} aria-haspopup="dialog">
      {selected ? <span>{modelName(selected)}</span> : <span className="placeholder">{models.length === 0 ? 'Loading the model list…' : `Choose a model, e.g. ${example}`}</span>}
      <ChevronsUpDown size={14} />
    </button>
    {open && <PickerDialog title={label} options={options} value={value} onPick={onChange} onClose={() => setOpen(false)} placeholder={`Search ${models.length} models, e.g. ${example}`} />}
  </div>;
}
