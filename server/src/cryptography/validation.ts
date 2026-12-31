import { protocolConfig, validateProtocolResult } from './protocol.js';
import { BSON } from 'mongodb';
import { evaluationIds, validateEvaluationResult } from './evaluation.js';
import { cryptoConfig, CryptoError } from './config.js';
import type { Configuration, EvaluationID, Implementation, MeasurementState, Profiling, Registration, Result } from './types.js';

export function invalid(message = 'Invalid request.'): never {
  throw new CryptoError(400, 'CRYPTO_INVALID_INPUT', message);
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
export function exact(value: Record<string, unknown>, keys: readonly string[]) {
  if (Object.keys(value).some(key => !keys.includes(key))) invalid('Unknown input field.');
}
export function textValue(value: unknown, max = 200, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()) || [...value].some(char => char.charCodeAt(0) < 32 && !'\t\n\r'.includes(char))) invalid();
  return value.trim();
}
function number(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid('Numeric input exceeds supported limits.');
  return value;
}
function strings(value: unknown, max = 16): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) invalid();
  const result = value.map(v => textValue(v, 100));
  if (new Set(result).size !== result.length) invalid('Duplicate selections are not allowed.');
  return result;
}
export function configuration(value: unknown): Configuration {
  const v = record(value), limits = cryptoConfig();
  exact(v, ['implementationIds', 'baselineImplementationId', 'operations', 'warmup', 'iterations', 'repetitions', 'messageSizes', 'randomizeOrder', 'inputSeed', 'timeoutSeconds', 'profiling', 'evaluation', 'protocol']);
  const tls = v.protocol !== undefined && record(v.protocol).kind === 'tls';
  const implementationIds = tls && Array.isArray(v.implementationIds) && !v.implementationIds.length ? [] : strings(v.implementationIds, 8);
  const operations = tls && Array.isArray(v.operations) && !v.operations.length ? [] : strings(v.operations, 8);
  if (!Array.isArray(v.messageSizes) || v.messageSizes.length > 8) invalid('At most eight message sizes are allowed.');
  const messageSizes = v.messageSizes.map(size => number(size, 0, 1048576));
  if (new Set(messageSizes).size !== messageSizes.length) invalid('Duplicate message sizes.');
  if (typeof v.randomizeOrder !== 'boolean') invalid();
  const result: Configuration = {
    implementationIds, operations, messageSizes, randomizeOrder: v.randomizeOrder,
    warmup: number(v.warmup, 0, 1000), iterations: number(v.iterations, 1, limits.maxIterations),
    repetitions: number(v.repetitions, 1, limits.maxRepetitions), inputSeed: number(v.inputSeed, 0, 2147483647),
    timeoutSeconds: number(v.timeoutSeconds, 1, limits.timeoutSeconds),
  };
  if (v.baselineImplementationId !== undefined) {
    result.baselineImplementationId = textValue(v.baselineImplementationId, 100);
    if (!implementationIds.includes(result.baselineImplementationId)) invalid('Baseline must be selected.');
  }
  if (v.profiling !== undefined) result.profiling = profiling(v.profiling);
  if (v.protocol !== undefined) {
    if (v.evaluation !== undefined) invalid('Choose one experiment domain.');
    result.protocol = protocolConfig(v.protocol, result, limits.maxCases);
    return result;
  }
  if (v.evaluation !== undefined) {
    const e = record(v.evaluation); exact(e, ['tests', 'samplesPerClass', 'robustnessCases', 'environment']);
    const tests = strings(e.tests, 6) as EvaluationID[];
    if (tests.some(id => !evaluationIds.includes(id)) || e.environment !== 'local-reviewed-worker'
        || result.profiling || result.baselineImplementationId || !result.randomizeOrder || operations.length !== 1
        || operations[0] !== 'keygen' || messageSizes.length || result.iterations !== 1 || result.repetitions > 5
        || (tests.includes('timing') && result.repetitions < 2)) invalid('Invalid dedicated security evaluation configuration.');
    result.evaluation = { tests, samplesPerClass: number(e.samplesPerClass, 64, 2000),
      robustnessCases: number(e.robustnessCases, 8, 128), environment: e.environment };
    const repetitions = result.repetitions;
    const cases = implementationIds.length * tests.reduce((sum, id) => sum + (['timing', 'robustness'].includes(id) ? repetitions : 1), 0);
    const samples = implementationIds.length * repetitions *
      ((tests.includes('timing') ? 6 * result.evaluation.samplesPerClass + 3 * result.warmup : 0)
        + (tests.includes('robustness') ? result.evaluation.robustnessCases : 0));
    if (cases > limits.maxCases || samples > Math.min(limits.maxSamples, 60000)) invalid('Security evaluation exceeds its case or sample budget.');
    return result;
  }
  const cases = implementationIds.length * result.repetitions * operations.reduce((sum, operation) => sum + (operation === 'keygen' ? 1 : Math.max(1, messageSizes.length)), 0);
  if (cases > limits.maxCases || cases * (result.warmup + result.iterations) > limits.maxSamples) invalid('Experiment exceeds the case or sample budget.');
  return result;
}
function profiling(value: unknown): Profiling {
  const v = record(value);
  exact(v, ['mode', 'hardwareTarget', 'cpu']);
  if (v.mode !== 'standard' && v.mode !== 'hardware' && v.mode !== 'memory') invalid('Invalid profiling mode.');
  const result: Profiling = { mode: v.mode };
  if (v.mode === 'hardware') {
    if (v.hardwareTarget !== 'counters' && v.hardwareTarget !== 'energy') invalid('Select hardware counters or energy.');
    result.hardwareTarget = v.hardwareTarget;
  } else if (v.hardwareTarget !== undefined) invalid('Hardware targets require hardware profiling mode.');
  if (v.cpu !== undefined) result.cpu = number(v.cpu, 0, 4095);
  return result;
}

