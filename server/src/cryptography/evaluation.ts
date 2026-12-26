import type { Configuration, EvaluationID, Implementation } from './types.js';
import { exact, invalid, record, textValue } from './validation.js';

export const evaluationIds: readonly EvaluationID[] = ['conformance', 'timing', 'memory-safety', 'robustness', 'secret-handling', 'hardware-security'];
const statuses = ['PASS', 'FAIL', 'POTENTIAL ISSUE', 'INCONCLUSIVE', 'NOT SUPPORTED', 'NOT RUN', 'NO SIGNIFICANT EVIDENCE DETECTED'];
const outcomes = ['completed', 'timeout', 'unexpected-exception', 'process-exit'];
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function evaluatorCapabilities(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > evaluationIds.length) invalid();
  const seen = new Set();
  return value.map(raw => {
    const v = record(raw);
    exact(v, ['id', 'title', 'version', 'supported', 'requirement', 'limitations', 'categories', 'implementationTypes']);
    if (!evaluationIds.includes(v.id as EvaluationID) || seen.has(v.id) || typeof v.supported !== 'boolean') invalid();
    seen.add(v.id);
    for (const key of ['title', 'version', 'requirement', 'limitations']) textValue(v[key], 1000);
    for (const key of ['categories', 'implementationTypes']) {
      const list = v[key]; if (!Array.isArray(list) || list.length > 8) invalid();
      list.forEach(item => textValue(item, 100));
    }
    return v;
  });
}

function timingSeries(value: unknown, count: number) {
  const v = record(value);
  if (!Array.isArray(v.raw) || v.raw.length !== 2 * count) invalid();
  let fixed = 0;
  for (const row of v.raw) {
    if (!Array.isArray(row) || row.length !== 2 || ![0, 1].includes(row[0]) || !Number.isSafeInteger(row[1]) || row[1] < 0) invalid();
    if (row[0] === 0) fixed++;
  }
  if (fixed !== count) invalid();
  const stat = record(v.statistics);
  if (!finite(stat.differenceNs)) invalid();
  for (const key of ['t', 'degreesOfFreedom', 'cohenD']) if (stat[key] !== null && !finite(stat[key])) invalid();
  const ci = stat.confidenceInterval95Ns;
  if (ci !== null && (!Array.isArray(ci) || ci.length !== 2 || !finite(ci[0]) || !finite(ci[1]) || ci[0] > ci[1])) invalid();
}

export function validateEvaluationResult(value: unknown, config: Configuration, implementations: Implementation[]) {
  const evaluation = config.evaluation;
  if (!evaluation) invalid();
  const { findings } = record(value);
  if (!Array.isArray(findings) || findings.length !== implementations.length * (evaluation.tests.length + Number(evaluation.tests.includes('secret-handling')))) invalid();
  const seen = new Set();
  for (const row of findings) {
    const f = record(row), id = f.evaluator as EvaluationID;
    exact(f, ['evaluator', 'version', 'category', 'check', 'implementationId', 'implementationVersion', 'status', 'expected',
      'observed', 'reference', 'methodology', 'limitations', 'trials']);
    const item = implementations.find(implementation => implementation.id === f.implementationId);
    if (!item || f.category !== item.category || f.implementationVersion !== (item.manifest?.version ?? item.libraryVersion)
        || !evaluation.tests.includes(id) || !statuses.includes(f.status as string)) invalid();
    if (f.check !== undefined && (f.check !== 'native-zeroization' || id !== 'secret-handling')) invalid();
    const key = JSON.stringify([item.id, id, f.check]);
    if (seen.has(key)) invalid();
    seen.add(key);
    for (const field of ['version', 'expected', 'observed', 'reference', 'methodology', 'limitations']) textValue(f[field], 4000);
    const unsupported = f.check || id === 'memory-safety' || id === 'hardware-security';
    const repetitions = id === 'timing' || id === 'robustness' ? config.repetitions : 1;
    if (!Array.isArray(f.trials) || f.trials.length !== (unsupported ? 0 : repetitions) || (unsupported && f.status !== 'NOT SUPPORTED')) invalid();
    f.trials.forEach((value, index) => {
      const trial = record(value);
      if (trial.repetition !== index + 1 || !outcomes.includes(trial.outcome as string)) invalid();
      if (trial.outcome !== 'completed') { exact(trial, ['repetition', 'outcome']); return; }
      if (!Number.isSafeInteger(trial.processId) || (trial.processId as number) <= 0) invalid();
      if (id === 'timing') {
        exact(trial, ['repetition', 'outcome', 'processId', 'operation', 'classes', 'seed', 'raw', 'statistics', 'controls']);
        textValue(trial.operation, 200); textValue(trial.classes, 1000);
        if (!Number.isSafeInteger(trial.seed)) invalid();
        const controls = record(trial.controls);
        exact(controls, ['positive', 'negative']);
        for (const series of [trial, controls.positive, controls.negative]) timingSeries(series, evaluation.samplesPerClass);
      } else if (id === 'robustness') {
        exact(trial, ['repetition', 'outcome', 'processId', 'seed', 'cases']);
        if (!Number.isSafeInteger(trial.seed) || !Array.isArray(trial.cases) || trial.cases.length !== evaluation.robustnessCases) invalid();
        trial.cases.forEach((row, i) => {
          const data = record(row);
          exact(data, ['case', 'mutation', 'outcome', 'inputBytes', 'syntheticInputHex', 'publicInputSha256']);
          if (data.case !== i + 1 || !['empty', 'truncated', 'extended', 'random', 'text', 'null', 'invalid-peer-type', 'changed'].includes(data.mutation as string)
              || !['expected-rejection', 'unexpected-return', 'unexpected-exception'].includes(data.outcome as string)
              || (data.inputBytes !== null && (!Number.isSafeInteger(data.inputBytes) || (data.inputBytes as number) < 0 || (data.inputBytes as number) > 65536))
              || (data.syntheticInputHex !== null && (data.mutation !== 'random' || typeof data.syntheticInputHex !== 'string' || !/^(?:[0-9a-f]{2}){1,64}$/.test(data.syntheticInputHex)))
              || (data.publicInputSha256 !== null && (typeof data.publicInputSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(data.publicInputSha256)))) invalid();
        });
      } else if (id === 'conformance') {
        exact(trial, ['repetition', 'outcome', 'processId', 'checks']);
        if (!Array.isArray(trial.checks) || !trial.checks.length || trial.checks.length > 128) invalid();
        for (const row of trial.checks) {
          const check = record(row);
          exact(check, ['test', 'implementationId', 'status', 'methodology', 'expected', 'observed', 'evidence', 'limitations', 'reference']);
          if (check.implementationId !== item.id || !statuses.includes(check.status as string)) invalid();
          for (const field of ['test', 'methodology', 'expected', 'observed', 'evidence', 'limitations', 'reference']) textValue(check[field], 4000);
        }
      } else exact(trial, ['repetition', 'outcome', 'processId']);
    });
  }
}
