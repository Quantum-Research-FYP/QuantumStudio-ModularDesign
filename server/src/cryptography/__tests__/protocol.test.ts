import { describe, expect, it } from 'vitest';
import { configuration, createInput, resultInput } from '../validation.js';

const plan = { kind: 'tls', scenario: 'single', groups: ['X25519'], baseline: 'X25519', authentication: 'ecdsa',
  network: 'loopback', connections: 1, concurrency: 1, payloadBytes: 1, resources: false };
const common = { implementationIds: [], operations: [], messageSizes: [], randomizeOrder: true,
  iterations: 1, warmup: 0, repetitions: 1, inputSeed: 42, timeoutSeconds: 30, protocol: plan };
const sample = { status: 'completed', tcpNs: 8, establishmentNs: 21, handshakeNs: 13, serverHandshakeNs: 10,
  applicationNs: 15, firstResponseNs: 35, clientSentBytes: 200, serverReceivedBytes: 200, serverSentBytes: 220,
  clientReceivedBytes: 220, clientHandshakeBytes: 180, serverHandshakeBytes: 200, applicationBytes: 2,
  clientCpuNs: null, serverCpuNs: null, certificateDerBytes: 100,
  negotiated: { group: 'X25519', version: 'TLSv1.3', cipher: 'TLS_AES_128_GCM_SHA256', resumed: false,
    signatureScheme: 1027, certificateMessageBytes: 115, signatureBytes: 72 } };
const statistic = { mean: 1, median: 1, min: 1, max: 1, p95: 1, stddev: 0, count: 1, confidenceInterval95: null };
function result(observation: typeof sample) {
  return {
    schemaVersion: 5, engineVersion: '5.0.0', methodologyVersion: 'loopback-protocol-v1',
    startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:01Z', environment: {}, configuration: common,
    implementations: [], operationResults: [], correctnessResults: [], securityFindings: [],
    protocolResult: { adapterVersion: 1, provider: 'OpenSSL fixture', trafficScope: 'TCP payload', participantMemoryScope: 'RSS', limitations: [],
      comparisons: [], summaries: [{ target: 'X25519', metrics: { completionRate: statistic, connectionsPerSecond: statistic } }],
      trials: [{ target: 'X25519', repetition: 1, completed: 1, failed: 0, batchNs: 100, connectionsPerSecond: 1,
        client: { processId: 10, baselineRssBytes: null, peakRssBytes: null }, server: { processId: 11, baselineRssBytes: null, peakRssBytes: null },
        samples: [observation] }] },
  };
}
describe('protocol envelope', () => {
  it('admits only bounded, typed protocol scenarios', () => {
    expect(createInput({ name: 'Local', experimentType: 'protocol', configuration: common }).configuration.protocol?.scenario).toBe('single');
    expect(() => createInput({ name: 'Invalid', experimentType: 'benchmark', configuration: common })).toThrow();
    for (const input of [{ host: '192.0.2.1' }, { network: 'netem' }, { concurrency: 2 }, { payloadBytes: 2 },
      { groups: ['X25519Kyber768Draft00'] }, { authentication: 'ml-dsa' }]) {
      expect(() => configuration({ ...common, protocol: { ...plan, ...input } })).toThrow();
    }
  });
  it('retains paired traffic and refuses mismatched negotiation evidence', () => {
    expect(resultInput(result(sample), configuration(common)).schemaVersion).toBe(5);
    expect(() => resultInput(result({ ...sample, clientSentBytes: 201 }), configuration(common))).toThrow();
    expect(() => resultInput(result({ ...sample, negotiated: { ...sample.negotiated, group: 'P-256' } }), configuration(common))).toThrow();
    expect(() => resultInput(result({ ...sample, negotiated: { ...sample.negotiated, resumed: true } }), configuration(common))).toThrow();
  });
});
