import { useMemo, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { OperationResult, Result } from './types';
import { bytes, caseLabel, duration, finite, histogram, number } from './utils';
import { Empty, Notice, Panel } from './components';
import { AggregateStatistics, LatencyBoxPlot } from './ScientificResults';

const colors = ['var(--crypto-series-1)', 'var(--crypto-series-2)', 'var(--crypto-series-3)', 'var(--crypto-series-4)'];
const chartStyle = { background: 'var(--color-surface)', color: 'var(--color-text)', border: '1px solid var(--color-border-strong)', borderRadius: 4 };
const axes = { fill: 'var(--crypto-muted)', fontSize: 11 };
type MetricCase = Pick<OperationResult, 'implementationId' | 'operation' | 'messageBytes' | 'repetition'> & { artifact?: string };
type MetricRow = { label: string; caseDetails?: MetricCase; [field: string]: string | number | MetricCase | null | undefined };

export function MetricChart({ title, subtitle, rows, unit = 'ns', fields = ['median', 'p95', 'p99'], numberedCases = false, controls, className }: {
  title: string; subtitle?: string; rows: MetricRow[];
  unit?: 'ns' | 'bytes' | 'ops/s' | 'count'; fields?: string[]; numberedCases?: boolean;
  controls?: ReactNode; className?: string;
}) {
  const format = (value: number) => unit === 'ns' ? duration(value) : unit === 'bytes' ? bytes(value) : number(value);
  const plotted = rows.slice(0, 36).map(({ caseDetails: _details, ...row }, index) => ({ ...row, caseNumber: index + 1 }));
  const showCaseDetails = rows.every(row => !!row.caseDetails);
  const showInput = showCaseDetails && rows.some(row => row.caseDetails?.messageBytes != null);
  return <Panel title={title} subtitle={subtitle} className={className}>
    {controls}
    {!rows.some(row => fields.some(field => finite(row[field]))) ? <Empty title="Not measured">No supported numeric measurements are available.</Empty> : <>
      {rows.length > 36 && <p className="crypto-muted">Showing the first 36 cases. The table below includes all {rows.length} cases.</p>}
      <div className="crypto-chart" role="img" aria-label={`${title}; values also available in the data table below`}>
        <ResponsiveContainer width="100%" height="100%"><BarChart data={plotted} margin={{ top: 12, right: 16, bottom: 14, left: 12 }}>
          <CartesianGrid stroke="var(--color-border-strong)" vertical={false}/>
          <XAxis dataKey={numberedCases ? 'caseNumber' : 'label'} tick={numberedCases ? axes : false} label={{ value: numberedCases ? 'Case number' : 'Details in table', position: 'insideBottom', fill: 'var(--crypto-muted)', fontSize: 11 }}/>
          <YAxis tick={axes} width={unit === 'count' ? 44 : 86} tickFormatter={format}/>
          <Tooltip contentStyle={chartStyle} labelFormatter={value => numberedCases ? plotted[Number(value) - 1]?.label ?? value : value} formatter={value => finite(value) ? format(value) : 'Not measured'}/><Legend wrapperStyle={{ fontSize: 12 }}/>
          {fields.map((field, i) => <Bar key={field} name={field} dataKey={field} fill={colors[i % colors.length]} maxBarSize={28} isAnimationActive={false}/>)}
        </BarChart></ResponsiveContainer>
      </div>
      <details className="crypto-data-table">
        <summary>View data table</summary>
        <div className="crypto-table-wrap crypto-measurement-table" role="region" aria-label={`${title} data table`} tabIndex={0}>
          <table>
            <caption className="sr-only">{title}</caption>
            <thead><tr>
              {numberedCases && <th scope="col" className="crypto-measurement-index">Case</th>}
              <th scope="col">{showCaseDetails ? 'Operation' : 'Measurement'}</th>
              {showInput && <th scope="col" className="crypto-measurement-value">Input (B)</th>}
              {showCaseDetails && <th scope="col" className="crypto-measurement-index">Repeat</th>}
              {fields.map(field => <th scope="col" className="crypto-measurement-value" key={field}>
                {field}{unit !== 'count' && ` (${unit})`}
              </th>)}
            </tr></thead>
            <tbody>{rows.map((row, i) => {
              const details = showCaseDetails ? row.caseDetails : undefined;
              return <tr key={i}>
                {numberedCases && <td className="crypto-measurement-index">{i + 1}</td>}
                <th scope="row">{details ? <>
                  {details.operation}<small>{details.implementationId}{details.artifact && ` · ${details.artifact}`}</small>
                </> : row.label}</th>
                {showInput && <td className="crypto-measurement-value">{details?.messageBytes == null ? '—' : number(details.messageBytes, 0)}</td>}
                {details && <td className="crypto-measurement-index">{details.repetition}</td>}
                {fields.map(field => {
                  const value = row[field];
                  return <td key={field} className="crypto-measurement-value">
                    {finite(value) ? number(value, 4) : <span className="crypto-muted">Not measured</span>}
                  </td>;
                })}
              </tr>;
            })}</tbody>
          </table>
        </div>
      </details>
    </>}
  </Panel>;
}
export function LatencyChart({ rows }: { rows: OperationResult[] }) {
  if (rows.some(row => row.profiling && row.profiling.mode !== 'standard')) return <Notice>This profiling run keeps diagnostic timing in Raw Data. Use standard mode for ordinary latency charts.</Notice>;
  return <MetricChart numberedCases title="Latency percentiles"
    subtitle="Lower times are faster. The median is the middle time. About 95% of calls finish within the P95 time and 99% within the P99 time. Each repeat is shown separately."
    rows={rows.map(row => ({ label: caseLabel(row), caseDetails: row, median: row.statistics.count ? row.statistics.median : null, p95: row.statistics.count ? row.statistics.p95 : null, p99: row.statistics.count ? row.statistics.p99 : null }))}/>;
}
export function DistributionChart({ rows }: { rows: OperationResult[] }) {
  const [selection, setSelection] = useState(0);
  const index = Math.min(selection, Math.max(0, rows.length - 1));
  const selected = rows[index];
  const data = useMemo(() => histogram(selected?.samplesNs ?? []).map((bin, i, bins) => ({
    label: `${duration(bin.lower)} – ${duration(bin.upper)}${i === bins.length - 1 ? ' (inclusive)' : ''}`, count: bin.count,
  })), [selected]);
  return <MetricChart title="Latency distribution" className="crypto-latency-case-panel"
    subtitle="Shows how often samples fell within each latency range, including outliers." fields={['count']} unit="count" rows={data}
    controls={selected && <label className="crypto-field">Sample distribution case
      <span className="crypto-select-control">
        <select value={index} onChange={e => setSelection(Number(e.target.value))}>
          {rows.map((row, i) => <option key={i} value={i}>{caseLabel(row)}</option>)}
        </select>
      </span>
    </label>}/>;
}
export function InputChart({ rows }: { rows: OperationResult[] }) {
  const series = useMemo(() => [...new Set(rows.filter(row => row.messageBytes != null).map(row => `${row.implementationId} · ${row.operation} · repetition ${row.repetition}`))], [rows]);
  const [chosen, setChosen] = useState('');
  const active = series.includes(chosen) ? chosen : series[0];
  const points = rows.filter(row => row.messageBytes != null && `${row.implementationId} · ${row.operation} · repetition ${row.repetition}` === active).sort((a, b) => a.messageBytes! - b.messageBytes!).map(row => ({ bytes: row.messageBytes, median: row.statistics.count ? row.statistics.median : null, p95: row.statistics.count ? row.statistics.p95 : null }));
  return <Panel title="Latency versus input size" className="crypto-performance-input" subtitle="Matching implementation, operation and repetition; no interpolation across implementations.">
    {!points.length ? <Empty title="No input-size measurements">This run has no measured message-size dimension.</Empty> : <>
      <label className="crypto-field">Series<select value={active} onChange={e => setChosen(e.target.value)}>
        {series.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <div className="crypto-chart" role="img" aria-label="Latency versus message size; table follows">
        <ResponsiveContainer width="100%" height="100%"><LineChart data={points} margin={{ left: 12, right: 16, bottom: 16 }}>
          <CartesianGrid stroke="var(--color-border-strong)"/>
          <XAxis dataKey="bytes" type="number" tick={axes} label={{ value: 'Message size (bytes)', position: 'insideBottom', offset: -10, fill: 'var(--crypto-muted)', fontSize: 11 }}/>
          <YAxis tick={axes} tickFormatter={duration} width={86}/>
          <Tooltip contentStyle={chartStyle} formatter={value => finite(value) ? duration(value) : 'Not measured'} labelFormatter={value => `${value} B`}/>
          <Legend/>{['median', 'p95'].map((key, i) => <Line key={key} type="linear" dataKey={key} stroke={colors[i]} strokeWidth={2} dot isAnimationActive={false} connectNulls={false}/>)}
        </LineChart></ResponsiveContainer>
      </div>
      <details className="crypto-data-table">
        <summary>View data table</summary>
        <div className="crypto-table-wrap crypto-measurement-table" role="region" aria-label="Latency by input size data table" tabIndex={0}>
          <table>
            <caption className="sr-only">{active}</caption>
            <thead><tr>
              <th scope="col">Input (B)</th>
              <th scope="col" className="crypto-measurement-value">Median (ns)</th>
              <th scope="col" className="crypto-measurement-value">P95 (ns)</th>
            </tr></thead>
            <tbody>{points.map((row, i) => <tr key={i}>
              <th scope="row">{number(row.bytes)}</th>
              <td className="crypto-measurement-value">{number(row.median)}</td>
              <td className="crypto-measurement-value">{number(row.p95)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>
    </>}
  </Panel>;
}
export function Performance({ result, operation }: { result: Result; operation: string }) {
  const matchesOperation = (row: { operation: string }) => operation === 'all' || row.operation === operation;
  const rows = result.operationResults.filter(matchesOperation);
  if (result.profiling && result.profiling.configuration.mode !== 'standard') return <Notice>Profiling changes execution overhead. Diagnostic per-operation samples are retained in Raw Data. Use the CPU, memory, counter, or energy tabs for measured profiles.</Notice>;
  return <>
    <div className="crypto-grid-two crypto-performance-grid">
      <LatencyChart rows={rows}/>
      <MetricChart numberedCases title="Throughput" subtitle="Successful calls divided by the total time spent in those calls. Higher is faster."
        rows={rows.map(row => ({ label: caseLabel(row), caseDetails: row, throughput: row.successCount ? row.operationsPerSecond : null }))} fields={['throughput']} unit="ops/s"/>
      <DistributionChart rows={rows}/>
      <LatencyBoxPlot rows={rows}/>
      {rows.some(row => row.messageBytes != null) && <InputChart rows={rows}/>}
    </div>
    <AggregateStatistics historical={result.schemaVersion === 1} rows={(result.aggregates ?? []).filter(matchesOperation)}/>
  </>;
}
export function StatisticsTable({ rows }: { rows: OperationResult[] }) {
  return <Panel title="Per-case statistics" subtitle="Times use adaptive ns / µs / ms. Within-process samples are descriptive; see between-process statistics for inference."><div className="crypto-table-wrap"><table><caption>Recorded statistics; repetitions are not pooled</caption><thead><tr><th>Implementation / operation</th><th>Input</th><th>Rep.</th><th>Samples</th><th>Median</th><th>Mean</th><th>Min / max</th><th>Q1 / Q3</th><th>Std. dev.</th><th>P90 / P95 / P99</th><th>MAD / CV</th><th>Process / order</th><th>Success / failure</th></tr></thead><tbody>{rows.map((row, i) => <tr key={i}><th scope="row">{row.implementationId}<small>{row.operation}</small></th><td>{row.messageBytes == null ? 'Not applicable' : bytes(row.messageBytes)}</td><td>{row.repetition}</td><td>{row.statistics.count}</td><td>{duration(row.statistics.count ? row.statistics.median : null)}</td><td>{duration(row.statistics.count ? row.statistics.mean : null)}</td><td>{row.statistics.count ? `${duration(row.statistics.min)} / ${duration(row.statistics.max)}` : 'Not measured'}</td><td>{row.statistics.count ? `${duration(row.statistics.q1)} / ${duration(row.statistics.q3)}` : 'Not measured'}</td><td>{duration(row.statistics.count ? row.statistics.stddev : null)}</td><td>{row.statistics.count ? [row.statistics.p90, row.statistics.p95, row.statistics.p99].map(duration).join(' / ') : 'Not measured'}</td><td>{row.statistics.medianAbsoluteDeviation == null ? 'Unavailable' : duration(row.statistics.medianAbsoluteDeviation)} / {row.statistics.coefficientOfVariation == null ? 'Unavailable' : `${number(row.statistics.coefficientOfVariation * 100)}%`}</td><td>{row.processId ?? 'Unavailable'} / {row.executionOrder ?? 'Unavailable'}</td><td>{row.successCount} / {row.failureCount}</td></tr>)}</tbody></table>{!rows.length && <Empty title="No measurements recorded"/>}</div></Panel>;
}
export function CpuTimeChart({ rows }: { rows: OperationResult[] }) {
  return <MetricChart title="CPU time per call" subtitle="This measures processor time used by the case process during a call. Each repeat is shown separately."
    fields={['median', 'p95']} rows={rows.map(row => ({
      label: caseLabel(row), caseDetails: row, median: row.cpuStatistics?.count ? row.cpuStatistics.median : null,
      p95: row.cpuStatistics?.count ? row.cpuStatistics.p95 : null,
    }))}/>;
}
export function Resources({ result }: { result: Result }) {
  const rows = result.operationResults;
  return <MetricChart title="Resident process memory" subtitle={result.schemaVersion === 1
    ? 'The recorded peak includes setup, warmup calls, and possibly earlier cases.'
    : 'Baseline is measured after setup. Peak includes setup and warmup calls. Incremental peak measures the increase from baseline when it can be determined.'}
    fields={['baseline', 'peak', 'incremental']} unit="bytes" rows={rows.map(row => ({
      label: caseLabel(row), caseDetails: row, baseline: row.baselineRssBytes ?? null, peak: row.peakMemoryBytes,
      incremental: row.incrementalPeakRssBytes ?? null,
    }))}/>;
}
export function ArtifactSizes({ result }: { result: Result }) {
  const rows = result.operationResults.flatMap(row => {
    const { implementationId, operation, messageBytes, repetition } = row;
    return Object.entries(row.artifactSizes).map(([artifact, size]) => ({
      label: `${caseLabel(row)} · ${artifact}`, caseDetails: { implementationId, operation, messageBytes, repetition, artifact }, size,
    }));
  });
  return <><MetricChart title="Measured artifact sizes" subtitle="Byte lengths recorded during each case’s setup." rows={rows} fields={['size']} unit="bytes"/><Panel title="Registry size metadata" subtitle="Sizes declared by the implementation’s registry entry."><div className="crypto-table-wrap"><table><caption>Implementation artifact metadata</caption><thead><tr><th>Implementation</th><th>Artifact</th><th>Declared size</th></tr></thead><tbody>{result.implementations.flatMap(item => Object.entries(item.artifactSizes).map(([name, value]) => <tr key={`${item.id}-${name}`}><td>{item.name}</td><td>{name}</td><td>{bytes(value)}</td></tr>))}</tbody></table></div></Panel></>;
}
