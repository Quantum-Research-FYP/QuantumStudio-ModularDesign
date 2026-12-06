import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { OperationResult, Result } from './types';
import { bytes, caseLabel, duration, finite, histogram, number } from './utils';
import { Empty, Notice, Panel } from './components';
import { AggregateStatistics, BaselineResults, LatencyBoxPlot } from './ScientificResults';

const colors = ['var(--crypto-series-1)', 'var(--crypto-series-2)', 'var(--crypto-series-3)', 'var(--crypto-series-4)'];
const chartStyle = { background: 'var(--color-surface)', color: 'var(--color-text)', border: '1px solid var(--color-border-strong)', borderRadius: 4 };
const axes = { fill: 'var(--crypto-muted)', fontSize: 11 };
export function MetricChart({ title, subtitle, rows, unit = 'ns', fields = ['median', 'p95', 'p99'] }: {
  title: string; subtitle?: string; rows: { label: string; [key: string]: string | number | null }[];
  unit?: 'ns' | 'bytes' | 'ops/s' | 'count'; fields?: string[];
}) {
  const format = (value: number) => unit === 'ns' ? duration(value) : unit === 'bytes' ? bytes(value) : number(value);
  const plotted = rows.slice(0, 36);
  return <Panel title={title} subtitle={subtitle}>
    {!rows.some(row => fields.some(field => finite(row[field]))) ? <Empty title="Not measured">No supported numeric measurements are available.</Empty> : <>
      {rows.length > 36 && <p className="crypto-muted">Showing the first 36 cases. The table below includes all {rows.length} cases.</p>}
      <div className="crypto-chart" role="img" aria-label={`${title}; values also available in the data table below`}>
        <ResponsiveContainer width="100%" height="100%"><BarChart data={plotted} margin={{ top: 12, right: 16, bottom: 14, left: 12 }}>
          <CartesianGrid stroke="var(--color-border-strong)" vertical={false}/><XAxis dataKey="label" tick={false} label={{ value: 'Measured cases · details in table', position: 'insideBottom', fill: 'var(--crypto-muted)', fontSize: 11 }}/><YAxis tick={axes} width={86} tickFormatter={format}/>
          <Tooltip contentStyle={chartStyle} formatter={value => finite(value) ? format(value) : 'Not measured'}/><Legend wrapperStyle={{ fontSize: 12 }}/>
          {fields.map((field, i) => <Bar key={field} name={field} dataKey={field} fill={colors[i % colors.length]} maxBarSize={28} isAnimationActive={false}/>)}
        </BarChart></ResponsiveContainer>
      </div><details className="crypto-data-table"><summary>Accessible data table · {unit}</summary><div className="crypto-table-wrap"><table><caption>{title}</caption><thead><tr><th>Case</th>{fields.map(field => <th key={field}>{field} ({unit})</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}><th scope="row">{row.label}</th>{fields.map(field => <td key={field}>{finite(row[field]) ? `${number(row[field] as number, 4)} ${unit}` : 'Not measured'}</td>)}</tr>)}</tbody></table></div></details>
    </>}
  </Panel>;
}
export function LatencyChart({ rows }: { rows: OperationResult[] }) {
  if (rows.some(row => row.profiling && row.profiling.mode !== 'standard')) return <Notice>This profiling run keeps diagnostic timing in Raw Data. Use standard mode for ordinary latency charts.</Notice>;
  return <MetricChart title="Latency percentiles" subtitle="Wall-clock latency per case; lower is faster. Repetitions remain separate." rows={rows.map(row => ({ label: caseLabel(row), median: row.statistics.count ? row.statistics.median : null, p95: row.statistics.count ? row.statistics.p95 : null, p99: row.statistics.count ? row.statistics.p99 : null }))}/>;
}
export function DistributionChart({ rows }: { rows: OperationResult[] }) {
  const [selection, setSelection] = useState(0);
  const index = Math.min(selection, Math.max(0, rows.length - 1));
  const selected = rows[index];
  const data = useMemo(() => histogram(selected?.samplesNs ?? []).map((bin, i) => ({ label: `${duration(bin.lower)} – ${duration(bin.upper)}${i === 11 ? ' (inclusive)' : ''}`, count: bin.count })), [selected]);
  return <div><label className="crypto-field">Sample distribution case<select value={index} onChange={e => setSelection(Number(e.target.value))}>{rows.map((row, i) => <option key={i} value={i}>{caseLabel(row)}</option>)}</select></label>
    <MetricChart title="Latency distribution" subtitle="Histogram of recorded wall-clock samples. No outliers removed; final bin includes its upper boundary." fields={['count']} unit="count" rows={data}/></div>;
}
export function InputChart({ rows }: { rows: OperationResult[] }) {
  const series = useMemo(() => [...new Set(rows.filter(row => row.messageBytes != null).map(row => `${row.implementationId} · ${row.operation} · repetition ${row.repetition}`))], [rows]);
  const [chosen, setChosen] = useState('');
  const active = series.includes(chosen) ? chosen : series[0];
  const points = rows.filter(row => row.messageBytes != null && `${row.implementationId} · ${row.operation} · repetition ${row.repetition}` === active).sort((a, b) => a.messageBytes! - b.messageBytes!).map(row => ({ bytes: row.messageBytes, median: row.statistics.count ? row.statistics.median : null, p95: row.statistics.count ? row.statistics.p95 : null }));
  return <Panel title="Latency versus input size" subtitle="Matching implementation, operation and repetition; no interpolation across implementations.">
    {!points.length ? <Empty title="No input-size measurements">This run has no measured message-size dimension.</Empty> : <><label className="crypto-field">Series<select value={active} onChange={e => setChosen(e.target.value)}>{series.map(value => <option key={value}>{value}</option>)}</select></label><div className="crypto-chart" role="img" aria-label="Latency versus message size; table follows"><ResponsiveContainer width="100%" height="100%"><LineChart data={points} margin={{ left: 12, right: 16, bottom: 16 }}><CartesianGrid stroke="var(--color-border-strong)"/><XAxis dataKey="bytes" type="number" tick={axes} label={{ value: 'Message size (bytes)', position: 'insideBottom', offset: -10, fill: 'var(--crypto-muted)', fontSize: 11 }}/><YAxis tick={axes} tickFormatter={duration} width={86}/><Tooltip contentStyle={chartStyle} formatter={value => finite(value) ? duration(value) : 'Not measured'} labelFormatter={value => `${value} B`}/><Legend/>{['median', 'p95'].map((key, i) => <Line key={key} type="linear" dataKey={key} stroke={colors[i]} strokeWidth={2} dot isAnimationActive={false} connectNulls={false}/>)}</LineChart></ResponsiveContainer></div><details className="crypto-data-table"><summary>Accessible input-size data table</summary><div className="crypto-table-wrap"><table><caption>{active}</caption><thead><tr><th>Message bytes</th><th>Median (ns)</th><th>P95 (ns)</th></tr></thead><tbody>{points.map((row, i) => <tr key={i}><td>{number(row.bytes)}</td><td>{number(row.median)}</td><td>{number(row.p95)}</td></tr>)}</tbody></table></div></details></>}
  </Panel>;
}
export function Performance({ result }: { result: Result }) {
  const [implementation, setImplementation] = useState('all');
  const [operation, setOperation] = useState('all');
  const rows = result.operationResults.filter(row => (implementation === 'all' || row.implementationId === implementation) && (operation === 'all' || row.operation === operation));
  if (result.profiling && result.profiling.configuration.mode !== 'standard') return <><Notice>Profiling changes execution overhead. Diagnostic per-operation samples are retained in Raw Data. Use the CPU, memory, counter, or energy tabs for measured profiles.</Notice><BaselineResults result={result}/></>;
  return <><div className="crypto-toolbar"><label>Implementation<select value={implementation} onChange={e => setImplementation(e.target.value)}><option value="all">All implementations</option>{result.implementations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Operation<select value={operation} onChange={e => setOperation(e.target.value)}><option value="all">All operations</option>{[...new Set(result.operationResults.map(row => row.operation))].map(op => <option key={op}>{op}</option>)}</select></label></div><div className="crypto-grid-two"><LatencyChart rows={rows}/><MetricChart title="Throughput" subtitle="Measured operations per second for each case; higher is faster." rows={rows.map(row => ({ label: caseLabel(row), throughput: row.successCount ? row.operationsPerSecond : null }))} fields={['throughput']} unit="ops/s"/><DistributionChart rows={rows}/><LatencyBoxPlot rows={rows}/><InputChart rows={rows}/></div><AggregateStatistics historical={result.schemaVersion === 1} rows={(result.aggregates ?? []).filter(row => (implementation === 'all' || row.implementationId === implementation) && (operation === 'all' || row.operation === operation))}/><BaselineResults result={result} operation={operation}/><StatisticsTable rows={rows}/></>;
}
export function StatisticsTable({ rows }: { rows: OperationResult[] }) {
  return <Panel title="Per-case statistics" subtitle="Times use adaptive ns / µs / ms. Within-process samples are descriptive; see between-process statistics for inference."><div className="crypto-table-wrap"><table><caption>Recorded statistics; repetitions are not pooled</caption><thead><tr><th>Implementation / operation</th><th>Input</th><th>Rep.</th><th>Samples</th><th>Median</th><th>Mean</th><th>Min / max</th><th>Q1 / Q3</th><th>Std. dev.</th><th>P90 / P95 / P99</th><th>MAD / CV</th><th>Process / order</th><th>Success / failure</th></tr></thead><tbody>{rows.map((row, i) => <tr key={i}><th scope="row">{row.implementationId}<small>{row.operation}</small></th><td>{row.messageBytes == null ? 'Not applicable' : bytes(row.messageBytes)}</td><td>{row.repetition}</td><td>{row.statistics.count}</td><td>{duration(row.statistics.count ? row.statistics.median : null)}</td><td>{duration(row.statistics.count ? row.statistics.mean : null)}</td><td>{row.statistics.count ? `${duration(row.statistics.min)} / ${duration(row.statistics.max)}` : 'Not measured'}</td><td>{row.statistics.count ? `${duration(row.statistics.q1)} / ${duration(row.statistics.q3)}` : 'Not measured'}</td><td>{duration(row.statistics.count ? row.statistics.stddev : null)}</td><td>{row.statistics.count ? [row.statistics.p90, row.statistics.p95, row.statistics.p99].map(duration).join(' / ') : 'Not measured'}</td><td>{row.statistics.medianAbsoluteDeviation == null ? 'Unavailable' : duration(row.statistics.medianAbsoluteDeviation)} / {row.statistics.coefficientOfVariation == null ? 'Unavailable' : `${number(row.statistics.coefficientOfVariation * 100)}%`}</td><td>{row.processId ?? 'Unavailable'} / {row.executionOrder ?? 'Unavailable'}</td><td>{row.successCount} / {row.failureCount}</td></tr>)}</tbody></table>{!rows.length && <Empty title="No measurements recorded"/>}</div></Panel>;
}
export function Resources({ result }: { result: Result }) {
  const rows = result.operationResults;
  return <><div className="crypto-grid-two"><MetricChart title="CPU time" subtitle="Measured CPU samples, when supported by the execution engine." fields={['median', 'p95']} rows={rows.map(row => ({ label: caseLabel(row), median: row.cpuStatistics?.count ? row.cpuStatistics.median : null, p95: row.cpuStatistics?.count ? row.cpuStatistics.p95 : null }))}/><MetricChart title="Process memory" subtitle="The historical peak includes setup and warmups. Historical v1 results can include earlier cases." fields={['baseline', 'peak', 'incremental']} unit="bytes" rows={rows.map(row => ({ label: caseLabel(row), baseline: row.baselineRssBytes ?? null, peak: row.peakMemoryBytes, incremental: row.incrementalPeakRssBytes ?? null }))}/></div><Panel title="Resource measurement scope"><p>Baseline RSS is captured after setup. Incremental peak RSS is shown only when the high-water mark resolves post-setup growth. These process-level figures include runtime and libraries; they cannot attribute heap or stack allocations to an algorithm.</p></Panel></>;
}
export function ArtifactSizes({ result }: { result: Result }) {
  const rows = result.operationResults.flatMap(row => Object.entries(row.artifactSizes).map(([name, value]) => ({ label: `${caseLabel(row)} · ${name}`, size: value })));
  return <><MetricChart title="Measured artifact sizes" subtitle="Actual artifact lengths reported by measured cases; bytes, not timing." rows={rows} fields={['size']} unit="bytes"/><Panel title="Registry size metadata" subtitle="Declared metadata is separate from measurements."><div className="crypto-table-wrap"><table><caption>Implementation artifact metadata</caption><thead><tr><th>Implementation</th><th>Artifact</th><th>Declared size</th></tr></thead><tbody>{result.implementations.flatMap(item => Object.entries(item.artifactSizes).map(([name, value]) => <tr key={`${item.id}-${name}`}><td>{item.name}</td><td>{name}</td><td>{bytes(value)}</td></tr>))}</tbody></table></div></Panel></>;
}
