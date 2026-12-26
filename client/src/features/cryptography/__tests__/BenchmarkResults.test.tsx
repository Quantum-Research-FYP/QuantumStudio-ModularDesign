import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BenchmarkResults, benchmarkSections } from '../BenchmarkResults';
import { LatencyChart } from '../charts';
import { AggregateStatistics } from '../ScientificResults';
import type { MetricUnit, OperationResult, RepetitionAggregate, Result } from '../types';

const stats = {
  count: 1, min: 100, max: 100, mean: 100, median: 100, stddev: 0, variance: 0,
  q1: 100, q3: 100, iqr: 0, p90: 100, p95: 100, p99: 100, confidenceInterval95: null,
};

function measurement(implementationId: string, operation: string): OperationResult {
  return {
    implementationId, operation, messageBytes: null, repetition: 1, samplesNs: [100], cpuSamplesNs: [100],
    statistics: stats, cpuStatistics: stats, operationsPerSecond: 10000, peakMemoryBytes: 1024,
    artifactSizes: { [`${operation}-artifact`]: 128 }, successCount: 1, failureCount: 0,
  };
}

const result: Result = {
  schemaVersion: 2, engineVersion: 'test', startedAt: '', finishedAt: '', environment: {}, implementations: [],
  configuration: { implementationIds: ['algo-a', 'algo-b'], operations: ['encapsulate', 'decapsulate'], warmup: 0,
    iterations: 1, repetitions: 1, messageSizes: [], randomizeOrder: false, inputSeed: 0, timeoutSeconds: 10 },
  operationResults: [measurement('algo-a', 'encapsulate'), measurement('algo-b', 'decapsulate')],
  correctnessResults: [], securityFindings: [],
};

