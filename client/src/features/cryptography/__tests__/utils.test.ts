import { describe, expect, it } from 'vitest';
import { caseCount, comparableEnvironment, comparisonWarnings, histogram, validateConfiguration } from '../utils';
import type { Capabilities, Configuration, Implementation, Result } from '../types';

const config: Configuration = { implementationIds: ['signature'], operations: ['keygen', 'sign', 'verify'], warmup: 10, iterations: 100, repetitions: 2, messageSizes: [64, 1024], randomizeOrder: false, inputSeed: 42, timeoutSeconds: 120 };
const implementation: Implementation = { id: 'signature', algorithmId: 'signature', name: 'Signature', category: 'signature', family: 'test', parameterSet: 'test', standardization: 'test', securityClaim: 'test', library: 'test', libraryVersion: '1', language: 'Python', operations: config.operations, available: true, custom: false, sourceReference: 'reviewed', sourceRevision: '1', optimization: 'reference', artifactSizes: {}, contractVersion: 1 };
const caps: Capabilities = { engineVersion: '1', metrics: [], limits: { maxIterations: 10000, maxRepetitions: 10, maxCases: 128, maxSamples: 100000, timeoutSeconds: 120 }, workers: { total: 1, active: 0, available: 1 } };
describe('research configuration and evidence', () => {
  it('counts signature keygen without a message dimension', () => {
    expect(caseCount(config, 'signature')).toBe(10);
    expect(validateConfiguration(config, [implementation], caps)).toEqual([]);
  });
  it('rejects aggregate measured plus warmup budgets before submission', () => {
    expect(validateConfiguration({ ...config, iterations: 10000, warmup: 1 }, [implementation], caps)).toContain('Measured and warmup operations exceed the server sample budget.');
  });
  it('rejects unavailable adapters and unsupported operations', () => {
    expect(validateConfiguration(config, [{ ...implementation, available: false, operations: ['keygen'] }], caps)).toContain('Every selected implementation must be available.');
    expect(validateConfiguration(config, [{ ...implementation, operations: ['keygen'] }], caps)).toContain('Select operations supported by every implementation.');
  });
  it('ignores volatile environment identity while preserving scientific differences', () => {
    const base: Result = { schemaVersion: 1, engineVersion: '1', configuration: config, implementations: [implementation], environment: { cpuModel: 'cpu', timestamp: 'one', workerId: 'one' }, operationResults: [], correctnessResults: [], securityFindings: [], startedAt: '', finishedAt: '' };
    expect(comparisonWarnings([base, { ...base, environment: { cpuModel: 'cpu', timestamp: 'two', workerId: 'two' } }])).toEqual([]);
    expect(comparableEnvironment({ cpuModel: 'cpu', workerId: 'one' })).not.toEqual(comparableEnvironment({ cpuModel: 'other', workerId: 'one' }));
  });
  it('keeps every finite raw sample in histogram bins', () => {
    const rows = histogram([1, 1, 2, 3, 1000, NaN], 4);
    expect(rows.reduce((n, row) => n + row.count, 0)).toBe(5);
    expect(rows.at(-1)?.upper).toBe(1000);
  });
});
