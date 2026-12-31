import { useState } from 'react';
import { MetricChart } from './charts';
import { Empty, JsonView, Notice, Panel } from './components';
import { AggregateStatistics, metricLabel, formatMetric } from './ScientificResults';
import type { Capabilities, CapabilityMetric, OperationResult, Profiling, Result } from './types';
import { caseLabel, duration, histogram } from './utils';

type Group = 'performance' | 'cpu-architecture' | 'memory' | 'energy';
const stateLabel = (value: string) => value.replaceAll('-', ' ');
export const profileOptionAvailable = (caps: Capabilities, group: Group) =>
  caps.metrics.some(metric => metric.group === group && metric.supported);
export const hasProfileRecords = (rows: OperationResult[], group: Group) => rows.some(row =>
  row.profiling?.collectors.some(report => report.metrics.some(metric => metric.group === group && metric.status !== 'not-selected')));

function CapabilityTable({ metrics }: { metrics: CapabilityMetric[] }) {
  return <div className="crypto-table-wrap"><table><caption>Worker capabilities</caption><thead><tr><th>Metric</th><th>State</th><th>Scope or limitation</th></tr></thead><tbody>{metrics.map(metric =>
    <tr key={metric.id}><th scope="row">{metricLabel(metric.id)}</th><td>{stateLabel(metric.status ?? (metric.supported ? 'available' : 'unavailable'))}</td><td>{metric.reason ?? metric.unit ?? 'See worker environment'}</td></tr>)}</tbody></table></div>;
}

export function MeasurementConfiguration({ capabilities, value, onChange }: { capabilities: Capabilities; value?: Profiling; onChange: (v: Profiling | undefined) => void }) {
  const current: Profiling = value ?? { mode: 'standard' };
  const mode = current.mode === 'hardware' ? current.hardwareTarget : current.mode;
  const options = [
    { id: 'standard', label: 'Standard performance', available: true },
    { id: 'counters', label: 'Hardware performance counters', available: profileOptionAvailable(capabilities, 'cpu-architecture') },
    { id: 'memory', label: 'Detailed Python memory profiling', available: profileOptionAvailable(capabilities, 'memory') },
    { id: 'energy', label: 'Hardware energy profiling', available: profileOptionAvailable(capabilities, 'energy') },
  ];
  return <section>
    <h3>Measurement mode</h3>
    <p className="crypto-muted">Select one profiling mode. Standard timing and intrusive measurements are recorded separately.</p>
    <div className="crypto-form-grid"><label className="crypto-field">Measurement mode<select value={mode} onChange={e => {
      const next = e.target.value;
      const cpu = current.cpu === undefined ? {} : { cpu: current.cpu };
      if (next === 'energy' || next === 'counters') onChange({ ...cpu, mode: 'hardware', hardwareTarget: next });
      else if (next === 'memory') onChange({ ...cpu, mode: 'memory' });
      else onChange(current.cpu === undefined ? undefined : { ...cpu, mode: 'standard' });
    }}>{options.map(option => <option value={option.id} key={option.id} disabled={!option.available}>{option.label}{!option.available ? ' — unavailable' : ''}</option>)}</select></label>
    <label className="crypto-field">CPU affinity<select value={current.cpu ?? ''} disabled={!capabilities.cpuAffinity?.length} onChange={e => {
      const { cpu: _cpu, ...withoutCpu } = current;
      onChange(e.target.value === '' ? withoutCpu : { ...withoutCpu, cpu: Number(e.target.value) });
    }}><option value="">Inherit worker affinity</option>{capabilities.cpuAffinity?.map(cpu => <option key={cpu} value={cpu}>Logical CPU {cpu}</option>)}</select></label></div>
    {mode === 'energy' && <Notice>Package energy includes other workloads. Increase iterations when the measured interval is under 50 ms.</Notice>}
    {mode === 'memory' && <Notice>Python tracing records Python-managed allocations. Native allocations and exact stack usage require dedicated instrumented builds.</Notice>}
    {!capabilities.cpuAffinity?.length && <p className="crypto-muted">CPU pinning is unavailable on this worker.</p>}
    <details className="crypto-data-table"><summary>Supported measurements</summary>
      <CapabilityTable metrics={capabilities.metrics}/>
    </details>
  </section>;
}