describe('Benchmark result sections', () => {
  it('shows CPU samples without exposing profiling tabs a run did not use', () => {
    const standard: Result = { ...result, profiling: {
      configuration: { mode: 'standard' },
      capabilities: [{ id: 'cpuCycles', group: 'cpu-architecture', supported: true }, { id: 'energy', group: 'energy', supported: true }],
    } };
    expect(benchmarkSections(standard)).toContain('CPU Performance');
    expect(benchmarkSections(standard)).not.toContain('Hardware Counters');
    expect(benchmarkSections(standard)).not.toContain('Energy Efficiency');
    expect(benchmarkSections({ ...standard, profiling: { configuration: { mode: 'hardware', hardwareTarget: 'energy' }, capabilities: [] } })).toContain('Energy Efficiency');
  });

  it('puts per-call CPU time in CPU and keeps detailed case statistics in Raw Data', () => {
    const cpu = renderToStaticMarkup(<BenchmarkResults result={result} section="CPU Performance"/>);
    const memory = renderToStaticMarkup(<BenchmarkResults result={result} section="Memory & Resources"/>);
    const performance = renderToStaticMarkup(<BenchmarkResults result={result} section="Performance"/>);
    expect(cpu).toContain('CPU time per call');
    expect(memory).not.toContain('CPU time per call');
    expect(performance).not.toContain('Per-case statistics');
    expect(performance).not.toContain('No input-size measurements');
  });

  it('keeps related aggregate metrics in the same selector and renders separate charts', () => {
    const metric = (unit: MetricUnit) => ({ unit, direction: 'lower' as const, availableRepetitions: 1, statistics: stats });
    const row: RepetitionAggregate = {
      implementationId: 'algo-a', operation: 'encapsulate', messageBytes: null,
      repetitions: 1, successCount: 1, failureCount: 0,
      metrics: {
        latency: metric('ns'), throughput: metric('ops/s'), cpuTime: metric('ns'),
        baselineRss: metric('bytes'), peakRss: metric('bytes'),
        'artifact:publicKey': metric('bytes'), 'artifact:ciphertext': metric('bytes'),
        threadsBefore: metric('count'), threadsAfter: metric('count'),
      },
    };
    const markup = renderToStaticMarkup(<AggregateStatistics rows={[row]} historical={false}/>);
    const panels = [...markup.matchAll(/<section class="crypto-aggregate-chart" aria-label="([^"]+)">(.*?)<\/section>/g)];
    const options = Object.fromEntries(panels.map(([, title, content]) => [
      title, [...content.matchAll(/<option value="([^"]+)"/g)].map(([, value]) => value),
    ]));

    expect(options).toEqual({
      'Speed and timing': ['latency', 'throughput', 'cpuTime'],
      'Process memory': ['baselineRss', 'peakRss'],
      'Artifact sizes': ['artifact:publicKey', 'artifact:ciphertext'],
      'Process scheduling': ['threadsBefore', 'threadsAfter'],
    });
    expect(markup.match(/role="img"/g)).toHaveLength(4);
  });

  it('places the latency case selectors inside their chart panels', () => {
    const markup = renderToStaticMarkup(<BenchmarkResults result={{
      ...result, configuration: { ...result.configuration, implementationIds: ['algo-a'] },
      operationResults: [measurement('algo-a', 'encapsulate')],
    }} section="Performance"/>);

    expect(markup).toMatch(/<section class="crypto-panel crypto-latency-case-panel"><header><h2>Latency distribution<\/h2>[^]*?<\/header><label class="crypto-field">Sample distribution case/);
    expect(markup).toMatch(/<section class="crypto-panel crypto-latency-case-panel"><header><h2>Latency box plot<\/h2>[^]*?<\/header><label class="crypto-field">Box plot case/);
    expect(markup).toContain('algo-a · encapsulate · repeat 1');
    expect(markup).not.toContain('no input dimension');
  });

  it('shows case dimensions and metric units separately in the latency table', () => {
    const row = measurement('algo-a', 'keygen');
    const markup = renderToStaticMarkup(<LatencyChart rows={[row]}/>);

    expect(markup).toContain('<th scope="row">keygen<small>algo-a</small></th>');
    expect(markup).toContain('>Repeat</th>');
    expect(markup).toContain('>median (ns)</th>');
    expect(markup).toContain('<td class="crypto-measurement-value">100</td>');
    expect(markup).not.toContain('Input (B)');

    const withInput = renderToStaticMarkup(<LatencyChart rows={[row, { ...row, operation: 'sign', messageBytes: 0 }]}/>);
    expect(withInput).toContain('Input (B)');
    expect(withInput).toContain('<td class="crypto-measurement-value">0</td>');
  });

  it('opens a historical multi-target result without a comparison chart', () => {
    const markup = renderToStaticMarkup(<BenchmarkResults result={result} section="Overview"/>);
    expect(markup).toContain('aria-label="algo-a results"');
    expect(markup).toContain('aria-label="algo-b results"');
    expect(markup).not.toContain('Compare implementations');
    expect(markup).not.toContain('Implementation baseline');
  });

  it.each([
    ['Overview', 'Latency percentiles'], ['Performance', 'Throughput'],
    ['Memory & Resources', 'Resident process memory'], ['Artifact Sizes', 'Measured artifact sizes'], ['Raw Data', 'Per-case statistics'],
  ] as const)('renders separate %s outputs even when implementation metadata is missing', (section, output) => {
    const markup = renderToStaticMarkup(<BenchmarkResults result={result} section={section}/>);
    const [first, secondWithConfig] = markup.split('<section class="crypto-implementation-results"').slice(1);
    const [second] = secondWithConfig.split('<h2>Saved measurement configuration</h2>');
    expect(first).toContain('aria-label="algo-a results"');
    expect(first).toContain(output);
    expect(first).toContain('encapsulate');
    expect(first).not.toContain('decapsulate');
    expect(second).toContain('aria-label="algo-b results"');
    expect(second).toContain(output);
    expect(second).toContain('decapsulate');
    expect(second).not.toContain('encapsulate');
  });

  it('keeps a single implementation result in one chart', () => {
    const single = { ...result, configuration: { ...result.configuration, implementationIds: ['algo-a'] },
      operationResults: result.operationResults.slice(0, 1) };
    const markup = renderToStaticMarkup(<BenchmarkResults result={single} section="Overview"/>);
    expect(markup).not.toContain('All implementations');
    expect(markup).toContain('Latency percentiles');
    const performance = renderToStaticMarkup(<BenchmarkResults result={single} section="Performance"/>);
    expect(performance).toContain('Measurements by repetition');
    expect(performance).toContain('Repetition metric');
  });
});
