import type { Configuration, ProtocolAuth, ProtocolCapabilities, ProtocolPlan, ProtocolScenario } from './types.js';
import { exact, invalid, record, textValue } from './validation.js';

const scenarios: ProtocolScenario[] = ['single', 'repeated', 'concurrent', 'resumed', 'transfer'];
const authentication: Exclude<ProtocolAuth, 'none'>[] = ['rsa', 'ecdsa', 'ed25519'];
const groups = ['X25519', 'P-256', 'X25519MLKEM768', 'SecP256r1MLKEM768', 'SecP384r1MLKEM1024'];
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const nonnegative = (v: unknown): v is number => finite(v) && v >= 0;
function int(value: unknown, min: number, max: number): number {
  if (!finite(value) || !Number.isSafeInteger(value) || value < min || value > max) invalid('Protocol workload exceeds limits.');
  return value;
}
function list(value: unknown, max: number) {
  if (!Array.isArray(value) || value.length > max) invalid();
  return value.map(item => textValue(item, 200));
}

export function protocolConfig(value: unknown, common: Configuration, maxCases: number): ProtocolPlan {
  const v = record(value);
  exact(v, ['kind', 'scenario', 'groups', 'baseline', 'authentication', 'network', 'payloadBytes', 'connections', 'concurrency', 'resources']);
  if ((v.kind !== 'tls' && v.kind !== 'key-establishment') || !scenarios.includes(v.scenario as ProtocolScenario)
      || v.network !== 'loopback' || typeof v.resources !== 'boolean') invalid('Unsupported protocol or network environment.');
  const scenario = v.scenario as ProtocolScenario;
  const names = list(v.groups, 5);
  const baseline = textValue(v.baseline, 100);
  const connections = int(v.connections, 1, 32), concurrency = int(v.concurrency, 1, 8), payloadBytes = int(v.payloadBytes, 1, 262144);
  if (common.evaluation || common.profiling || common.baselineImplementationId || common.messageSizes.length || !common.randomizeOrder
      || common.iterations !== 1 || common.warmup > 8 || concurrency > connections
      || (scenario === 'single' && connections !== 1) || (scenario === 'concurrent') !== (concurrency > 1)
      || (scenario !== 'transfer' && payloadBytes !== 1)) invalid('Invalid protocol scenario settings.');
  const tls = v.kind === 'tls';
  if (tls) {
    if (!authentication.includes(v.authentication as Exclude<ProtocolAuth, 'none'>) || common.implementationIds.length
        || common.operations.length || names.some(name => !groups.includes(name))) invalid('Unsupported TLS configuration.');
  } else if (names.length || v.authentication !== 'none' || common.operations.length !== 1 || common.operations[0] !== 'keygen'
      || scenario === 'transfer' || scenario === 'resumed') invalid('Unsupported standalone configuration.');
  const targets = tls ? names : common.implementationIds;
  const trials = targets.length * common.repetitions;
  const count = trials * (connections + common.warmup) * (scenario === 'resumed' ? 2 : 1);
  if (!targets.includes(baseline) || new Set(targets).size !== targets.length || targets.length > 5 || trials > Math.min(50, maxCases)
      || count > 600 || count * payloadBytes * 2 > 64 * 1024 ** 2) invalid('Protocol workload or baseline exceeds limits.');
  return { kind: v.kind, scenario, groups: names, baseline, authentication: v.authentication as ProtocolAuth, network: v.network,
    payloadBytes, connections, concurrency, resources: v.resources };
}

export function protocolCapabilities(value: unknown): ProtocolCapabilities | undefined {
  if (value === undefined) return;
  const v = record(value), tls = record(v.tls);
  const names = list(tls.groups, 5), auth = list(tls.authentication, 3);
  if (tls.version !== null) textValue(tls.version, 100);
  if (names.some(name => !groups.includes(name)) || auth.some(value => !authentication.includes(value as Exclude<ProtocolAuth, 'none'>))) invalid();
  if (!Array.isArray(v.adapters) || v.adapters.length > 2 || !Array.isArray(v.network) || v.network.length > 8) invalid();
  for (const adapter of v.adapters) {
    const entry = record(adapter);
    if (!['tls', 'key-establishment'].includes(entry.kind as string) || entry.version !== 1
        || list(entry.scenarios, 5).some(s => !scenarios.includes(s as ProtocolScenario))) invalid();
    textValue(entry.name, 150);
  }
  for (const network of v.network) {
    const entry = record(network);
    if (typeof entry.supported !== 'boolean') invalid();
    textValue(entry.id, 80); textValue(entry.reason, 300);
  }
  list(v.unavailable, 20);
  return v as unknown as ProtocolCapabilities;
}