export function ProfileResults({ result, group, title }: { result: Result; group: Group; title: string }) {
  const [selected, setSelected] = useState(0);
  const [spreadMetric, setSpreadMetric] = useState('');
  const caps = result.profiling?.capabilities.filter(m => m.group === group) ?? [];
  const keys = new Set(result.operationResults.flatMap(row => row.profiling?.collectors.flatMap(report =>
    report.metrics.filter(metric => metric.group === group && metric.status !== 'not-selected').map(metric => metric.id)) ?? []));
  const rows = (result.aggregates ?? []).map(row => ({ ...row, metrics: Object.fromEntries(Object.entries(row.metrics).filter(([key]) => keys.has(key))) }));
  const caseRow = result.operationResults[Math.min(selected, result.operationResults.length - 1)];
  const reports = (caseRow?.profiling?.collectors ?? []).map(report => ({
    ...report, metrics: report.metrics.filter(metric => metric.group === group && metric.status !== 'not-selected'),
  })).filter(report => report.metrics.length);
  const measured = reports.flatMap(report => report.metrics.filter(m => m.value !== null));
  const spread = measured.find(metric => metric.id === spreadMetric) ?? measured[0];
  const observations = spread && caseRow ? result.operationResults.filter(row => row.implementationId === caseRow.implementationId
    && row.operation === caseRow.operation && row.messageBytes === caseRow.messageBytes).flatMap(row =>
    row.profiling?.collectors.flatMap(c => c.metrics.flatMap(m => m.id === spread.id && m.value !== null ? [m.value] : [])) ?? []) : [];
  return <>
    <Panel title={title} subtitle="Available readings show the worker’s measured scope and units. Unavailable readings include their reason.">
      {keys.size > 0 && caseRow && <label className="crypto-field">Profile case<select value={result.operationResults.indexOf(caseRow)} onChange={e => setSelected(Number(e.target.value))}>
        {result.operationResults.map((row, index) => <option key={index} value={index}>{caseLabel(row)}</option>)}</select></label>}
      {reports.length === 0 && <Empty title="No readings recorded for this case"/>}
      {reports.length > 0 && caseRow?.profiling && <p className="crypto-muted">{caseRow.profiling.mode} mode · batch {duration(caseRow.profiling.batchWallNs)} · timer control {duration(caseRow.profiling.timerControlNs)} · collector hooks {duration(Object.values(caseRow.profiling.overhead).reduce((a, b) => a + b, 0))}</p>}
      {reports.map(report => <details key={report.id} className="crypto-data-table" open><summary>{report.id} v{report.version}</summary><p>{report.scope}</p>
        <div className="crypto-table-wrap"><table><caption>Case readings</caption><thead><tr><th>Metric</th><th>Measured value</th><th>Status</th><th>Explanation</th></tr></thead>
          <tbody>{report.metrics.map(m => <tr key={m.id}><th scope="row">{metricLabel(m.id)}</th><td>{formatMetric(m.value, m.unit)}</td><td>{stateLabel(m.status)}</td><td>{m.reason}</td></tr>)}</tbody></table></div>
        {!!Object.keys(report.raw).length && <details><summary>Raw evidence and instrument metadata</summary><JsonView value={report.raw}/></details>}
      </details>)}
      {caps.some(m => !m.supported) && <details><summary>Unavailable worker capabilities</summary><CapabilityTable metrics={caps.filter(m => !m.supported)}/></details>}
    </Panel>
    {spread && observations.length > 1 && <details className="crypto-data-table"><summary>Distribution across matching repetitions</summary>
      <label className="crypto-field">Distribution metric<select value={spread.id} onChange={e => setSpreadMetric(e.target.value)}>{measured.map(m => <option key={m.id} value={m.id}>{metricLabel(m.id)}</option>)}</select></label>
      <MetricChart title={`${metricLabel(spread.id)} distribution`} subtitle={`${observations.length} fresh-process readings for the selected implementation, operation and input. Interpret small-sample distributions cautiously.`} unit="count" fields={['count']}
        rows={histogram(observations).map(bin => ({ label: `${formatMetric(bin.lower, spread.unit)} – ${formatMetric(bin.upper, spread.unit)}`, count: bin.count }))}/>
    </details>}
    {rows.some(row => Object.values(row.metrics).some(m => m.statistics)) && <AggregateStatistics rows={rows} historical={false}/>}
  </>;
}
