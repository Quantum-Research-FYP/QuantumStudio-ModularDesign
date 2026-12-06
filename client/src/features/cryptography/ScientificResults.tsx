import { useState } from 'react';
import { Bar, BarChart, ErrorBar, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Empty, Panel } from './components';
import type { BaselineComparison, MetricUnit, OperationResult, RepetitionAggregate, Result } from './types';
import { bytes, caseLabel, duration, number } from './utils';

const labels: Record<string, string> = {
  latency: 'Wall latency', cpuTime: 'Process CPU time', throughput: 'Throughput',
  baselineRss: 'Baseline RSS', peakRss: 'Peak RSS', incrementalPeakRss: 'Incremental peak RSS',
  cpuCycles: 'CPU cycles', instructions: 'Retired instructions', ipc: 'Instructions per cycle (IPC)',
  cpi: 'Cycles per instruction (CPI)', cpuUtilization: 'Process CPU utilization',
  logicalCoreUtilization: 'Host logical-core utilization',
};
export const metricLabel = (metric: string) => labels[metric] ?? metric.replace('artifact:', 'Artifact size · ').replace(/([a-z])([A-Z])/g, '$1 $2');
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

export function AggregateStatistics({ rows, historical }: { rows: RepetitionAggregate[]; historical: boolean }) {
  const [selection, setSelection] = useState('latency');
  if (historical) return <Panel title="Between-process statistics"><Empty title="Unavailable for this historical run">This result predates independent case processes.</Empty></Panel>;
  const metrics = [...new Set(rows.flatMap(row => Object.keys(row.metrics)))];
  const metric = metrics.includes(selection) ? selection : metrics[0];
  const matched = rows.filter(row => row.metrics[metric]);
  const unit = matched[0]?.metrics[metric].unit ?? 'ns';
  const chart = matched.flatMap(row => {
    const stats = row.metrics[metric].statistics;
    if (!stats) return [];
    const [low, high] = stats.confidenceInterval95 ?? [stats.mean, stats.mean];
    return [{ label: `${row.implementationId} · ${row.operation} · ${input(row.messageBytes)}`,
      mean: stats.mean, interval: stats.confidenceInterval95 ? [stats.mean - low, high - stats.mean] : null, upper: Math.max(stats.mean, high) }];
  });
  return <Panel title="Between-process statistics" subtitle="Equal-weight repetition estimates. Intervals use a 95% percentile bootstrap of their mean.">
    <details className="crypto-data-table"><summary>Method and limitations</summary><p>Latency and CPU time contribute a per-process median. The confidence interval uses 5,000 resamples of these independent process-level estimates, with at least 10 repetitions and observed variation. Processes still share the host and thermal conditions.</p></details>
    <label>Aggregate metric<select value={metric ?? ''} onChange={e => setSelection(e.target.value)}>{metrics.map(key => <option key={key} value={key}>{label(key)}</option>)}</select></label>
    {chart.length ? <div className="crypto-chart" role="img" aria-label="Means with 95% confidence intervals where available; exact values follow in the table">
      <ResponsiveContainer width="100%" height="100%"><BarChart data={chart.slice(0, 36)}><XAxis dataKey="label" tick={false}/><YAxis domain={[0, Math.max(...chart.map(row => row.upper)) * 1.05]} tickFormatter={v => format(v, unit)}/><Tooltip formatter={v => format(Number(v), unit)}/><Bar name="Mean" dataKey="mean" fill={chartColor} isAnimationActive={false}><ErrorBar dataKey="interval" direction="y" stroke="var(--color-text)" width={6}/></Bar></BarChart></ResponsiveContainer>
    </div> : <p className="crypto-muted">No confidence interval is available for this metric. See the reason for each case below.</p>}
    <div className="crypto-table-wrap"><table><caption>{label(metric ?? '')} across fresh case processes</caption>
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
    </table></div>
  </Panel>;
}

