import { useId, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Play } from 'lucide-react';
import { Empty, Notice, Panel, StatusBadge } from './components';
import { quantumClass } from './quantumClass';
import type { Implementation } from './types';
import { categories } from './utils';

export interface LabTarget {
  id: string;
  name: string;
  detail?: string;
  provider: string;
  version?: string;
  available: boolean;
  unavailableReason?: string;
}

export function revealInvalidSetting(event: FormEvent<HTMLFormElement>) {
  if (event.target instanceof HTMLElement) {
    const details = event.target.closest('details');
    if (details) details.open = true;
  }
}

export function implementationTarget(item: Implementation): LabTarget {
  return {
    id: item.id, name: item.name,
    detail: [categories.find(category => category.id === item.category)?.label,
      quantumClass(item) ?? 'Unclassified', item.managed ? 'Private' : ''].filter(Boolean).join(' · '),
    provider: item.library, version: item.manifest?.version ?? item.libraryVersion,
    available: item.available, unavailableReason: item.unavailableReason,
  };
}

export function LabTargetTable({ targets, selected, onChange, emptyTitle, emptyText }: {
  targets: LabTarget[]; selected?: string; onChange: (id: string) => void;
  emptyTitle: string; emptyText?: string;
}) {
  const group = useId();
  if (!targets.length) return <Empty title={emptyTitle}>{emptyText}</Empty>;
  return <div className="crypto-table-wrap crypto-registry-table crypto-benchmark-table">
    <table aria-label="Experiment targets" role="table">
      <thead role="rowgroup"><tr role="row">
        <th scope="col" role="columnheader">Target</th>
        <th scope="col" role="columnheader">Provider</th>
        <th scope="col" role="columnheader">Availability</th>
      </tr></thead>
      <tbody role="rowgroup">{targets.map(item => {
        const checked = selected === item.id;
        return <tr key={item.id} role="row" className={checked ? 'is-selected' : undefined}>
          <th scope="row" role="rowheader">
            <label className="crypto-benchmark-target">
              <input type="radio" name={group} value={item.id} checked={checked} disabled={!item.available}
                onChange={() => onChange(item.id)}/>
              <span><strong>{item.name}</strong>{item.detail && <small>{item.detail}</small>}</span>
            </label>
          </th>
          <td role="cell"><span className="crypto-registry-cell-label" aria-hidden="true">Provider</span>
            {item.provider}{item.version && <small>{item.version}</small>}
          </td>
          <td role="cell"><span className="crypto-registry-cell-label" aria-hidden="true">Availability</span>
            <StatusBadge value={item.available ? 'available' : 'unavailable'}/>
            {!item.available && item.unavailableReason && <small>{item.unavailableReason}</small>}
          </td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export function LabRunReview({ title, metrics, targets, name, suggestedName, onName, busy, savedHref,
  disabled, error, runLabel, hint, children }: {
  title: string; metrics: { label: string; value: string | number }[]; targets: { id: string; name: string }[];
  name: string; suggestedName: string; onName: (name: string) => void; busy: boolean; savedHref?: string;
  disabled: boolean; error: string; runLabel: string; hint?: string; children?: ReactNode;
}) {
  return <aside className="crypto-benchmark-review" aria-label={title}>
    <Panel title={title}>
      <dl className="crypto-benchmark-counts">{metrics.map(({ label, value }) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}</dl>
      {targets.length > 0 && <ul className="crypto-benchmark-targets" aria-label="Selected targets">
        {targets.map(target => <li key={target.id}>{target.name}</li>)}
      </ul>}
      {children}
      <label className="crypto-field">Experiment name <small>Optional</small>
        <input maxLength={200} disabled={busy || !!savedHref} value={name} placeholder={suggestedName}
          onChange={event => onName(event.target.value)}/>
      </label>
      {error && <Notice error>{error}</Notice>}
      {savedHref && <Notice>Experiment saved. <Link to={savedHref}>Open saved experiment</Link></Notice>}
      <button type="submit" className="crypto-button crypto-primary crypto-benchmark-run" disabled={disabled || busy}>
        <Play size={15} aria-hidden="true"/>{busy ? 'Starting…' : savedHref ? 'Retry starting experiment' : runLabel}
      </button>
      {hint && <p className="crypto-muted crypto-benchmark-hint">{hint}</p>}
    </Panel>
  </aside>;
}
