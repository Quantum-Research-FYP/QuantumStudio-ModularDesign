import { useState, type ReactNode } from 'react';
import { Empty, JsonView, Notice, Panel } from './components';
import type { Result } from './types';

export function ResultGroups({ targets, label = 'Implementation', children }: {
  targets: { id: string; name: string }[];
  label?: string;
  children: (id: string) => ReactNode;
}) {
  const [selection, setSelection] = useState('');
  const active = targets.some(target => target.id === selection) ? selection : '';
  return <div className="crypto-stack">
    {targets.length > 1 && <div className="crypto-toolbar"><label>{label}<select value={active} onChange={event => setSelection(event.target.value)}>
      <option value="">All {label.toLowerCase()}s</option>
      {targets.map(({ id, name }) => <option key={id} value={id}>{name === id ? name : `${name} · ${id}`}</option>)}
    </select></label></div>}
    {targets.filter(({ id }) => !active || id === active).map(({ id, name }) => (
      <section className="crypto-implementation-results" aria-label={`${name} results`} key={id}>
        <header><h3>{name}</h3>{name !== id && <p className="crypto-muted">{id}</p>}</header>
        {children(id)}
      </section>
    ))}
  </div>;
}

export function RawJson({ title, value }: { title: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  return <details className="crypto-data-table" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}</summary>{open && <JsonView value={value} label={title}/>}
  </details>;
}

export function ExecutionEnvironment({ result }: { result: Result }) {
  return <><Notice>Comparisons require matching hardware, runtime, implementation versions, operations, input sizes, and measurement scope. Environment metadata is engine-reported.</Notice>
    <Panel title="Execution environment"><dl className="crypto-metadata">{Object.entries(result.environment).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{typeof value === 'object' ? <JsonView value={value}/> : String(value ?? 'Not measured')}</dd></div>)}</dl>
      {!Object.keys(result.environment).length && <Empty title="No environment metadata provided"/>}</Panel></>;
}
