/**
 * Share a channel list with a team: a printable channel card, and a CHIRP import file for each
 * radio model on the team (fitted to that model: channel N in memory N, names shortened to what
 * it shows, channels it can't hold left out with the reason). Files are saved on this computer;
 * nothing is written to a radio here.
 */
import { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, Printer } from 'lucide-react';
import type { Channel } from '../domain/types';
import { adaptForModel, chirpCsv, purposeOf, teamCardHtml } from '../domain/radioTeam';
import type { ModelInfo, RadioClient } from '../services/radio';
import { ModelPicker, modelName } from '../radio/ModelPicker';
import { useModelFeatures } from './NewListDialog';
import { Button, Callout, Dialog, Progress } from '../ui/kit';

const slug = (s: string) => s.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'channels';

function save(fileName: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a'); a.href = url; a.download = fileName; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function TeamShareDialog({ name, channels, radio, models, onClose, notify }: {
  name: string; channels: Channel[]; radio: RadioClient | null; models: ModelInfo[] | null; onClose: () => void; notify: (m: string) => void;
}) {
  const [model, setModel] = useState('');
  const { features, loading } = useModelFeatures(radio, model);
  const fitted = useMemo(() => model && !loading ? adaptForModel(channels, features) : null, [model, loading, channels, features]);
  const chosen = models?.find(m => m.id === model);
  const label = chosen ? modelName(chosen) : model;

  return <Dialog width={640} title={`Share “${name}” with your team`} onClose={onClose} footer={<Button onClick={onClose}>Done</Button>}>
    <div className="stack">
      <section className="share-block">
        <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
          <Printer size={18} aria-hidden="true" />
          <div className="grow stack" style={{ gap: 4 }}>
            <strong>Channel card</strong>
            <span className="small muted">Every channel by number, with its frequency, transmit offset, tone and use. Two copies per page, to print and keep with each radio.</span>
          </div>
          <Button icon={<Download size={14} />} onClick={() => { save(`${slug(name)}-channel-card.html`, teamCardHtml(name, channels), 'text/html'); notify('Saved the channel card. Open it in a browser to print it.'); }}>Save card</Button>
        </div>
      </section>

      <section className="share-block stack" style={{ gap: 8 }}>
        <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
          <FileSpreadsheet size={18} aria-hidden="true" />
          <div className="grow stack" style={{ gap: 4 }}>
            <strong>CHIRP file for a radio model</strong>
            <span className="small muted">For radios programmed with CHIRP. Choose a model the team uses; the file fits it: channel N goes into memory N, names are shortened to what it shows, and channels it can't hold are left out.</span>
          </div>
        </div>
        {models && models.length > 0
          ? <ModelPicker id="share-model" models={models} value={model} onChange={setModel} label="Radio model" example="Baofeng UV-5R" />
          : <p className="small muted">{models === null ? 'Loading radio models…' : 'Radio models need the CHIRP driver (Settings › Integrations).'}</p>}
        {model && loading && <Progress label="Checking the radio's limits" indeterminate />}
        {fitted && <>
          <p className="small">{features
            ? <>{label}: <strong>{fitted.rows.length} of {channels.length}</strong> channels go into memories {fitted.rows.length ? `${fitted.rows[0].location}–${fitted.rows[fitted.rows.length - 1].location}` : '–'}{fitted.shortened ? `; ${fitted.shortened} name${fitted.shortened === 1 ? ' is' : 's are'} shortened to ${features.validNameLength} characters` : ''}.</>
            : <>This model's driver doesn't report its limits, so the file isn't checked against it. Channel N still goes into memory N.</>}</p>
          {fitted.leftOut.length > 0 && <Callout tone="amber">Left out: {fitted.leftOut.map(l => `${l.channel.name} (${l.reason})`).join('; ')}. Those channel numbers stay empty on this model, so the others keep their numbers.</Callout>}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="primary" icon={<Download size={14} />} disabled={!fitted.rows.length}
              onClick={() => { save(`${slug(name)}-${slug(label)}.csv`, chirpCsv(fitted.rows, purposeOf), 'text/csv'); notify(`Saved the CHIRP file for the ${label}.`); }}>Save CHIRP file</Button>
          </div>
          <details className="details-advanced">
            <summary>How to load it with CHIRP</summary>
            <ol className="small">
              <li>Connect the radio and choose <strong>Radio › Download from radio</strong>. Save that image: it's your backup.</li>
              <li>Choose <strong>File › Import</strong> and pick this file. Keep the memory numbers it shows.</li>
              <li>Check the channels, then choose <strong>Radio › Upload to radio</strong>.</li>
            </ol>
          </details>
        </>}
      </section>
      <p className="faint small">Transmit only within your licence privileges. Repeater details come from your lists and can be out of date.</p>
    </div>
  </Dialog>;
}