export const measurementStates: readonly MeasurementState[] = ['available', 'unsupported-platform', 'unsupported-hardware',
  'permission-denied', 'profiler-not-installed', 'measurement-failed', 'insufficient-resolution', 'not-selected'];
const measurementUnits = ['ns', 'bytes', 'ops/s', 'count', '%', 'Hz', 'ratio', 'count/op', 'J', 'J/op', 'W', 'ops/J'];
const directions = ['higher', 'lower', 'neutral'];
export function createInput(value: unknown) {
  const v = record(value);
  exact(v, ['name', 'description', 'experimentType', 'configuration']);
  if (v.experimentType !== 'benchmark' && v.experimentType !== 'security' && v.experimentType !== 'protocol') invalid('Unsupported experiment type.');
  const config = configuration(v.configuration);
  if (Boolean(config.protocol) !== (v.experimentType === 'protocol')) invalid('Protocol settings require a protocol experiment.');
  if (config.evaluation && v.experimentType !== 'security') invalid('Dedicated evaluations require a security experiment.');
  return { name: textValue(v.name, 200), description: v.description === undefined ? '' : textValue(v.description, 4000, true), experimentType: v.experimentType as 'benchmark' | 'security' | 'protocol', configuration: config };
}
export function checkCatalog(config: Configuration, catalog: Implementation[]): Implementation[] {
  const selected = config.implementationIds.map(id => {
    const item = catalog.find(i => i.id === id);
    if (!item || item.contractVersion !== 1 || !item.available) invalid('An implementation is unavailable or not allowlisted.');
    if (config.operations.some(op => !item.operations.includes(op))) invalid('Every selected implementation must support every selected operation.');
    if (item.managed && (!item.manifest || config.timeoutSeconds > item.manifest.resources.timeoutSeconds)) invalid('Use a timeout within the managed implementation resource declaration.');
    return item;
  });
  if (config.protocol) {
    if (selected.some(item => item.category !== 'kem' && !(item.category === 'key-agreement' && item.protocolWireVersion === 1))) invalid('Adapter has no reviewed wire compatibility.');
    return selected;
  }
  if (config.evaluation) {
    if (selected.some(item => !['kem', 'signature', 'key-agreement'].includes(item.category))) invalid('The adapter category is unavailable for dedicated security evaluations.');
    return selected;
  }
  if (new Set(selected.map(item => item.category)).size !== 1) invalid('Implementations must share a category.');
  const noMessage = ['kem', 'key-agreement'].includes(selected[0].category);
  if (noMessage && config.messageSizes.length !== 0) invalid('KEM and key-agreement experiments have no message dimension; use an empty messageSizes array.');
  if (!noMessage && config.messageSizes.length === 0) invalid('Select at least one message size.');
  return selected;
}
export function registration(value: unknown): Registration {
  const v = record(value);
  const fields = ['implementationId', 'name', 'version', 'description', 'researcher', 'sourceReference', 'license', 'language', 'contractVersion', 'operations', 'sourceRevision'];
  exact(v, fields);
  if (v.contractVersion !== 1) invalid('Unsupported adapter contract.');
  const result = Object.fromEntries(fields.filter(k => k !== 'contractVersion' && k !== 'operations').map(k => [k, textValue(v[k], k === 'description' ? 4000 : 500, k === 'description')]));
  return { ...result, contractVersion: 1, operations: strings(v.operations, 8) } as unknown as Registration;
}
export function validateRegistration(input: Registration, item: Implementation | undefined) {
  const checks = [
    { name: 'allowlist', passed: !!item, message: 'Adapter must already be installed and reviewed in the service catalog.' },
    { name: 'contract', passed: item?.contractVersion === input.contractVersion, message: 'Adapter contract version must match.' },
    { name: 'provenance', passed: !!item && item.sourceRevision === input.sourceRevision && item.sourceReference === input.sourceReference, message: 'Source reference and revision must match the reviewed adapter.' },
    { name: 'operations', passed: !!item && input.operations.every(op => item.operations.includes(op)), message: 'Only implemented operations may be registered.' },
    { name: 'language', passed: item?.language === input.language, message: 'Language must match the reviewed adapter.' },
  ];
  const valid = checks.every(c => c.passed);
  return { valid, executable: valid && item?.available === true, checks };
}

