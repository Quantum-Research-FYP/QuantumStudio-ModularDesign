import { useState } from 'react';
import { MetricChart } from './charts';
import type { OperationResult } from './types';

const metrics = { median: 'Median latency', p95: 'P95 latency', p99: 'P99 latency', throughput: 'Throughput' } as const;
type Metric = keyof typeof metrics;
function measuredValue(row: OperationResult | undefined, metric: Metric) {
  return metric === 'throughput' ? (row?.successCount ? row.operationsPerSecond : undefined)
    : (row?.statistics.count ? row.statistics[metric] : undefined);
}

export function BenchmarkTrialsChart({ rows }: { rows: OperationResult[] }) {
  const [selected, setSelected] = useState('');
  const [metric, setMetric] = useState<Metric>('median');
  const groups = new Map<string, { label: string; rows: OperationResult[] }>();
  for (const row of rows) {
    const key = JSON.stringify([row.operation, row.messageBytes]);
    const group = groups.get(key) ?? { label: row.messageBytes == null ? row.operation : `${row.operation} · ${row.messageBytes} B`, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const active = groups.has(selected) ? selected : groups.keys().next().value;
  const group = active === undefined ? undefined : groups.get(active);
  if (!group) return null;
  const points = [...group.rows].sort((a, b) => a.repetition - b.repetition).map(row => ({
    label: `Repetition ${row.repetition}`, caseDetails: row, [metrics[metric]]: measuredValue(row, metric) ?? null,
  }));
  return <section aria-label="Benchmark repetition explorer">
    <div className="crypto-toolbar">
      <label>Operation and input size<select value={active} onChange={event => setSelected(event.target.value)}>
        {[...groups].map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
      </select></label>
      <label>Repetition metric<select value={metric} onChange={event => setMetric(event.target.value as Metric)}>
        {Object.entries(metrics).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
    </div>
    <MetricChart title="Measurements by repetition" subtitle="Each bar represents one recorded repetition for the selected operation and input size."
      numberedCases rows={points} unit={metric === 'throughput' ? 'ops/s' : 'ns'} fields={[metrics[metric]]}/>
  </section>;
}