export const protocolMetrics = [
  'establishmentNs', 'handshakeNs', 'tcpNs', 'firstResponseNs', 'applicationNs', 'clientSentBytes', 'serverSentBytes',
  'clientHandshakeBytes', 'serverHandshakeBytes', 'clientCpuNs', 'serverCpuNs', 'connectionsPerSecond', 'completionRate', 'applicationBytesPerSecond',
  'clientPeakRssBytes', 'serverPeakRssBytes',
];
const sampleCommon = ['tcpNs', 'establishmentNs', 'clientSentBytes', 'serverSentBytes', 'clientReceivedBytes', 'serverReceivedBytes'];
const tlsSample = ['handshakeNs', 'serverHandshakeNs', 'clientHandshakeBytes', 'serverHandshakeBytes', 'firstResponseNs', 'applicationNs', 'applicationBytes'];
const signatureSchemes = { rsa: 0x0804, ecdsa: 0x0403, ed25519: 0x0807, none: 0 };

function sample(value: unknown, target: string, config: ProtocolPlan) {
  const v = record(value);
  if (v.status === 'failed') { exact(v, ['status']); return false; }
  if (v.status !== 'completed') invalid();
  const tls = config.kind === 'tls';
  exact(v, ['status', ...sampleCommon, 'clientCpuNs', 'serverCpuNs', ...(tls
    ? [...tlsSample, 'certificateDerBytes', 'negotiated'] : ['clientStages', 'serverStages'])]);
  for (const k of sampleCommon) int(v[k], 0, Number.MAX_SAFE_INTEGER);
  if (v.clientSentBytes !== v.serverReceivedBytes || v.serverSentBytes !== v.clientReceivedBytes) invalid();
  for (const key of ['clientCpuNs', 'serverCpuNs']) {
    if (config.resources) int(v[key], 0, Number.MAX_SAFE_INTEGER); else if (v[key] !== null) invalid();
  }
  if (tls) {
    for (const k of tlsSample) int(v[k], 0, Number.MAX_SAFE_INTEGER);
    const n = record(v.negotiated), resumed = config.scenario === 'resumed';
    exact(n, ['group', 'version', 'cipher', 'resumed', 'signatureScheme', 'signatureBytes', 'certificateMessageBytes']);
    if (n.group !== target || n.version !== 'TLSv1.3' || n.cipher !== 'TLS_AES_128_GCM_SHA256' || n.resumed !== resumed
        || v.applicationBytes !== config.payloadBytes * 2 || (v.clientHandshakeBytes as number) > (v.clientSentBytes as number)
        || (v.serverHandshakeBytes as number) > (v.serverSentBytes as number) || v.establishmentNs !== (v.tcpNs as number) + (v.handshakeNs as number)) invalid();
    if (resumed) {
      if (v.certificateDerBytes !== null || n.signatureScheme !== undefined || n.signatureBytes !== undefined || n.certificateMessageBytes !== undefined) invalid();
    } else {
      int(n.certificateMessageBytes, 1, 65536); int(n.signatureBytes, 1, 8192); int(v.certificateDerBytes, 1, 65536);
      if (n.signatureScheme !== signatureSchemes[config.authentication]) invalid();
    }
  } else {
    for (const key of ['clientStages', 'serverStages']) {
      const stages = record(v[key]);
      exact(stages, ['keygenNs', 'publicExchangeNs', 'deriveNs', 'encapsulateNs', 'decapsulateNs']);
      if (!nonnegative(stages.publicExchangeNs)) invalid();
      for (const duration of Object.values(stages)) int(duration, 0, Number.MAX_SAFE_INTEGER);
    }
  }
  return true;
}