const nonnegative = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const nullableNumber = (x: unknown) => x === null || (typeof x === 'number' && Number.isFinite(x));
function statistics(value: unknown, version: unknown) {
  const stats = record(value);
  for (const field of ['count', 'min', 'max', 'mean', 'median', 'stddev', 'variance', 'q1', 'q3', 'iqr', 'p90', 'p95', 'p99']) {
    if (!nonnegative(stats[field])) invalid();
  }
  const ci = stats.confidenceInterval95;
  if (ci !== null && (!Array.isArray(ci) || ci.length !== 2 || !ci.every(nonnegative) || ci[0] > ci[1])) invalid();
  if (version !== 1 && (!nonnegative(stats.medianAbsoluteDeviation)
    || !(stats.standardError === null || nonnegative(stats.standardError))
    || !(stats.coefficientOfVariation === null || nonnegative(stats.coefficientOfVariation))
    || typeof stats.inferenceStatus !== 'string' || typeof stats.stability !== 'string')) invalid();
}

function caseKey(id: unknown, operation: unknown, size: unknown) {
  return JSON.stringify([id, operation, size]);
}

function validateVersionedCases(v: Record<string, unknown>, expected: Configuration) {
  const advanced = v.schemaVersion === 3;
  if (v.methodologyVersion !== (advanced ? 'case-process-v3' : 'case-process-v2') || !Array.isArray(v.aggregates) || !Array.isArray(v.baselineComparisons)
    || !Array.isArray(v.operationResults) || !Array.isArray(v.implementations)) invalid();
  const expectedCases = new Set<string>();
  for (const i of v.implementations as Implementation[]) {
    for (const operation of expected.operations) {
      const sizes = i.category === 'signature' && ['sign', 'verify'].includes(operation) ? expected.messageSizes : [null];
      for (const size of sizes) expectedCases.add(caseKey(i.id, operation, size));
    }
  }
  const pids = new Set<number>(), orders = new Set<number>(), repetitions = new Set<string>();
  const counts = new Map<string, { successes: number; failures: number }>();
  for (const row of v.operationResults) {
    const r = record(row), key = caseKey(r.implementationId, r.operation, r.messageBytes);
    const { processId, executionOrder, repetition, warmupCount, baselineRssBytes, incrementalPeakRssBytes } = r;
    if (!expectedCases.has(key) || !nonnegative(processId) || !Number.isSafeInteger(processId) || !processId || pids.has(processId)
      || !nonnegative(executionOrder) || !Number.isSafeInteger(executionOrder) || !executionOrder
      || executionOrder > v.operationResults.length || orders.has(executionOrder)
      || !nonnegative(repetition) || !Number.isSafeInteger(repetition) || !repetition || repetition > expected.repetitions
      || repetitions.has(`${key}:${repetition}`) || warmupCount !== expected.warmup
      || !(baselineRssBytes === null || nonnegative(baselineRssBytes))
      || !(incrementalPeakRssBytes === null || (nonnegative(incrementalPeakRssBytes) && nonnegative(baselineRssBytes)
        && nonnegative(r.peakMemoryBytes) && incrementalPeakRssBytes === r.peakMemoryBytes - baselineRssBytes))) invalid();
    pids.add(processId); orders.add(executionOrder); repetitions.add(`${key}:${repetition}`);
    const samples = r.samplesNs as number[], cpu = r.cpuSamplesNs as number[];
    if (!samples.length || cpu.length !== samples.length || r.successCount !== samples.length
      || !nonnegative(r.failureCount) || samples.length + r.failureCount !== expected.iterations
      || record(r.statistics).count !== samples.length || record(r.cpuStatistics).count !== samples.length
      || record(r.statistics).confidenceInterval95 !== null || record(r.cpuStatistics).confidenceInterval95 !== null) invalid();
    const count = counts.get(key) ?? { successes: 0, failures: 0 };
    count.successes += samples.length;
    count.failures += r.failureCount;
    counts.set(key, count);
  }
  if (repetitions.size !== expectedCases.size * expected.repetitions || v.aggregates.length !== expectedCases.size
    || v.baselineComparisons.length > expectedCases.size * 32) invalid();
  const aggregates = new Map<string, Record<string, unknown>>();
  for (const group of v.aggregates) {
    const g = record(group), key = caseKey(g.implementationId, g.operation, g.messageBytes);
    if (!expectedCases.has(key) || aggregates.has(key) || g.repetitions !== expected.repetitions
      || g.successCount !== counts.get(key)?.successes || g.failureCount !== counts.get(key)?.failures) invalid();
    const metrics = record(g.metrics);
    if (Object.keys(metrics).length > 64) invalid();
    for (const entry of Object.values(metrics)) {
      const m = record(entry);
      if (!measurementUnits.includes(String(m.unit)) || !directions.includes(String(m.direction))
        || !nonnegative(m.availableRepetitions) || !Number.isSafeInteger(m.availableRepetitions) || m.availableRepetitions > expected.repetitions
        || (m.statistics === null) !== (m.availableRepetitions < expected.repetitions)) invalid();
      if (m.statistics !== null) {
        statistics(m.statistics, 2);
        if (record(m.statistics).count !== expected.repetitions) invalid();
      }
    }
    aggregates.set(key, metrics);
  }
  const compared = new Set<string>();
  for (const entry of v.baselineComparisons) {
    const c = record(entry), key = caseKey(c.implementationId, c.operation, c.messageBytes);
    if (!expected.baselineImplementationId || c.baselineImplementationId !== expected.baselineImplementationId
      || c.implementationId === c.baselineImplementationId || typeof c.metric !== 'string' || compared.has(`${key}:${c.metric}`)) invalid();
    const item = record(aggregates.get(key)?.[c.metric]);
    const ref = record(aggregates.get(caseKey(c.baselineImplementationId, c.operation, c.messageBytes))?.[c.metric]);
    if (c.unit !== item.unit || c.unit !== ref.unit || c.direction !== item.direction || c.direction !== ref.direction
      || ![c.value, c.baseline, c.absoluteDifference, c.percentDifference, c.ratio].every(nullableNumber)
      || !(c.reason === null || typeof c.reason === 'string')) invalid();
    if (c.reason === null || c.reason === 'zero-baseline') {
      if (!nonnegative(c.value) || !nonnegative(c.baseline)
        || c.value !== record(item.statistics).mean || c.baseline !== record(ref.statistics).mean
        || c.absoluteDifference !== c.value - c.baseline) invalid();
      if (c.reason === 'zero-baseline') {
        if (c.baseline !== 0 || c.ratio !== null || c.percentDifference !== null) invalid();
      } else if (!c.baseline || c.ratio !== c.value / c.baseline
        || c.percentDifference !== (c.ratio - 1) * 100) invalid();
    } else if ([c.value, c.baseline, c.absoluteDifference, c.percentDifference, c.ratio].some(x => x !== null)) invalid();
    compared.add(`${key}:${c.metric}`);
  }
}

