import { describe, expect, it } from 'vitest';
import { buildComparisonSheet, comparisonTargets, relativeFactor } from '../comparison-sheet';
import type { Comparison, Configuration, Implementation, OperationResult } from '../types';

function row(implementationId: string, operation: string, median: number, repetition = 0): OperationResult {
  return { implementationId, operation, repetition, messageBytes: null, statistics: { count: 1, median },
    cpuStatistics: { count: 0 }, successCount: 1, failureCount: 0, peakMemoryBytes: null,
    artifactSizes: {}, operationsPerSecond: 1e9 / median } as OperationResult;
}
function item(id: string, implementations: string[], rows: OperationResult[]): Comparison['items'][number] {
  return { experiment: { id, name: id } as Comparison['items'][number]['experiment'],
    result: { schemaVersion: 1, engineVersion: 'test', environment: {}, startedAt: '', finishedAt: '',
      configuration: {} as Configuration, implementations: implementations.map(id => ({ id, name: id } as Implementation)),
      operationResults: rows, correctnessResults: [], securityFindings: [] } };
}

describe('comparison result sheet', () => {
  it('computes a geometric mean across shared tests and favors higher throughput', () => {
    const targets = comparisonTargets([item('run', ['A', 'B', 'C'], [
      row('A', 'keygen', 100), row('B', 'keygen', 25), row('C', 'keygen', 50),
      row('A', 'verify', 100), row('B', 'verify', 100), row('C', 'verify', 25),
    ])]);
    const baseline = targets[0].key;
    const sheet = buildComparisonSheet(targets, baseline, true);
    expect(sheet.matchedCount).toBe(2);
    expect(sheet.overall[0].factor).toBe(1);
    expect(sheet.overall[1].factor).toBe(2);
    expect(sheet.overall[2].factor).toBeCloseTo(Math.sqrt(8));
    expect(relativeFactor(sheet.tests[0].metrics.get('ops')!, targets[1].key, baseline, true)).toBe(4);
  });

  it('keeps measurements visible but skips ratings for failed, partial, and mismatched cases', () => {
    const targets = comparisonTargets([
      item('first', ['A'], [row('A', 'keygen', 100), row('A', 'keygen', 200, 1), row('A', 'verify', 80)]),
      item('second', ['B'], [row('B', 'keygen', 40), { ...row('B', 'verify', 30), failureCount: 1 }]),
    ]);
    const baseline = targets[0].key;
    const sheet = buildComparisonSheet(targets, baseline, true);
    expect(sheet.matchedCount).toBe(0);
    expect(sheet.tests[0].metrics.get('wall')?.cells.get(baseline)?.value).toBe(150);
    for (const test of sheet.tests) expect(relativeFactor(test.metrics.get('wall')!, targets[1].key, baseline, sheet.allowed)).toBeNull();
    expect(buildComparisonSheet(targets, baseline, false).allowed).toBe(false);
  });
});
