import { describe, expect, it } from 'vitest';
import { configuration, createInput, resultInput } from '../validation.js';

const base = {
  implementationIds: ['cryptography-ed25519'], operations: ['keygen'], messageSizes: [], warmup: 8,
  iterations: 1, repetitions: 2, randomizeOrder: true, inputSeed: 4, timeoutSeconds: 30,
  evaluation: { tests: ['memory-safety'], samplesPerClass: 64, robustnessCases: 8, environment: 'local-reviewed-worker' },
};
const result = {
  schemaVersion: 4, methodologyVersion: 'implementation-security-v1', engineVersion: '4.0.0',
  startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:01Z',
  environment: {}, configuration: base, operationResults: [], correctnessResults: [], securityFindings: [],
  implementations: [{ id: 'cryptography-ed25519', category: 'signature', libraryVersion: 'fixture' }],
  securityEvaluation: { findings: [{ evaluator: 'memory-safety', version: '1.0.0', category: 'signature',
    implementationId: 'cryptography-ed25519', implementationVersion: 'fixture', methodology: 'Native',
    status: 'NOT SUPPORTED', expected: 'Dedicated build', observed: 'Unavailable', reference: 'Public reference',
    limitations: 'Unsupported fixture', trials: [] }] },
};

describe('version 4 security result contract', () => {
  it('accepts explicit unsupported evidence and keeps it out of performance rows', () => {
    expect(resultInput(result, configuration(base)).securityEvaluation).toEqual(result.securityEvaluation);
    expect(() => resultInput({ ...result, operationResults: [{}] }, configuration(base))).toThrow();
  });

  it('rejects forged native evidence and an altered implementation version', () => {
    const finding = result.securityEvaluation.findings[0];
    for (const change of [{ status: 'PASS' }, { implementationVersion: 'different' }, { trials: [{ repetition: 1, outcome: 'completed' }] }]) {
      expect(() => resultInput({ ...result, securityEvaluation: { findings: [{ ...finding, ...change }] } },
        configuration(base))).toThrow('invalid result');
    }
  });

  it('requires a security job and rejects invalid evaluators or sampling budgets', () => {
    expect(() => createInput({ experimentType: 'benchmark', configuration: base, name: 'invalid' })).toThrow();
    expect(() => configuration({ ...base, evaluation: { ...base.evaluation, tests: ['timing'], samplesPerClass: 2001 } })).toThrow();
    expect(() => configuration({ ...base, repetitions: 1, evaluation: { ...base.evaluation, tests: ['timing'] } })).toThrow();
    expect(() => configuration({ ...base, evaluation: { ...base.evaluation, tests: ['memory-safety', 'memory-safety'] } })).toThrow();
  });
});