function validateProfiles(v: Record<string, unknown>, expected: Configuration) {
  const top = record(v.profiling);
  const current = expected.profiling ?? { mode: 'standard' };
  if (JSON.stringify(profiling(top.configuration)) !== JSON.stringify(current)
    || !Array.isArray(top.capabilities) || top.capabilities.length > 100) invalid();
  const known = new Set<string>();
  for (const capability of top.capabilities) {
    const c = record(capability);
    const id = textValue(c.id, 80);
    if (known.has(id) || !measurementStates.includes(c.status as MeasurementState)
      || c.supported !== (c.status === 'available') || !measurementUnits.includes(String(c.unit))) invalid();
    known.add(id);
  }
  for (const row of v.operationResults as unknown[]) {
    const p = record(record(row).profiling);
    if (p.mode !== current.mode || !nonnegative(p.batchWallNs) || !nonnegative(p.timerControlNs)
      || !Array.isArray(p.collectors) || p.collectors.length > 12) invalid();
    const overhead = record(p.overhead), caseEnvironment = record(p.caseEnvironment);
    for (const name of ['startNs', 'stopNs', 'checkpointNs']) if (!nonnegative(overhead[name])) invalid();
    if (current.cpu !== undefined && (!Array.isArray(caseEnvironment.cpuAffinity) || caseEnvironment.cpuAffinity.length !== 1
      || caseEnvironment.cpuAffinity[0] !== current.cpu)) invalid();
    const ids = new Set<string>(), metrics = new Set<string>();
    for (const entry of p.collectors) {
      const c = record(entry), id = textValue(c.id, 80);
      if (ids.has(id) || !Array.isArray(c.metrics) || c.metrics.length > 64) invalid();
      ids.add(id); textValue(c.version, 40); textValue(c.scope, 1000); record(c.raw);
      for (const item of c.metrics) {
        const m = record(item), metricId = textValue(m.id, 80);
        if (metrics.has(metricId) || !known.has(metricId) || !measurementStates.includes(m.status as MeasurementState)
          || !measurementUnits.includes(String(m.unit)) || !directions.includes(String(m.direction))
          || (m.status === 'available' ? (typeof m.value !== 'number' || !Number.isFinite(m.value)) : m.value !== null)) invalid();
        textValue(m.reason, 1000); metrics.add(metricId);
      }
    }
  }
}

