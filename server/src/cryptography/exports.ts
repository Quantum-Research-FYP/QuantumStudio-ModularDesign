import { CryptoError } from './config.js';
import type { Experiment, ProtocolResult, Result } from './types.js';

/** Quote CSV fields, neutralizing spreadsheet formula/control-character interpretation. */
export function csvCell(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return `"${value}"`;
  let text = value === null || value === undefined ? '' : String(value);
  const leadingTrimmed = [...text].findIndex(char => char.charCodeAt(0) > 31 && !/\s/.test(char));
  if ((leadingTrimmed >= 0 && '=+-@'.includes(text[leadingTrimmed])) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
const csv = (rows: unknown[][]) => rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
const aggregateColumns = ['implementationId', 'operation', 'messageBytes', 'metric', 'unit', 'better', 'repetitions', 'availableRepetitions',
  'successCount', 'failureCount', 'min', 'max', 'mean', 'median', 'variance', 'stddev', 'q1', 'q3', 'iqr', 'p90', 'p95', 'p99',
  'standardError', 'coefficientOfVariation', 'medianAbsoluteDeviation', 'ci95Lower', 'ci95Upper', 'inferenceStatus', 'stability'];
const aggregateRows = (result: Result) => (result.aggregates ?? []).flatMap(row => Object.entries(row.metrics).map(([name, metric]) => {
  const s = metric.statistics;
  return [row.implementationId, row.operation, row.messageBytes, name, metric.unit, metric.direction, row.repetitions,
    metric.availableRepetitions, row.successCount, row.failureCount, s?.min, s?.max, s?.mean, s?.median, s?.variance,
    s?.stddev, s?.q1, s?.q3, s?.iqr, s?.p90, s?.p95, s?.p99, s?.standardError, s?.coefficientOfVariation,
    s?.medianAbsoluteDeviation, s?.confidenceInterval95?.[0], s?.confidenceInterval95?.[1],
    s?.inferenceStatus ?? 'missing-measurements', s?.stability];
}));
const baselineColumns = ['implementationId', 'baselineImplementationId', 'operation', 'messageBytes', 'metric', 'unit', 'better',
  'value', 'baseline', 'absoluteDifference', 'percentDifference', 'ratio', 'reason'];
const baselineRows = (result: Result) => (result.baselineComparisons ?? []).map(c => [
  c.implementationId, c.baselineImplementationId, c.operation, c.messageBytes, c.metric, c.unit,
  c.direction, c.value, c.baseline, c.absoluteDifference, c.percentDifference, c.ratio, c.reason,
]);
const profileColumns = ['implementationId', 'operation', 'messageBytes', 'repetition', 'processId', 'mode', 'collector',
  'collectorVersion', 'scope', 'metric', 'unit', 'status', 'value', 'reason', 'batchWallNs', 'timerControlNs', 'startNs', 'stopNs', 'checkpointNs'];
const profileRows = (result: Result) => result.operationResults.flatMap(row =>
  row.profiling?.collectors.flatMap(collector => collector.metrics.map(metric => [
    row.implementationId, row.operation, row.messageBytes, row.repetition, row.processId,
    row.profiling?.mode, collector.id, collector.version, collector.scope, metric.id, metric.unit,
    metric.status, metric.value, metric.reason, row.profiling?.batchWallNs, row.profiling?.timerControlNs,
    row.profiling?.overhead.startNs, row.profiling?.overhead.stopNs, row.profiling?.overhead.checkpointNs,
  ])) ?? []);
function htmlTable(columns: string[], rows: unknown[][]) {
  return rows.length ? `<table><thead><tr>${columns.map(x => `<th>${escapeHtml(x)}</th>`).join('')}</tr></thead><tbody>${
    rows.map(row => `<tr>${row.map(x => `<td>${escapeHtml(x ?? 'Unavailable')}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<p>Unavailable for this result.</p>';
}

function protocolExport(base: string, experiment: Experiment, result: Result, data: ProtocolResult, format: string) {
  const summaryHeader = ['target', 'metric', 'independentRepetitions', 'mean', 'median', 'p95', 'ci95Lower', 'ci95Upper'];
  const summary = data.summaries.flatMap(row => Object.entries(row.metrics).map(([metric, stat]) =>
    [row.target, metric, stat.count, stat.mean, stat.median, stat.p95, stat.confidenceInterval95?.[0], stat.confidenceInterval95?.[1]]));
  const config = { configuration: result.configuration, provider: data.provider, adapterVersion: data.adapterVersion,
    trafficScope: data.trafficScope, participantMemoryScope: data.participantMemoryScope, environment: result.environment,
    implementations: result.implementations, limitations: data.limitations };
  if (format === 'protocol-config.json') return { filename: `${base}-protocol-config.json`, contentType: 'application/json', body: JSON.stringify(config, null, 2) };
  if (format === 'report.html') {
    const comparisons = data.comparisons.map(c => [c.target, c.baseline, c.metric, c.value, c.baselineValue, c.percentDifference]);
    return { filename: `${base}-report.html`, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="en"><meta charset="utf-8">
      <title>Network and protocol report</title><style>body{font:16px system-ui;margin:2rem auto;max-width:75rem;padding:1rem}table{border-collapse:collapse}
      td,th{border:1px solid #888;padding:.3rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>
      <h1>${escapeHtml(experiment.name)}</h1><p>${escapeHtml(experiment.description)}</p><p>${escapeHtml(data.trafficScope)}</p>
      <h2>Independent repetition statistics</h2>${htmlTable(summaryHeader, summary)}
      <h2>Matched baseline comparisons</h2>${htmlTable(['Target', 'Baseline', 'Metric', 'Value', 'Baseline value', '% change'], comparisons)}
      <h2>Observed negotiation</h2>${htmlTable(['Target', 'Version', 'Cipher', 'Group', 'Resumed', 'Signature scheme'], data.trials.flatMap(t => {
        const n = t.samples.find(s => s.negotiated)?.negotiated;
        return n ? [[t.target, n.version, n.cipher, n.group, n.resumed, n.signatureScheme]] : [];
      }))}
      <h2>Configuration, environment and limits</h2><pre>${escapeHtml(JSON.stringify(config, null, 2))}</pre></html>` };
  }
  let rows: unknown[][];
  if (format === 'protocol-summary.csv' || format === 'summary.csv') rows = [summaryHeader, ...summary];
  else if (format === 'protocol-traffic.csv') rows = [
    ['target', 'repetition', 'connection', 'status', 'clientSentBytes', 'serverSentBytes', 'clientReceivedBytes', 'serverReceivedBytes',
      'clientHandshakeBytes', 'serverHandshakeBytes', 'applicationBytes', 'certificateDerBytes', 'certificateMessageBytes', 'signatureBytes'],
    ...data.trials.flatMap(t => t.samples.map((s, index) => [t.target, t.repetition, index + 1, s.status, s.clientSentBytes,
      s.serverSentBytes, s.clientReceivedBytes, s.serverReceivedBytes, s.clientHandshakeBytes, s.serverHandshakeBytes, s.applicationBytes,
      s.certificateDerBytes, s.negotiated?.certificateMessageBytes, s.negotiated?.signatureBytes])),
  ];
  else if (format === 'protocol-resources.csv' || format === 'profiling.csv') rows = [
    ['target', 'repetition', 'connection', 'participant', 'processId', 'threadCpuNs', 'processBaselineRssBytes', 'processPeakRssBytes'],
    ...data.trials.flatMap(t => t.samples.flatMap((s, index) => [
      [t.target, t.repetition, index + 1, 'client', t.client.processId, s.clientCpuNs, t.client.baselineRssBytes, t.client.peakRssBytes],
      [t.target, t.repetition, index + 1, 'server', t.server.processId, s.serverCpuNs, t.server.baselineRssBytes, t.server.peakRssBytes],
    ])),
  ];
  else if (format === 'protocol-raw.csv' || format === 'raw.csv') rows = [
    ['target', 'repetition', 'connection', 'status', 'tcpNs', 'establishmentNs', 'clientHandshakeNs', 'serverHandshakeNs',
      'firstResponseNs', 'applicationNs', 'batchNs', 'clientStages', 'serverStages', 'negotiated'],
    ...data.trials.flatMap(t => t.samples.map((s, index) => [t.target, t.repetition, index + 1, s.status, s.tcpNs, s.establishmentNs,
      s.handshakeNs, s.serverHandshakeNs, s.firstResponseNs, s.applicationNs, t.batchNs,
      JSON.stringify(s.clientStages), JSON.stringify(s.serverStages), JSON.stringify(s.negotiated)])),
  ];
  else return;
  return { filename: `${base}-${format}`, contentType: 'text/csv; charset=utf-8', body: csv(rows) };
}

export function exportResult(experiment: Experiment, result: Result, format: string) {
  const base = `cryptography-${experiment.id.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64)}`;
  if (format === 'json') return { filename: `${base}.json`, contentType: 'application/json', body: JSON.stringify(result, null, 2) };
  if (result.protocolResult) {
    const output = protocolExport(base, experiment, result, result.protocolResult, format);
    if (output) return output;
  }
  if (format === 'environment.json') return { filename: `${base}-environment.json`, contentType: 'application/json', body: JSON.stringify({ schemaVersion: result.schemaVersion, engineVersion: result.engineVersion, methodologyVersion: result.methodologyVersion, environment: result.environment, implementations: result.implementations, configuration: result.configuration, profiling: result.profiling, protocolProvider: result.protocolResult?.provider }, null, 2) };
  if (format === 'security-findings.csv' || format === 'security-raw.csv') {
    const findings = result.securityEvaluation?.findings;
    if (!findings) throw new CryptoError(409, 'CRYPTO_EXPORT_UNAVAILABLE', 'This result has no dedicated security evaluation.');
    const rows = format === 'security-findings.csv'
      ? [['implementationId', 'implementationVersion', 'category', 'evaluator', 'version', 'check', 'status', 'expected', 'observed', 'limitations', 'reference'],
        ...findings.map(f => [f.implementationId, f.implementationVersion, f.category, f.evaluator, f.version, f.check, f.status, f.expected, f.observed, f.limitations, f.reference])]
      : [['implementationId', 'repetition', 'series', 'sampleIndex', 'inputClass', 'elapsedNs'],
        ...findings.filter(f => f.evaluator === 'timing').flatMap(f => f.trials.flatMap(trial => [
          ['candidate', trial.raw] as const, ['positive-control', trial.controls?.positive.raw] as const,
          ['negative-control', trial.controls?.negative.raw] as const,
        ].flatMap(([series, raw]) => raw?.map(([label, elapsed], index) =>
          [f.implementationId, trial.repetition, series, index + 1, label, elapsed]) ?? [])))];
    if (rows.length === 1) throw new CryptoError(409, 'CRYPTO_EXPORT_UNAVAILABLE', 'The selected evaluation has no raw timing samples.');
    return { filename: `${base}-${format}`, contentType: 'text/csv; charset=utf-8', body: csv(rows) };
  }
  if (format === 'report.html' && result.securityEvaluation) {
    const rows = result.securityEvaluation.findings.map(f => [f.implementationId, f.implementationVersion,
      f.check ?? f.methodology, f.version, f.status, f.observed, f.reference]);
    const detail = result.securityEvaluation.findings.map(f => {
      const trials = f.trials.map(t => ({ ...t, raw: undefined, controls: t.controls && {
        positive: t.controls.positive.statistics, negative: t.controls.negative.statistics,
      } }));
      return `<article><h3>${escapeHtml(f.implementationId)} · ${escapeHtml(f.check ?? f.methodology)}</h3><pre>${
        escapeHtml(JSON.stringify({ ...f, trials }, null, 2))}</pre></article>`;
    }).join('');
    const provenance = { engineVersion: result.engineVersion, methodologyVersion: result.methodologyVersion, configuration: result.configuration,
      environment: result.environment, implementations: result.implementations };
    const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Implementation security evaluation</title>
      <style>body{font:16px system-ui;margin:2rem auto;padding:1rem;max-width:75rem}table{border-collapse:collapse}td,th{padding:.5rem;border:1px solid #aaa}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>
      <h1>${escapeHtml(experiment.name)}</h1><p>${escapeHtml(experiment.description)}</p><p>${escapeHtml(result.startedAt)} to ${escapeHtml(result.finishedAt)}</p>
      <p>Evidence applies to the synthetic test workloads and recorded environment. Timing screens cannot prove constant-time execution.</p>
      <h2>Security findings</h2>${htmlTable(['Implementation', 'Version', 'Test', 'Evaluator version', 'Status', 'Outcome', 'Reference'], rows)}
      <h2>Evidence and limitations</h2>${detail}<h2>Configuration, environment and provenance</h2><pre>${escapeHtml(JSON.stringify(provenance, null, 2))}</pre></html>`;
    return { filename: `${base}-report.html`, contentType: 'text/html; charset=utf-8', body };
  }
  if (format === 'aggregates.csv' || format === 'baseline.csv' || format === 'profiling.csv') {
    const [header, rows] = format === 'aggregates.csv' ? [aggregateColumns, aggregateRows(result)]
      : format === 'baseline.csv' ? [baselineColumns, baselineRows(result)] : [profileColumns, profileRows(result)];
    if (!rows.length) throw new CryptoError(409, 'CRYPTO_EXPORT_UNAVAILABLE', 'This result does not contain measurements for the requested export.');
    return { filename: `${base}-${format}`, contentType: 'text/csv; charset=utf-8',
      body: csv([header, ...rows]) };
  }
  if (format === 'summary.csv') {
    const rows: unknown[][] = [['implementationId', 'operation', 'messageBytes', 'repetition', 'count', 'meanNs', 'medianNs', 'stddevNs', 'p95Ns', 'cpuMeanNs', 'operationsPerSecond', 'peakMemoryBytes', 'successCount', 'failureCount']];
    if (result.schemaVersion >= 2) rows[0].push('processId', 'executionOrder', 'warmupCount', 'baselineRssBytes', 'incrementalPeakRssBytes', 'madNs', 'cv', 'methodologyVersion');
    if (result.schemaVersion === 3) rows[0].push('measurementMode');
    for (const r of result.operationResults) {
      const row: unknown[] = [r.implementationId, r.operation, r.messageBytes, r.repetition, r.statistics.count, r.statistics.mean, r.statistics.median, r.statistics.stddev, r.statistics.p95, r.cpuStatistics.mean, r.operationsPerSecond, r.peakMemoryBytes, r.successCount, r.failureCount];
      if (result.schemaVersion >= 2) row.push(r.processId, r.executionOrder, r.warmupCount, r.baselineRssBytes, r.incrementalPeakRssBytes, r.statistics.medianAbsoluteDeviation, r.statistics.coefficientOfVariation, result.methodologyVersion);
      if (result.schemaVersion === 3) row.push(r.profiling?.mode);
      rows.push(row);
    }
    return { filename: `${base}-summary.csv`, contentType: 'text/csv; charset=utf-8', body: csv(rows) };
  }
  if (format === 'raw.csv') {
    const rows: unknown[][] = [['implementationId', 'operation', 'messageBytes', 'repetition', 'sampleIndex', 'wallTimeNs', 'cpuTimeNs']];
    if (result.schemaVersion >= 2) rows[0].push('processId', 'executionOrder');
    if (result.schemaVersion === 3) rows[0].push('measurementMode');
    for (const r of result.operationResults) r.samplesNs.forEach((sample, index) => rows.push([
      r.implementationId, r.operation, r.messageBytes, r.repetition, index, sample, r.cpuSamplesNs[index] ?? null,
      ...(result.schemaVersion >= 2 ? [r.processId, r.executionOrder] : []),
      ...(result.schemaVersion === 3 ? [r.profiling?.mode] : []),
    ]));
    return { filename: `${base}-raw.csv`, contentType: 'text/csv; charset=utf-8', body: csv(rows) };
  }
  if (format === 'report.html') {
    const rows = result.operationResults.map(r => `<tr>${[r.implementationId, r.operation, r.messageBytes ?? 'N/A', r.repetition, r.statistics.median, r.statistics.p95, r.successCount, r.failureCount].map(v => `<td>${escapeHtml(v)}</td>`).join('')}</tr>`).join('');
    const findings = [...result.correctnessResults, ...result.securityFindings].map(f => `<article><h3>${escapeHtml(f.test)} — ${escapeHtml(f.status)}</h3><pre>${escapeHtml(JSON.stringify(f, null, 2))}</pre></article>`).join('');
    const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width"><title>Cryptography research report</title><style>body{font:16px system-ui;max-width:1100px;margin:40px auto;padding:20px}table{border-collapse:collapse;width:100%}td,th{padding:8px;border:1px solid #aaa;text-align:left}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style></head><body><h1>${escapeHtml(experiment.name)}</h1><p>${escapeHtml(experiment.description)}</p><p>Engine ${escapeHtml(result.engineVersion)} · ${escapeHtml(result.startedAt)} to ${escapeHtml(result.finishedAt)}</p><p>Binding-level sequential measurements. Synthetic input seed does not seed cryptographic randomness. Measurements depend on hardware, runtime, workload and implementation. Timing observations do not establish constant-time behavior or cryptographic security. Within-process samples are not independent experiments; confidence intervals require qualification.</p><table><thead><tr>${['Implementation', 'Operation', 'Message bytes', 'Repetition', 'Median ns', 'P95 ns', 'Successes', 'Failures'].map(v => `<th>${v}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table><h2>Correctness and security findings</h2>${findings}<h2>Immutable configuration</h2><pre>${escapeHtml(JSON.stringify(result.configuration, null, 2))}</pre><h2>Environment and adapter provenance</h2><pre>${escapeHtml(JSON.stringify({ environment: result.environment, implementations: result.implementations }, null, 2))}</pre></body></html>`;
    const analysis = `<h2>Process memory</h2><p>Historical high-water RSS includes setup and warmups. An unavailable incremental value means post-setup growth could not be resolved.</p>${
      htmlTable(['Implementation', 'Operation', 'Input bytes', 'Repetition', 'PID', 'Order', 'Baseline RSS bytes', 'Peak RSS bytes', 'Incremental peak RSS bytes'],
        result.operationResults.map(r => [r.implementationId, r.operation, r.messageBytes, r.repetition, r.processId, r.executionOrder, r.baselineRssBytes, r.peakMemoryBytes, r.incrementalPeakRssBytes]))
    }<h2>Between-process statistics</h2>${htmlTable(aggregateColumns, aggregateRows(result))}<h2>Matched baseline comparisons</h2><p>Ratios are candidate divided by baseline. Security targets may differ.</p>${htmlTable(baselineColumns, baselineRows(result))}`;
    const profiling = result.profiling ? `<h2>Profiling</h2><p>Mode: ${escapeHtml(result.profiling.configuration.mode)}. Non-standard timings are diagnostic.</p>${htmlTable(profileColumns, profileRows(result))}` : '';
    return { filename: `${base}-report.html`, contentType: 'text/html; charset=utf-8',
      body: body.replace('</body>', () => `${analysis}${profiling}</body>`) };
  }
  throw new CryptoError(400, 'CRYPTO_EXPORT_FORMAT', 'Unsupported export format.');
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  return JSON.stringify(value);
}
export function compareResults(items: { experiment: Experiment; result: Result }[], baselineExperimentId?: string) {
  const warnings = new Set<string>();
  const evidenceWarnings = new Set<string>();
  const baseline = items.find(i => i.experiment.id === baselineExperimentId) ?? items[0];
  for (const item of items) {
    const a = baseline.result, b = item.result;
    if (baseline.experiment.experimentType !== item.experiment.experimentType) warnings.add('Experiment types differ.');
    const category = (r: Result) => [...new Set(r.implementations.map(i => i.category))].sort();
    if (a.protocolResult && b.protocolResult && a.configuration.protocol && b.configuration.protocol) {
      const { groups: _ag, baseline: _ab, ...left } = a.configuration.protocol;
      const { groups: _bg, baseline: _bb, ...right } = b.configuration.protocol;
      if (stable(left) !== stable(right) || a.configuration.repetitions !== b.configuration.repetitions
          || a.configuration.warmup !== b.configuration.warmup) warnings.add('Protocol workload, authentication, or network settings differ.');
      if (a.engineVersion !== b.engineVersion || a.methodologyVersion !== b.methodologyVersion || a.protocolResult.provider !== b.protocolResult.provider
          || a.protocolResult.adapterVersion !== b.protocolResult.adapterVersion) warnings.add('Protocol provider or methodology differs.');
      if (stable(comparableEnvironment(a.environment)) !== stable(comparableEnvironment(b.environment))) warnings.add('Recorded environments differ.');
      continue;
    }
    if (a.securityEvaluation && b.securityEvaluation) {
      if (a.engineVersion !== b.engineVersion || a.methodologyVersion !== b.methodologyVersion) warnings.add('Security methodologies differ.');
      const shape = (r: Result) => r.securityEvaluation?.findings.map(f => [f.evaluator, f.version, f.check ?? '', f.category, ...new Set(f.trials.map(t => t.classes ?? ''))].join('|')).sort();
      if (stable(shape(a)) !== stable(shape(b))) warnings.add('Evaluator versions, primitive categories, or input classifications differ.');
      const { implementationIds: _a, ...configA } = a.configuration;
      const { implementationIds: _b, ...configB } = b.configuration;
      if (stable(configA) !== stable(configB)) warnings.add('Security workload configuration differs.');
      if (stable(comparableEnvironment(a.environment)) !== stable(comparableEnvironment(b.environment))) warnings.add('Recorded environments differ.');
      continue;
    }
    if (stable(category(a)) !== stable(category(b))) warnings.add('Algorithm categories differ; cross-category performance is not comparable.');
    for (const key of ['operations', 'warmup', 'iterations', 'repetitions', 'messageSizes', 'randomizeOrder', 'inputSeed', 'timeoutSeconds'] as const) {
      if (stable(a.configuration[key]) !== stable(b.configuration[key])) warnings.add(`Workload configuration differs: ${key}.`);
    }
    if (a.engineVersion !== b.engineVersion) warnings.add('Execution engine versions differ.');
    if (a.schemaVersion !== b.schemaVersion || a.methodologyVersion !== b.methodologyVersion) warnings.add('Benchmark methodologies differ.');
    if (stable(a.profiling?.configuration) !== stable(b.profiling?.configuration)) warnings.add('Profiling modes, counter targets or affinity settings differ.');
    if (stable(a.profiling?.capabilities) !== stable(b.profiling?.capabilities)) warnings.add('Profiler availability or versions differ.');
    if (stable(comparableEnvironment(a.environment)) !== stable(comparableEnvironment(b.environment))) warnings.add('Recorded environments differ; hardware, runtime and measurement scope must match.');
    const provenance = (r: Result) => r.implementations.map(i => ({ id: i.id, parameterSet: i.parameterSet, securityClaim: i.securityClaim, library: i.library, libraryVersion: i.libraryVersion, sourceRevision: i.sourceRevision, optimization: i.optimization, manifest: i.manifest, workerTarget: i.workerTarget })).sort((x, y) => x.id.localeCompare(y.id));
    if (stable(provenance(a)) !== stable(provenance(b))) evidenceWarnings.add('Implementation provenance or security parameters differ; no equivalent-security or universal-winner claim is justified.');
    if (b.operationResults.some(r => r.failureCount > 0) || [...b.correctnessResults, ...b.securityFindings].some(f => f.status === 'FAIL' || f.status === 'POTENTIAL ISSUE')) evidenceWarnings.add('Failures or potential issues are present; review correctness and security findings before comparing performance.');
  }
  const workloadMatched = warnings.size === 0;
  const comparable = workloadMatched && evidenceWarnings.size === 0;
  for (const warning of evidenceWarnings) warnings.add(warning);
  if (items.some(item => item.result.protocolResult)) warnings.add('Loopback timings and TCP payload counters apply to the recorded local workload.');
  else if (items.some(item => item.result.securityEvaluation)) warnings.add('Compare the scope and evidence of like tests. Findings do not establish equivalent cryptographic security.');
  else warnings.add('Binding-level timings do not prove cryptographic security or constant-time behavior. Within-process confidence intervals do not substitute for independent runs.');
  return { items, comparable, workloadMatched, warnings: [...warnings] };
}

export function comparableEnvironment(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparableEnvironment);
  if (!value || typeof value !== 'object') return value;
  const volatile = /^(timestamp|capturedAt|recordedAt|startedAt|finishedAt|workerId|processId|pid|jobId|runId)$/i;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !volatile.test(key)).map(([key, item]) => [key, comparableEnvironment(item)]));
}
