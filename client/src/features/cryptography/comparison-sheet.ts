import type { Comparison, MetricDirection, OperationResult, Result } from './types';
import { bytes, duration, number } from './utils';

export const maxComparisonTargets = 8;
export const comparisonColors = ['#229fc7', '#a46cdc', '#d99821', '#2caa78', '#d96997', '#657cf1', '#dc7152', '#668f36'];

type Item = Comparison['items'][number];
export type Target = { key: string; id: string; name: string; item: Item };
type Unit = string;
type Metric = { id: string; label: string; unit: Unit; direction?: MetricDirection };
type Cell = { value: number; repetitions: number[]; failed: boolean };
type Measurement = { metric: Metric; cells: Map<string, Cell> };
export type Test = { id: string; label: string; metrics: Map<string, Measurement>; primary?: string };
export type Evidence = { target: string; test: string; status: string; observed: string; limitations: string };

const latency: Metric = { id: 'wall', label: 'Median wall latency', unit: 'ns', direction: 'lower' };
const benchmarkMetrics: { metric: Metric; read: (row: OperationResult) => number | null | undefined }[] = [
  { metric: latency, read: row => row.statistics.count ? row.statistics.median : null },
  { metric: { id: 'p95', label: 'P95 wall latency', unit: 'ns', direction: 'lower' }, read: row => row.statistics.count ? row.statistics.p95 : null },
  { metric: { id: 'p99', label: 'P99 wall latency', unit: 'ns', direction: 'lower' }, read: row => row.statistics.count ? row.statistics.p99 : null },
  { metric: { id: 'ops', label: 'Throughput', unit: 'ops/s', direction: 'higher' }, read: row => row.successCount ? row.operationsPerSecond : null },
  { metric: { id: 'cpu', label: 'Median CPU time', unit: 'ns', direction: 'lower' }, read: row => row.cpuStatistics?.count ? row.cpuStatistics.median : null },
  { metric: { id: 'rss.base', label: 'Baseline RSS', unit: 'bytes', direction: 'lower' }, read: row => row.baselineRssBytes },
  { metric: { id: 'rss.peak', label: 'Peak RSS', unit: 'bytes', direction: 'lower' }, read: row => row.peakMemoryBytes },
  { metric: { id: 'rss.incremental', label: 'Incremental peak RSS', unit: 'bytes', direction: 'lower' }, read: row => row.incrementalPeakRssBytes },
];

const protocolNames: Record<string, string> = {
  establishmentNs: 'Connection establishment', handshakeNs: 'TLS handshake', tcpNs: 'TCP connect',
  firstResponseNs: 'Time to first response', applicationNs: 'Application exchange',
  connectionsPerSecond: 'Completed connections per second', applicationBytesPerSecond: 'Application bytes per second',
};
const humanize = (value: string) => value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').replace(/^./, char => char.toUpperCase());
const recorded = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function comparisonTargets(items: Comparison['items']): Target[] {
  return items.flatMap(item => {
    const ids = item.result.protocolResult ? [...new Set([...item.result.protocolResult.summaries.map(summary => summary.target),
      ...item.result.protocolResult.trials.map(trial => trial.target)])] : item.result.implementations.map(implementation => implementation.id);
    return ids.map(id => ({ key: JSON.stringify([item.experiment.id, id]), id, item,
      name: item.result.implementations.find(implementation => implementation.id === id)?.name ?? id }));
  });
}

export function defaultBaseline(targets: Target[]) {
  const first = targets[0];
  const preferred = first?.item.result.configuration.protocol?.baseline ?? first?.item.result.configuration.baselineImplementationId;
  return targets.find(target => target.item === first?.item && target.id === preferred)?.key ?? first?.key ?? '';
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : sorted[middle - 1] / 2 + sorted[middle] / 2;
}

function matchingRepetitions(left: number[], right: number[]) {
  return left.length > 0 && left.length === right.length && left.every((rep, index) => rep === right[index]);
}

export function relativeFactor(measurement: Measurement, target: string, baseline: string, allowed: boolean): number | null {
  const a = measurement.cells.get(baseline), b = measurement.cells.get(target);
  if (!allowed || !a || !b || a.failed || b.failed || a.value <= 0 || b.value <= 0 || !matchingRepetitions(a.repetitions, b.repetitions)) return null;
  const direction = measurement.metric.direction;
  const factor = direction === 'lower' ? a.value / b.value : direction === 'higher' ? b.value / a.value : null;
  return factor !== null && Number.isFinite(factor) && factor > 0 ? factor : null;
}