/** Validate the untrusted service envelope before retaining scientific data. */
export function resultInput(value: unknown, expected: Configuration): Result {
  try {
    const v = record(value);
    if (BSON.calculateObjectSize(v) > cryptoConfig().maxResultBytes) throw new CryptoError(502, 'CRYPTO_RESULT_TOO_LARGE', 'Result exceeds the configured persistence limit.');
    if (![1, 2, 3, 4, 5].includes(v.schemaVersion as number) || typeof v.engineVersion !== 'string' || typeof v.startedAt !== 'string' || typeof v.finishedAt !== 'string' || !Number.isFinite(Date.parse(v.startedAt)) || !Number.isFinite(Date.parse(v.finishedAt))) invalid();
    const actual = configuration(v.configuration);
    if (JSON.stringify(actual) !== JSON.stringify(configuration(expected))) invalid('Result configuration does not match the job snapshot.');
    record(v.environment);
    if (!Array.isArray(v.implementations) || v.implementations.length !== expected.implementationIds.length || !expected.implementationIds.every(id => (v.implementations as Implementation[]).some(i => i.id === id))) invalid();
    if (!Array.isArray(v.operationResults) || v.operationResults.length > cryptoConfig().maxCases) invalid();
    if (v.schemaVersion === 5) {
      if (v.operationResults.length || !Array.isArray(v.correctnessResults) || v.correctnessResults.length
        || !Array.isArray(v.securityFindings) || v.securityFindings.length || v.methodologyVersion !== 'loopback-protocol-v1') invalid();
      validateProtocolResult(v.protocolResult, expected);
      return v as unknown as Result;
    }
    if (expected.protocol || v.protocolResult !== undefined) invalid();
    if (v.schemaVersion === 4) {
      if (v.operationResults.length || !Array.isArray(v.correctnessResults) || v.correctnessResults.length
        || !Array.isArray(v.securityFindings) || v.securityFindings.length || v.methodologyVersion !== 'implementation-security-v1') invalid();
      validateEvaluationResult(v.securityEvaluation, expected, v.implementations as Implementation[]);
      return v as unknown as Result;
    }
    if (expected.evaluation || v.securityEvaluation !== undefined) invalid();
    for (const row of v.operationResults) {
      const r = record(row);
      if (!expected.implementationIds.includes(r.implementationId as string) || !expected.operations.includes(r.operation as string)) invalid();
      for (const key of ['samplesNs', 'cpuSamplesNs']) {
        if (!Array.isArray(r[key]) || r[key].length > expected.iterations || r[key].some((x: unknown) => typeof x !== 'number' || !Number.isFinite(x) || x < 0)) invalid();
      }
      for (const key of ['statistics', 'cpuStatistics']) statistics(r[key], v.schemaVersion);
      for (const key of ['operationsPerSecond', 'successCount', 'failureCount', 'repetition']) if (typeof r[key] !== 'number' || !Number.isFinite(r[key]) || (r[key] as number) < 0) invalid();
      if (r.peakMemoryBytes !== null && (typeof r.peakMemoryBytes !== 'number' || !Number.isFinite(r.peakMemoryBytes) || r.peakMemoryBytes < 0)) invalid();
      if (r.messageBytes !== null && !expected.messageSizes.includes(r.messageBytes as number)) invalid();
      for (const size of Object.values(record(r.artifactSizes))) if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) invalid();
    }
    if (v.schemaVersion !== 1) validateVersionedCases(v, expected);
    if (v.schemaVersion === 3) validateProfiles(v, expected);
    for (const key of ['correctnessResults', 'securityFindings']) {
      if (!Array.isArray(v[key]) || v[key].length > 1000) invalid();
      for (const finding of v[key]) {
        const f = record(finding);
        if (!expected.implementationIds.includes(f.implementationId as string) || !['PASS', 'FAIL', 'POTENTIAL ISSUE', 'INCONCLUSIVE', 'NOT SUPPORTED', 'NOT RUN'].includes(f.status as string)) invalid();
        for (const field of ['test', 'methodology', 'expected', 'observed', 'evidence', 'limitations', 'reference']) if (typeof f[field] !== 'string' || (f[field] as string).length > 20000) invalid();
      }
    }
    return v as unknown as Result;
  } catch (error) {
    if (error instanceof CryptoError && error.errorCode === 'CRYPTO_RESULT_TOO_LARGE') throw error;
    throw new CryptoError(502, 'CRYPTO_INVALID_RESULT', 'The execution service returned an invalid result.');
  }
}
