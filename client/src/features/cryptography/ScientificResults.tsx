import { useState } from 'react';
import { Bar, BarChart, ErrorBar, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Empty, Panel } from './components';
import type { MetricUnit, OperationResult, RepetitionAggregate } from './types';
import { bytes, caseLabel, duration, number } from './utils';

const labels: Record<string, string> = {
  latency: 'Wall latency', cpuTime: 'Process CPU time', throughput: 'Throughput',
  baselineRss: 'Baseline RSS', peakRss: 'Peak RSS', incrementalPeakRss: 'Incremental peak RSS',
  cpuCycles: 'CPU cycles', instructions: 'Retired instructions', ipc: 'Instructions per cycle (IPC)',
  cpi: 'Cycles per instruction (CPI)', cpuUtilization: 'Process CPU utilization',
  logicalCoreUtilization: 'Host logical-core utilization',
  batchThroughput: 'Batch throughput', userCpuTime: 'User CPU time', systemCpuTime: 'System CPU time',
  cpuFrequency: 'CPU frequency', perfContextSwitches: 'Monitored thread context switches', cpuMigrations: 'CPU migrations',
  threadsBefore: 'Threads before measurement', threadsAfter: 'Threads after measurement',
  l1DataRead: 'L1 data reads', l1DataReadMisses: 'L1 data read misses', llcRead: 'Last-level cache reads', llcReadMisses: 'Last-level cache read misses',
  pythonPeakLiveBytes: 'Peak Python allocation size', pythonLiveBytes: 'Live Python allocation size',
  pythonLiveBlocks: 'Live Python allocation blocks', pythonNetLiveBytes: 'Net change in Python allocation size',
};
export function metricLabel(metric: string) {
  if (Object.hasOwn(labels, metric)) return labels[metric];
  const name = metric.replace(/^artifact:/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const formatted = name.charAt(0).toUpperCase() + name.slice(1);
  return metric.startsWith('artifact:') ? `Artifact size · ${formatted}` : formatted;
}
const label = metricLabel;
const input = (size: number | null) => size === null ? 'N/A' : bytes(size);
export const formatMetric = (value: number | null | undefined, unit: MetricUnit) =>
  value == null ? 'Unavailable' : unit === 'ns' ? duration(value)
    : unit === 'bytes' ? bytes(value) : `${value !== 0 && Math.abs(value) < .001 ? value.toExponential(3) : number(value, 4)} ${unit}`;
const format = formatMetric;

function reason(value: string | undefined | null) {
  switch (value) {
    case 'correlated-operation-samples': return 'Within-process samples';
    case 'insufficient-repetitions': return 'Fewer than 10 fresh processes';
    case 'no-observed-variation': return 'No observed variation across processes';
    case 'missing-measurements': return 'Measurement missing in one or more repetitions';
    case 'incompatible-or-failed-repetitions': return 'Incompatible or failed repetitions';
    case 'failed-validation': return 'A correctness or security check failed';
    case 'incompatible-power-domain': return 'A matching powercap domain was not observed';
    case 'uncontrolled-counter-affinity': return 'Counter baselines require the same single logical CPU';
    case 'zero-baseline': return 'Zero baseline has no percentage or ratio';
    case 'lower-variation': return 'CV ≤ 10%';
    case 'higher-variation': return 'CV > 10%';
    default: return 'Unavailable';
  }
}

const chartColor = 'var(--crypto-series-1)';

const aggregateGroups = [
  { id: 'timing', title: 'Speed and timing', metrics: ['latency', 'throughput', 'batchThroughput', 'cpuTime', 'userCpuTime', 'systemCpuTime'] },
  { id: 'memory', title: 'Process memory', metrics: ['baselineRss', 'peakRss', 'incrementalPeakRss', 'virtualMemoryBefore', 'virtualMemoryAfter',
    'pythonPeakLiveBytes', 'pythonLiveBytes', 'pythonLiveBlocks', 'pythonNetLiveBytes',
    'nativeHeapAllocations', 'allocationCount', 'peakNativeHeap', 'freedNativeMemory', 'stackUsage'] },
  { id: 'artifacts', title: 'Artifact sizes', metrics: [] },
  { id: 'cpu', title: 'CPU activity', metrics: ['cpuUtilization', 'logicalCoreUtilization', 'cpuFrequency'] },
  { id: 'scheduling', title: 'Process scheduling', metrics: ['contextSwitches', 'perfContextSwitches', 'cpuMigrations', 'threadsBefore', 'threadsAfter'] },
  { id: 'faults', title: 'Page faults', metrics: ['minorPageFaults', 'majorPageFaults', 'pageFaults'] },
  { id: 'counters', title: 'Hardware counters', metrics: ['cpuCycles', 'referenceCycles', 'instructions', 'ipc', 'cpi', 'cyclesPerOperation', 'instructionsPerOperation',
    'cacheReferences', 'cacheMisses', 'cacheMissRate', 'l1DataRead', 'l1DataReadMisses', 'llcRead', 'llcReadMisses',
    'branchInstructions', 'branchMisses', 'branchMissRate'] },
  { id: 'energy', title: 'Energy and power', metrics: ['energy', 'energyPerOperation', 'averagePower', 'operationsPerJoule'] },
];

export function AggregateStatistics({ rows, historical }: { rows: RepetitionAggregate[]; historical: boolean }) {
  if (historical) return <Panel title="Between-process statistics"><Empty title="Unavailable for this historical run">This result predates independent case processes.</Empty></Panel>;
  const available = new Set(rows.flatMap(row => Object.keys(row.metrics)));
  const artifactMetrics = [...available].filter(metric => metric.startsWith('artifact:'));
  const groups = aggregateGroups.map(group => ({
    ...group, metrics: group.id === 'artifacts' ? artifactMetrics : group.metrics.filter(metric => available.has(metric)),
  })).filter(group => group.metrics.length);
  const classified = new Set(groups.flatMap(group => group.metrics));
  for (const metric of available) {
    if (!classified.has(metric)) groups.push({ id: `metric-${metric}`, title: label(metric), metrics: [metric] });
  }

  return <Panel title="Between-process statistics" subtitle="Each repeat contributes one value. The graphs show the average and a 95% confidence interval when available.">
    {groups.length ? <>
      <details className="crypto-data-table"><summary>Method and limitations</summary><p>Latency and CPU time contribute a per-process median. The confidence interval uses 5,000 resamples of these independent process-level estimates, with at least 10 repetitions and observed variation. Processes still share the host and thermal conditions.</p></details>
      <div className="crypto-grid-two crypto-aggregate-charts">
        {groups.map(({ id, title, metrics }) => <AggregateMetricChart key={id} title={title} metrics={metrics} rows={rows}/>)}
      </div>
    </> : <Empty title="No repeated measurements recorded"/>}
  </Panel>;
}

function AggregateMetricChart({ title, metrics, rows }: { title: string; metrics: string[]; rows: RepetitionAggregate[] }) {
  const [selection, setSelection] = useState('');
  const metric = metrics.includes(selection) ? selection
    : metrics.find(key => rows.some(row => !!row.metrics[key]?.statistics)) ?? metrics[0];
  const matched = rows.filter(row => row.metrics[metric]);
  const unit = matched[0]?.metrics[metric].unit ?? 'ns';
  const chart = matched.flatMap(row => {
    const stats = row.metrics[metric].statistics;
    if (!stats) return [];
    const [low, high] = stats.confidenceInterval95 ?? [stats.mean, stats.mean];
    return [{ label: `${row.implementationId} · ${row.operation} · ${input(row.messageBytes)}`,
      mean: stats.mean, interval: stats.confidenceInterval95 ? [stats.mean - low, high - stats.mean] : null, upper: Math.max(stats.mean, high) }];
  });
  const metricName = label(metric);
  return <section className="crypto-aggregate-chart" aria-label={title}>
    <h3>{title}</h3>
    {metrics.length > 1 ? <label className="crypto-field">Metric
      <span className="crypto-select-control">
        <select aria-label={`${title} metric`} value={metric} onChange={e => setSelection(e.target.value)}>
          {metrics.map(key => <option key={key} value={key}>{label(key)}</option>)}
        </select>
      </span>
    </label> : metricName !== title && <p className="crypto-muted">{metricName}</p>}
    {chart.length ? <div className="crypto-chart" role="img" aria-label={`Average ${metricName} with 95% confidence intervals where available`}>
      <ResponsiveContainer width="100%" height="100%"><BarChart data={chart.slice(0, 36)}>
        <XAxis dataKey="label" tick={false} height={12}/>
        <YAxis width={92} domain={[0, Math.max(...chart.map(row => row.upper)) * 1.05 || 1]} tickFormatter={v => format(v, unit)}/>
        <Tooltip formatter={v => format(Number(v), unit)}/>
        <Bar name="Mean" dataKey="mean" fill={chartColor} isAnimationActive={false}>
          <ErrorBar dataKey="interval" direction="y" stroke="var(--color-text)" width={6}/>
        </Bar>
      </BarChart></ResponsiveContainer>
    </div> : <Empty title="No measurements available">The data table shows how many repeats recorded this metric.</Empty>}
    <details className="crypto-data-table">
      <summary>View data table</summary>
      <div className="crypto-table-wrap crypto-measurement-table" role="region" aria-label={`${metricName} data table`} tabIndex={0}>
        <table>
          <caption className="sr-only">{metricName} across fresh case processes</caption>
          <thead><tr><th>Implementation / operation</th><th>Input</th><th>Repetitions</th><th>Mean</th><th>Median</th><th><abbr title="Bootstrap interval of the mean of process-level estimates">95% CI</abbr></th><th>Standard error</th><th><abbr title="Median absolute deviation">MAD</abbr></th><th><abbr title="Coefficient of variation. The 10% stability threshold is descriptive.">CV</abbr> / stability</th></tr></thead>
          <tbody>{matched.map(row => {
            const m = row.metrics[metric], s = m.statistics;
            return <tr key={JSON.stringify([row.implementationId, row.operation, row.messageBytes])}>
              <th scope="row">{row.implementationId}<small>{row.operation}</small></th><td>{input(row.messageBytes)}</td>
              <td>{m.availableRepetitions} / {row.repetitions}{row.failureCount > 0 && <small>{row.failureCount} failed operations</small>}</td>
              <td>{format(s?.mean, unit)}</td><td>{format(s?.median, unit)}</td><td>{s?.confidenceInterval95?.map(v => format(v, unit)).join(' – ') ?? reason(s?.inferenceStatus)}</td>
              <td>{format(s?.standardError, unit)}</td><td>{format(s?.medianAbsoluteDeviation, unit)}</td>
              <td>{s?.coefficientOfVariation == null ? 'Unavailable' : `${number(s.coefficientOfVariation * 100)}%`}<small>{reason(s?.stability)}</small></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </details>
  </section>;
}

export function LatencyBoxPlot({ rows }: { rows: OperationResult[] }) {
  const [selection, setSelection] = useState(0);
  const index = Math.min(selection, rows.length - 1);
  const row = rows[index];
  if (!row) return <Panel title="Latency box plot" className="crypto-latency-case-panel"><Empty title="No measured cases"/></Panel>;
  const { min, q1, median, q3, max } = row.statistics;
  const position = (v: number) => min === max ? 50 : 5 + 90 * (v - min) / (max - min);
  return <Panel title="Latency box plot" className="crypto-latency-case-panel" subtitle="Whiskers show the fastest and slowest times. The box covers the middle 50%.">
    <label className="crypto-field">Box plot case
      <span className="crypto-select-control">
        <select value={index} onChange={e => setSelection(Number(e.target.value))}>
          {rows.map((value, i) => <option key={i} value={i}>{caseLabel(value)}</option>)}
        </select>
      </span>
    </label>
    <div className="crypto-latency-summary">
      <div className="crypto-box-plot" role="img" aria-label="Five-number latency summary; exact values follow in the table">
        <span className="crypto-box-line" style={{ left: `${position(min)}%`, width: `${position(max) - position(min)}%` }}/>
        <span className="crypto-box-iqr" style={{ left: `${position(q1)}%`, width: `${position(q3) - position(q1)}%` }}/>
        {[min, median, max].map((value, i) => <span key={i} className="crypto-box-marker" style={{ left: `${position(value)}%` }}/>)}
      </div>
      <div className="crypto-table-wrap crypto-measurement-table" role="region" aria-label="Box plot data table" tabIndex={0}>
        <table>
          <caption className="sr-only">{caseLabel(row)}</caption>
          <thead><tr>{['Min', 'Q1', 'Median', 'Q3', 'Max'].map(label => <th scope="col" className="crypto-measurement-value" key={label}>{label}</th>)}</tr></thead>
          <tbody><tr>{[min, q1, median, q3, max].map((value, i) => <td className="crypto-measurement-value" key={i}>{duration(value)}</td>)}</tr></tbody>
        </table>
      </div>
    </div>
  </Panel>;
}
