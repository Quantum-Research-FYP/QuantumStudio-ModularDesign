import type { Capabilities, Category, Configuration, Experiment, Implementation, OperationResult, Result, Status } from './types';

export const categories: { id: Category; label: string }[] = [
  { id: 'kem', label: 'Key encapsulation' }, { id: 'signature', label: 'Digital signatures' },
  { id: 'key-agreement', label: 'Key agreement' }, { id: 'aead', label: 'Authenticated encryption' },
  { id: 'hash', label: 'Hash functions' }, { id: 'password-hash', label: 'Password hashing' },
];
export const terminal = (status: Status) => ['completed', 'failed', 'cancelled'].includes(status);
export const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
export const number = (value: number | null | undefined, digits = 2) => finite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: digits }) : 'Not measured';
export function duration(ns: number | null | undefined) {
  if (!finite(ns)) return 'Not measured';
  if (Math.abs(ns) < 1e3) return `${number(ns)} ns`;
  if (Math.abs(ns) < 1e6) return `${number(ns / 1e3)} µs`;
  return `${number(ns / 1e6)} ms`;
}
export function bytes(value: number | null | undefined) {
  if (!finite(value)) return 'Not measured';
  if (Math.abs(value) < 1024) return `${number(value)} B`;
  if (Math.abs(value) < 1024 ** 2) return `${number(value / 1024)} KiB`;
  return `${number(value / 1024 ** 2)} MiB`;
}
export const date = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '—';
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed. Please retry.';
export function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function commonOperations(items: Implementation[]) {
  if (!items.length || new Set(items.map(item => item.category)).size !== 1) return [];
  return items[0].operations.filter(operation => items.every(item => item.operations.includes(operation)));
}
export const hasMessageDimension = (category?: Category) => !!category && !['kem', 'key-agreement'].includes(category);
export function parseSizes(input: string): number[] {
  if (!input.trim()) return [];
  return input.split(',').map(value => value.trim() ? Number(value.trim()) : NaN);
}
export function caseCount(config: Configuration, category?: Category) {
  const sizes = Math.max(1, config.messageSizes.length);
  return config.implementationIds.length * config.repetitions * config.operations.reduce((total, operation) =>
    total + (hasMessageDimension(category) && !(category === 'signature' && !['sign', 'verify'].includes(operation)) ? sizes : 1), 0);
}
export function validateConfiguration(config: Configuration, catalog: Implementation[], caps: Capabilities): string[] {
  const errors: string[] = [];
  if (config.profiling?.cpu !== undefined && !caps.cpuAffinity?.includes(config.profiling.cpu)) errors.push('The selected logical CPU is unavailable to this worker.');
  if (config.profiling?.mode === 'hardware') {
    const group = config.profiling.hardwareTarget === 'energy' ? 'energy' : 'cpu-architecture';
    if (!config.profiling.hardwareTarget || !caps.metrics.some(m => m.group === group && m.supported)) errors.push('The selected hardware profiling target is unavailable to this worker.');
  }
  if (config.profiling?.mode === 'memory' && !caps.metrics.some(m => m.group === 'memory' && m.supported)) errors.push('Detailed memory profiling is unavailable to this worker.');
  const selected = catalog.filter(item => config.implementationIds.includes(item.id));
  if (!selected.length) errors.push('Select at least one installed implementation.');
  if (selected.length !== config.implementationIds.length) errors.push('An implementation is missing from the current registry or selected twice.');
  if (selected.some(item => !item.available)) errors.push('Every selected implementation must be available.');
  if (new Set(selected.map(item => item.category)).size > 1) errors.push('Implementations must share a category.');
  const supported = commonOperations(selected);
  if (!config.operations.length || config.operations.some(op => !supported.includes(op))) errors.push('Select operations supported by every implementation.');
  if (new Set(config.operations).size !== config.operations.length) errors.push('Operations must be unique.');
  if (config.baselineImplementationId && !config.implementationIds.includes(config.baselineImplementationId)) errors.push('The baseline must be a selected implementation.');
  const bounds: [string, number, number, number][] = [
    ['Iterations', config.iterations, 1, caps.limits.maxIterations],
    ['Warmup', config.warmup, 0, Math.min(1000, caps.limits.maxIterations)],
    ['Repetitions', config.repetitions, 1, caps.limits.maxRepetitions],
    ['Timeout', config.timeoutSeconds, 1, caps.limits.timeoutSeconds],
    ['Input seed', config.inputSeed, 0, 2147483647],
  ];
  bounds.forEach(([label, value, min, max]) => {
    if (!Number.isSafeInteger(value) || value < min || value > max) errors.push(`${label} must be an integer from ${min} to ${max}.`);
  });
  if (config.implementationIds.length > 8) errors.push('Select at most eight implementations.');
  if (config.operations.length > 8) errors.push('Select at most eight operations.');
  if (config.messageSizes.length > 8) errors.push('Select at most eight message sizes.');
  if (hasMessageDimension(selected[0]?.category)) {
    if (!config.messageSizes.length || config.messageSizes.some(n => !Number.isSafeInteger(n) || n < 0 || n > 1048576)) errors.push('Message sizes must be integers from 0 to 1,048,576 bytes (browser safety limit).');
    if (new Set(config.messageSizes).size !== config.messageSizes.length) errors.push('Message sizes must be unique.');
  } else if (config.messageSizes.length) errors.push('This category has no message-size dimension.');
  if (caseCount(config, selected[0]?.category) > caps.limits.maxCases) errors.push(`Configuration exceeds the server limit of ${caps.limits.maxCases} cases.`);
  if (caseCount(config, selected[0]?.category) * (config.iterations + config.warmup) > (caps.limits.maxSamples ?? 100000)) errors.push('Measured and warmup operations exceed the server sample budget.');
  return errors;
}
export function filterExperiments(items: Experiment[], query: string, status = 'all', sort = 'newest') {
  const search = query.trim().toLowerCase();
  return items.filter(item => (status === 'all' || item.status === status) &&
    `${item.name} ${item.id} ${item.description} ${item.experimentType} ${item.configuration.implementationIds.join(' ')} ${item.configuration.protocol?.groups.join(' ') ?? ''}`.toLowerCase().includes(search))
    .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : sort === 'status' ? a.status.localeCompare(b.status) :
      (sort === 'oldest' ? 1 : -1) * (Date.parse(a.createdAt) - Date.parse(b.createdAt)));
}
export function filterImplementations(items: Implementation[], query: string, category = 'all', availability = 'all') {
  const search = query.trim().toLowerCase();
  return items.filter(item => (category === 'all' || item.category === category) &&
    (availability === 'all' || item.available === (availability === 'available')) &&
    `${item.name} ${item.algorithmId} ${item.family} ${item.parameterSet} ${item.library} ${item.language}`.toLowerCase().includes(search));
}
const normalized = (items: unknown[]) => JSON.stringify([...items].sort());
/** Discard run identity and collection time, while keeping hardware/runtime/scope evidence. */
export function comparableEnvironment(environment: Record<string, unknown>): string {
  const volatile = /^(timestamp|capturedat|collectedat|recordedat|createdat|updatedat|startedat|finishedat|pid|ppid|processid|workerid|jobid|runid|uptime|elapsedseconds)$/;
  function stable(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !volatile.test(key.replace(/[_-]/g, '').toLowerCase())).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, stable(child)]));
    return value;
  }
  return JSON.stringify(stable(environment));
}
export function comparisonWarnings(results: Result[]) {
  if (results.length < 2) return ['Select at least two experiments with retained results.'];
  const warnings: string[] = [];
  const first = results[0];
  if (results.some(r => normalized([...new Set(r.implementations.map(i => i.category))]) !== normalized([...new Set(first.implementations.map(i => i.category))]))) warnings.push('Implementation categories differ.');
  if (results.some(r => normalized(r.configuration.operations) !== normalized(first.configuration.operations))) warnings.push('Measured operations differ. Compare matching operations only.');
  if (results.some(r => normalized(r.configuration.messageSizes) !== normalized(first.configuration.messageSizes))) warnings.push('Input sizes differ. Compare matching input sizes only.');
  if (results.some(r => ['iterations', 'warmup', 'repetitions', 'randomizeOrder', 'inputSeed'].some(key => r.configuration[key as keyof Configuration] !== first.configuration[key as keyof Configuration]))) warnings.push('Sampling configuration or input seed differs.');
  if (results.some(r => comparableEnvironment(r.environment) !== comparableEnvironment(first.environment))) warnings.push('Environment hardware, OS, architecture, runtime, libraries, scope, or affinity differ. Volatile timestamps and process/worker IDs are excluded.');
  if (results.some(r => r.engineVersion !== first.engineVersion)) warnings.push('Engine versions differ.');
  for (const result of results.slice(1)) {
    if (result.implementations.some(item => {
      const previous = first.implementations.find(other => other.id === item.id);
      return previous && ['libraryVersion', 'sourceRevision', 'optimization', 'parameterSet'].some(key => item[key as keyof Implementation] !== previous[key as keyof Implementation]);
    })) { warnings.push('A shared implementation has different version, revision, optimization, or parameters.'); break; }
  }
  return warnings;
}
export function histogram(samples: number[], bins = 12) {
  const values = samples.filter(n => finite(n) && n >= 0);
  if (!values.length) return [];
  let min = Infinity; let max = -Infinity;
  for (const value of values) { min = Math.min(min, value); max = Math.max(max, value); }
  const count = min === max ? 1 : Math.max(1, Math.min(50, Math.floor(bins) || 1));
  const width = (max - min) / count;
  const rows = Array.from({ length: count }, (_, i) => ({ lower: min + i * width, upper: i === count - 1 ? max : min + (i + 1) * width, count: 0 }));
  values.forEach(value => rows[width ? Math.min(count - 1, Math.floor((value - min) / width)) : 0].count++);
  return rows;
}
export const caseLabel = (row: OperationResult) =>
  [row.implementationId, row.operation, row.messageBytes == null ? '' : `${row.messageBytes} B`, `repeat ${row.repetition}`].filter(Boolean).join(' · ');