export function BaselineResults({ result, title = 'Implementation baseline', operation = 'all', size = 'all' }: {
  result: Result; title?: string; operation?: string; size?: string;
}) {
  const [selection, setSelection] = useState('latency');
  const comparisons = (result.baselineComparisons ?? []).filter(row => (operation === 'all' || row.operation === operation)
    && (size === 'all' || String(row.messageBytes) === size));
  const metrics = [...new Set(comparisons.map(row => row.metric))];
  const metric = metrics.includes(selection) ? selection : metrics[0];
  const rows = comparisons.filter(row => row.metric === metric);
  const chart = rows.filter(row => row.ratio !== null).map(row => ({
    label: `${row.implementationId} · ${row.operation} · ${input(row.messageBytes)}`, ratio: row.ratio,
  }));
  return <Panel title={title} subtitle="Each ratio divides the candidate estimate by the matched baseline estimate in the same experiment. Parameter sets can have different security targets.">
    {!comparisons.length ? <Empty title="No comparable baseline data">{result.schemaVersion === 1 ? 'Historical results do not contain baseline measurements.' : result.configuration.baselineImplementationId ? 'No matched candidate measurements for this selection.' : 'Select a baseline and another implementation when configuring a run.'}</Empty> : <>
      <label>Baseline metric<select value={metric} onChange={e => setSelection(e.target.value)}>{metrics.map(key => <option key={key} value={key}>{label(key)}</option>)}</select></label>
      {chart.length > 0 && <div className="crypto-chart" role="img" aria-label={`${label(metric)} ratio to baseline; exact values follow in the table`}><ResponsiveContainer width="100%" height="100%"><BarChart data={chart.slice(0, 36)}><XAxis dataKey="label" tick={false}/><YAxis domain={[0, 'auto']}/><Tooltip formatter={v => `${number(Number(v), 3)}×`}/><ReferenceLine y={1} stroke="var(--crypto-muted)" strokeDasharray="4 4"/><Bar name="Candidate / baseline" dataKey="ratio" fill={chartColor} isAnimationActive={false}/></BarChart></ResponsiveContainer></div>}
      <div className="crypto-table-wrap"><table><caption>{label(metric)} ({rows[0].unit}), {rows[0].direction} is better</caption>
        <thead><tr><th>Candidate / baseline</th><th>Operation</th><th>Input</th><th>Candidate</th><th>Baseline</th><th>Difference ({rows[0].unit})</th><th>Difference (%)</th><th>Ratio</th><th>Availability</th></tr></thead>
        <tbody>{rows.map(row => <BaselineRow key={JSON.stringify([row.implementationId, row.operation, row.messageBytes])} row={row}/>)}</tbody>
      </table></div>
    </>}
  </Panel>;
}

function BaselineRow({ row }: { row: BaselineComparison }) {
  return <tr><th scope="row">{row.implementationId}<small>vs {row.baselineImplementationId}</small></th><td>{row.operation}</td><td>{input(row.messageBytes)}</td>
    <td>{format(row.value, row.unit)}</td><td>{format(row.baseline, row.unit)}</td>
    <td>{row.absoluteDifference === null ? 'Unavailable' : number(row.absoluteDifference, 3)}</td>
    <td>{row.percentDifference === null ? 'Unavailable' : `${number(row.percentDifference, 2)}%`}</td>
    <td>{row.ratio === null ? 'Unavailable' : `${number(row.ratio, 3)}×`}</td><td>{row.reason ? reason(row.reason) : 'Matched'}</td></tr>;
}

export function LatencyBoxPlot({ rows }: { rows: OperationResult[] }) {
  const [selection, setSelection] = useState(0);
  const row = rows[Math.min(selection, rows.length - 1)];
  if (!row) return <Panel title="Latency box plot"><Empty title="No measured cases"/></Panel>;
  const { min, q1, median, q3, max } = row.statistics;
  const position = (v: number) => min === max ? 50 : 5 + 90 * (v - min) / (max - min);
  return <Panel title="Latency box plot" subtitle="Whiskers show the measured minimum and maximum. The box spans Q1–Q3.">
    <label>Box plot case<select value={rows.indexOf(row)} onChange={e => setSelection(Number(e.target.value))}>{rows.map((value, index) => <option key={index} value={index}>{caseLabel(value)}</option>)}</select></label>
    <div className="crypto-box-plot" role="img" aria-label="Five-number latency summary; exact values follow in the table">
      <span className="crypto-box-line" style={{ left: `${position(min)}%`, width: `${position(max) - position(min)}%` }}/>
      <span className="crypto-box-iqr" style={{ left: `${position(q1)}%`, width: `${position(q3) - position(q1)}%` }}/>
      {[min, median, max].map((value, i) => <span key={i} className="crypto-box-marker" style={{ left: `${position(value)}%` }}/>)}
    </div>
    <table><caption>{caseLabel(row)}</caption><thead><tr><th>Min</th><th>Q1</th><th>Median</th><th>Q3</th><th>Max</th></tr></thead><tbody><tr>{[min, q1, median, q3, max].map((value, i) => <td key={i}>{duration(value)}</td>)}</tr></tbody></table>
  </Panel>;
}