export function buildComparisonSheet(targets: Target[], baseline: string, workloadMatched: boolean) {
  const tests = new Map<string, Test>();
  const evidence: Evidence[] = [];
  const results = new Set(targets.map(target => target.item.result));
  const standard = [...results].every(result => !result.profiling || result.profiling.configuration.mode === 'standard');
  const allowed = workloadMatched || results.size <= 1;
  function test(id: string, label: string, primary?: string) {
    const entry = tests.get(id) ?? { id, label, primary, metrics: new Map() };
    tests.set(id, entry);
    return entry;
  }
  function add(entry: Test, target: Target, metric: Metric, value: number, repetitions: number[], failed: boolean) {
    const measurement = entry.metrics.get(metric.id) ?? { metric, cells: new Map() };
    measurement.cells.set(target.key, { value, repetitions: [...new Set(repetitions)].sort((a, b) => a - b), failed });
    entry.metrics.set(metric.id, measurement);
  }
  for (const target of targets) {
    const result: Result = target.item.result;
    const findings = [...result.correctnessResults, ...result.securityFindings, ...(result.securityEvaluation?.findings ?? [])]
      .filter(finding => finding.implementationId === target.id);
    for (const finding of findings) evidence.push({ target: target.key, test: 'test' in finding ? finding.test :
      [humanize(finding.evaluator), finding.check && humanize(finding.check), `v${finding.version}`].filter(Boolean).join(' · '),
      status: finding.status, observed: finding.observed, limitations: finding.limitations });
    const failedCheck = findings.some(finding => finding.status === 'FAIL' || finding.status === 'POTENTIAL ISSUE');
    if (result.protocolResult) {
      const trials = result.protocolResult.trials.filter(trial => trial.target === target.id);
      const summary = result.protocolResult.summaries.find(item => item.target === target.id);
      const { kind, scenario } = result.configuration.protocol ?? {};
      const entry = test(`protocol:${kind}:${scenario}`, `${kind === 'tls' ? 'TLS' : 'Key establishment'} · ${humanize(scenario ?? 'protocol')}`, 'establishmentNs');
      for (const [id, stat] of Object.entries(summary?.metrics ?? {})) {
        if (!stat.count || !recorded(stat.median)) continue;
        const unit = id.endsWith('Ns') ? 'ns' : id.endsWith('Bytes') ? 'bytes' : id === 'completionRate' ? 'fraction'
          : id === 'connectionsPerSecond' ? 'connections/s' : id === 'applicationBytesPerSecond' ? 'bytes/s' : '';
        const direction = unit === 'ns' || unit === 'bytes' ? 'lower' : id.endsWith('PerSecond') ? 'higher' : 'neutral';
        add(entry, target, { id, label: protocolNames[id] ?? humanize(id), unit, direction }, stat.median,
          trials.map(trial => trial.repetition), failedCheck || trials.some(trial => trial.failed > 0));
      }
      if (trials.length) add(entry, target, { id: 'failures', label: 'Failed connections', unit: 'count' },
        trials.reduce((sum, trial) => sum + trial.failed, 0), [], false);
      continue;
    }
    if (result.securityEvaluation) continue;
    const groups = new Map<string, OperationResult[]>();
    for (const row of result.operationResults.filter(row => row.implementationId === target.id)) {
      const id = JSON.stringify([row.operation, row.messageBytes]);
      const group = groups.get(id) ?? [];
      group.push(row);
      groups.set(id, group);
    }
    for (const [id, rows] of groups) {
      const { operation, messageBytes } = rows[0];
      const entry = test(id, `${humanize(operation)}${messageBytes == null ? '' : ` · ${messageBytes} B`}`, latency.id);
      const failed = failedCheck || rows.some(row => row.failureCount > 0);
      for (const { metric, read } of benchmarkMetrics) {
        const values = rows.flatMap(row => { const value = read(row); return recorded(value) ? [{ value, repetition: row.repetition }] : []; });
        if (values.length) add(entry, target, standard ? metric : { ...metric, direction: 'neutral' },
          median(values.map(value => value.value)), values.map(value => value.repetition), failed);
      }
      for (const [key, label] of [['successCount', 'Successful operations'], ['failureCount', 'Failed operations']] as const) {
        add(entry, target, { id: key, label, unit: 'count' }, rows.reduce((sum, row) => sum + row[key], 0), [], false);
      }
      const additional = new Map<string, { metric: Metric; values: number[]; repetitions: number[] }>();
      function accumulate(metric: Metric, value: number, repetition: number) {
        const record = additional.get(metric.id) ?? { metric, values: [], repetitions: [] };
        record.values.push(value);
        record.repetitions.push(repetition);
        additional.set(metric.id, record);
      }
      for (const row of rows) {
        for (const [key, value] of Object.entries(row.artifactSizes)) if (recorded(value)) {
          accumulate({ id: `artifact:${key}`, label: `${humanize(key)} size`, unit: 'bytes' }, value, row.repetition);
        }
        for (const collector of row.profiling?.collectors ?? []) for (const metric of collector.metrics) {
          if (metric.status === 'available' && recorded(metric.value)) accumulate({ id: `profile:${collector.id}:${metric.id}:${metric.unit}`,
            label: `${humanize(metric.id)} (${collector.id})`, unit: metric.unit }, metric.value, row.repetition);
        }
      }
      for (const row of additional.values()) add(entry, target, row.metric, median(row.values), row.repetitions, failed);
    }
  }
  const matched = [...tests.values()].filter(entry => {
    const primary = entry.metrics.get(entry.primary ?? '');
    return primary && targets.length > 1 && targets.every(target => relativeFactor(primary, target.key, baseline, allowed) !== null);
  });
  const overall = targets.map(target => ({ target: target.key, factor: matched.length ?
    Math.exp(matched.reduce((sum, entry) => sum + Math.log(relativeFactor(entry.metrics.get(entry.primary!)!, target.key, baseline, allowed)!), 0) / matched.length) : null }));
  return { tests: [...tests.values()], evidence, overall, matchedCount: matched.length, allowed };
}

export function displayMeasurement(value: number | undefined, unit: Unit) {
  if (value === undefined) return 'Unavailable';
  if (unit === 'ns') return duration(value);
  if (unit === 'bytes') return bytes(value);
  if (unit === 'fraction') return `${number(value * 100)}%`;
  return unit === 'count' || !unit ? number(value) : `${number(value, 4)} ${unit}`;
}

export function displayFactor(factor: number | null, baseline = false) {
  if (factor === null) return '—';
  if (baseline) return '1.00× baseline';
  const percent = (factor - 1) * 100;
  return `${number(factor, 3)}× (${percent > 0 ? '+' : ''}${number(percent, 1)}%)`;
}