export function validateProtocolResult(value: unknown, common: Configuration) {
  const v = record(value), config = common.protocol;
  if (!config) invalid();
  exact(v, ['adapterVersion', 'provider', 'trafficScope', 'participantMemoryScope', 'limitations', 'trials', 'summaries', 'comparisons']);
  if (v.adapterVersion !== 1) invalid();
  if (config.kind === 'tls') textValue(v.provider, 150);
  else if (v.provider !== null) invalid();
  for (const key of ['trafficScope', 'participantMemoryScope']) textValue(v[key], 400);
  list(v.limitations, 10);
  const targets = config.kind === 'tls' ? config.groups : common.implementationIds;
  if (!Array.isArray(v.trials) || v.trials.length !== targets.length * common.repetitions) invalid();
  const cases = new Set();
  for (const value of v.trials) {
    const trial = record(value);
    exact(trial, ['target', 'repetition', 'batchNs', 'completed', 'failed', 'connectionsPerSecond', 'client', 'server', 'samples']);
    int(trial.batchNs, 1, Number.MAX_SAFE_INTEGER);
    const repetition = int(trial.repetition, 1, common.repetitions), target = textValue(trial.target, 100);
    const key = JSON.stringify([target, repetition]);
    if (!targets.includes(target) || cases.has(key) || !nonnegative(trial.connectionsPerSecond)
        || !Array.isArray(trial.samples) || trial.samples.length !== config.connections) invalid();
    cases.add(key);
    const completed = trial.samples.map(value => sample(value, target, config)).filter(Boolean).length;
    if (trial.completed !== completed || trial.failed !== config.connections - completed) invalid();
    for (const participant of [trial.client, trial.server]) {
      const memory = record(participant);
      exact(memory, ['processId', 'baselineRssBytes', 'peakRssBytes']);
      int(memory.processId, 1, Number.MAX_SAFE_INTEGER);
      for (const name of ['baselineRssBytes', 'peakRssBytes']) {
        if (memory[name] !== null && (!config.resources || !nonnegative(memory[name]))) invalid();
      }
    }
    if (record(trial.client).processId === record(trial.server).processId) invalid();
  }
  if (!Array.isArray(v.summaries) || v.summaries.length !== targets.length || !Array.isArray(v.comparisons)
      || v.comparisons.length > protocolMetrics.length * (targets.length - 1)) invalid();
  const summarized = new Set();
  for (const row of v.summaries) {
    const s = record(row);
    exact(s, ['target', 'metrics']);
    const target = textValue(s.target, 100), metrics = record(s.metrics);
    if (!targets.includes(target) || summarized.has(target) || !metrics.completionRate || !metrics.connectionsPerSecond) invalid();
    summarized.add(target);
    for (const [name, entry] of Object.entries(metrics)) {
      if (!protocolMetrics.includes(name)) invalid();
      const metric = record(entry);
      for (const key of ['mean', 'median', 'min', 'max', 'p95', 'stddev']) if (!nonnegative(metric[key])) invalid();
      int(metric.count, 1, common.repetitions);
      const ci = metric.confidenceInterval95;
      if (ci !== null && (!Array.isArray(ci) || ci.length !== 2 || !nonnegative(ci[0]) || !nonnegative(ci[1]) || ci[0] > ci[1])) invalid();
    }
  }
  const compared = new Set();
  for (const row of v.comparisons) {
    const c = record(row);
    exact(c, ['target', 'baseline', 'metric', 'value', 'baselineValue', 'percentDifference']);
    const key = JSON.stringify([c.target, c.metric]);
    if (compared.has(key) || c.baseline !== config.baseline || c.target === c.baseline || !targets.includes(c.target as string)
        || !protocolMetrics.includes(c.metric as string) || !nonnegative(c.value) || !nonnegative(c.baselineValue)
        || (c.baselineValue === 0 ? c.percentDifference !== null :
          !finite(c.percentDifference) || Math.abs(c.percentDifference - (c.value / c.baselineValue - 1) * 100) > 1e-8)) invalid();
    compared.add(key);
  }
}
