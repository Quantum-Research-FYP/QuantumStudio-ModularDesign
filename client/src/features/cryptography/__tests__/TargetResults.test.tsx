import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProtocolResults } from '../ProtocolLab';
import { SecurityResults } from '../SecurityEvaluation';
import type { EvaluationFinding, ProtocolTrial, Result, Statistics } from '../types';

const base: Result = {
  schemaVersion: 5, engineVersion: 'test', startedAt: '', finishedAt: '', environment: {}, implementations: [],
  configuration: { implementationIds: ['classical', 'hybrid'], operations: [], warmup: 0, iterations: 1,
    repetitions: 1, messageSizes: [], randomizeOrder: false, inputSeed: 0, timeoutSeconds: 10 },
  operationResults: [], correctnessResults: [], securityFindings: [],
};

function targetSections(markup: string) {
  return markup.split('<section class="crypto-implementation-results"').slice(1);
}

function finding(implementationId: string, observed: string): EvaluationFinding {
  return { implementationId, implementationVersion: '1', evaluator: 'conformance', version: '1', category: 'kem',
    methodology: 'Conformance', status: 'PASS', expected: '', observed, limitations: '', reference: '', trials: [] };
}

function trial(target: string, cipher: string, handshakeNs: number): ProtocolTrial {
  const participant = { processId: 1, baselineRssBytes: null, peakRssBytes: null };
  return { target, repetition: 1, batchNs: handshakeNs, completed: 1, failed: 0, connectionsPerSecond: 1,
    client: participant, server: participant, samples: [{ status: 'completed', handshakeNs,
      negotiated: { group: target, version: 'TLSv1.3', cipher, resumed: false } }] };
}

function stats(value: number): Statistics {
  return { count: 1, min: value, max: value, mean: value, median: value, stddev: 0, variance: 0, q1: value, q3: value,
    iqr: 0, p90: value, p95: value, p99: value, confidenceInterval95: null };
}

const protocol: Result = {
  ...base,
  configuration: { ...base.configuration, implementationIds: [], protocol: { kind: 'tls', scenario: 'single',
    groups: ['X25519', 'X25519MLKEM768'], baseline: 'X25519', authentication: 'ecdsa', network: 'loopback',
    payloadBytes: 1, connections: 1, concurrency: 1, resources: false } },
  protocolResult: {
    adapterVersion: 1, provider: 'test', participantMemoryScope: '', trafficScope: '', limitations: [], comparisons: [],
    trials: [trial('X25519', 'CIPHER_A', 125), trial('X25519MLKEM768', 'CIPHER_B', 375)],
    summaries: [{ target: 'X25519', metrics: { handshakeNs: stats(125) } },
      { target: 'X25519MLKEM768', metrics: { handshakeNs: stats(375) } }],
  },
};

describe('Security and protocol result groups', () => {
  it('makes timing repetitions, controls, and exact histogram counts available together', () => {
    const statistics = { t: 1, degreesOfFreedom: 2, differenceNs: 5, cohenD: 0.2, confidenceInterval95Ns: null };
    const timing = { raw: [[0, 100], [1, 105]] as [0 | 1, number][], statistics };
    const timed: EvaluationFinding = { ...finding('hybrid', 'Timing evidence'), evaluator: 'timing', trials: [
      { repetition: 1, outcome: 'completed', ...timing, controls: { positive: timing, negative: timing } },
      { repetition: 2, outcome: 'completed', ...timing },
    ] };
    const result = { ...base, securityEvaluation: { findings: [timed] } };
    const [, target] = targetSections(renderToStaticMarkup(<SecurityResults result={result} section="Security"/>));
    expect(target).toContain('Timing repetition');
    expect(target).toContain('Positive control');
    expect(target).toContain('Negative control');
    expect(target).toContain('View timing data');
  });

  it('keeps evaluator findings and their summaries in the matching implementation section', () => {
    const result = { ...base, securityEvaluation: { findings: [finding('hybrid', 'Evidence for B'), finding('classical', 'Evidence for A')] } };
    const [first, second] = targetSections(renderToStaticMarkup(<SecurityResults result={result} section="Security"/>));
    expect(first).toContain('aria-label="classical results"');
    expect(first).toContain('Evaluation summary');
    expect(first).toContain('Evidence for A');
    expect(first).not.toContain('Evidence for B');
    expect(second).toContain('aria-label="hybrid results"');
    expect(second).toContain('Evidence for B');
    expect(second).not.toContain('Evidence for A');
  });

  it('separates TLS measurements while using a shared meter scale', () => {
    const [first, second] = targetSections(renderToStaticMarkup(<ProtocolResults result={protocol} section="Handshake Performance"/>));
    expect(first).toContain('aria-label="X25519 results"');
    expect(first).toContain('max="375" value="125"');
    expect(first).not.toContain('value="375"');
    expect(second).toContain('aria-label="X25519MLKEM768 results"');
    expect(second).toContain('max="375" value="375"');
    expect(second).not.toContain('value="125"');
  });

  it('shows the observed TLS settings for the corresponding group', () => {
    const [first, second] = targetSections(renderToStaticMarkup(<ProtocolResults result={protocol} section="Protocol Configuration"/>));
    expect(first).toContain('CIPHER_A');
    expect(first).not.toContain('CIPHER_B');
    expect(second).toContain('CIPHER_B');
    expect(second).not.toContain('CIPHER_A');
  });

  it('keeps protocol reports focused on individual measurements', () => {
    const markup = renderToStaticMarkup(<ProtocolResults result={protocol} section="Handshake Performance"/>);
    expect(markup).toContain('Median / p95');
    expect(markup).not.toContain('Compare targets');
    expect(markup).not.toContain('Baseline change');
  });

  it('provides a histogram and a table with the measured bins for each target', () => {
    const [first, second] = targetSections(renderToStaticMarkup(<ProtocolResults result={protocol} section="Statistical Analysis"/>));
    expect(first).toContain('Latency histogram for X25519.');
    expect(first).toContain('View histogram data');
    expect(second).toContain('Latency histogram for X25519MLKEM768.');
    expect(second).toContain('View histogram data');
  });
});
