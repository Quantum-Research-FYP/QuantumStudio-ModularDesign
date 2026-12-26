/** Real-library acceptance test. Uses only disposable MongoDB data and loopback services.
 * Run: CRYPTO_SMOKE_PYTHON=/absolute/path/to/venv/bin/python npm run test:crypto:smoke
 * Add --serve to retain the disposable API/worker for manual UI verification (Ctrl+C cleans up).
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import type { Configuration, ProtocolCapabilities, ProtocolPlan, Result } from '../server/src/cryptography/types.js';

const python = process.env.CRYPTO_SMOKE_PYTHON;
assert(python, 'Set CRYPTO_SMOKE_PYTHON to the configured cryptography-service Python executable.');
const serve = process.argv.includes('--serve');
const protocolOnly = process.argv.includes('--protocol-only');
const securityOnly = process.argv.includes('--security-only');
const sdkOnly = securityOnly || process.argv.includes('--sdk-only');
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const probe = createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const address = probe.address();
assert(address && typeof address !== 'string');
const workerPort = address.port;
await new Promise<void>((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));

process.env.ENABLE_CRYPTOGRAPHY_LAB = 'true';
process.env.CRYPTO_SERVICE_URL = `http://127.0.0.1:${workerPort}`;
process.env.CRYPTO_SERVICE_TOKEN = randomBytes(32).toString('hex');
process.env.CRYPTO_MAX_ITERATIONS = '10000';
process.env.CRYPTO_JOB_TIMEOUT_MS = '120000';
// A single disposable account exercises more workflows than a normal client minute.
process.env.CRYPTO_REQUESTS_PER_MINUTE = '240';
process.env.CRYPTO_WRITES_PER_MINUTE = '60';
process.env.NODE_ENV = 'test';
if (serve) process.env.APP_URL = 'http://localhost:5174';

const worker = spawn(python, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(workerPort)], {
  cwd: fileURLToPath(new URL('../cryptography-service/', import.meta.url)),
  env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let startupError = '';
worker.stderr?.on('data', (chunk: Buffer) => { startupError = (startupError + chunk.toString()).slice(-3000); });
worker.on('error', error => { startupError = error.message; });
let mongo: MongoMemoryServer | undefined;
let mongoClient: MongoClient | undefined;
let httpServer: ReturnType<(typeof import('node:http'))['createServer']> | undefined;
let runner: { start(): void; stop(): void | Promise<void>; nudge(): void } | undefined;

async function waitForWorker() {
  for (let i = 0; i < 100; i++) {
    if (worker.exitCode != null) throw new Error(`Crypto worker exited: ${startupError}`);
    try {
      const response = await fetch(`${process.env.CRYPTO_SERVICE_URL}/health`, {
        headers: { Authorization: `Bearer ${process.env.CRYPTO_SERVICE_TOKEN}` },
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) return;
    } catch { /* bounded startup retry */ }
    await delay(200);
  }
  throw new Error(`Crypto worker did not become healthy: ${startupError}`);
}

try {
  await waitForWorker();
  const [{ createApp }, { ensureIndexes }, { ensureCryptoIndexes, CRYPTO_COLLECTIONS }, { createCryptoJobRunner }] = await Promise.all([
    import('../server/src/index.js'), import('../server/src/db/collections.js'),
    import('../server/src/cryptography/repository.js'), import('../server/src/cryptography/runner.js'),
  ]);
  mongo = await MongoMemoryServer.create();
  mongoClient = await new MongoClient(mongo.getUri()).connect();
  const db = mongoClient.db(`crypto_acceptance_${randomUUID().replaceAll('-', '')}`);
  await ensureIndexes(db);
  await ensureCryptoIndexes(db);
  runner = createCryptoJobRunner(db);
  runner.start();
  const app = createApp(db);
  httpServer = app.listen(serve ? 3002 : 0, '127.0.0.1');
  await once(httpServer, 'listening');
  const bound = httpServer.address();
  assert(bound && typeof bound !== 'string');
  const base = `http://127.0.0.1:${bound.port}`;
  let cookie = '';
  async function call(path: string, method = 'GET', body?: unknown, session = cookie) {
    const response = await fetch(`${base}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', 'X-Crypto-Request': '1', Cookie: session },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });
    return response;
  }
  async function json<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await call(path, method, body);
    const result = await response.json();
    assert(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(result)}`);
    return result as T;
  }
  const signup = await call('/auth/signup', 'POST', {
    email: `crypto-smoke-${randomUUID()}@example.test`, password: randomBytes(24).toString('base64url'),
  });
  assert.equal(signup.status, 201);
  cookie = signup.headers.get('set-cookie')?.split(';')[0] || '';
  const researcher = await signup.json() as { user: { id: string } };
  assert(cookie, 'Existing account signup must establish a session.');
  assert.equal((await call('/cryptography/overview', 'GET', undefined, '')).status, 401);
  type Implementation = { id: string; algorithmId: string; name: string; available: boolean };
  const registry = await json<{ items: Implementation[] }>('/cryptography/implementations');
  const kem = registry.items.filter(item => item.available && /ML[-_ ]?KEM/i.test(`${item.name} ${item.algorithmId}`));
  assert.deepEqual(kem.map(item => item.name).sort(), ['ML-KEM-1024', 'ML-KEM-512', 'ML-KEM-768']);
  const signature = registry.items.find(item => item.available && /ML[-_ ]?DSA/i.test(`${item.name} ${item.algorithmId}`));
  assert(signature, 'A real ML-DSA implementation must be available.');
  const configuration: Configuration = {
    implementationIds: kem.map(item => item.id), baselineImplementationId: kem.find(item => item.name === 'ML-KEM-512')!.id,
    operations: ['keygen', 'encapsulate', 'decapsulate'], warmup: 2, iterations: 12,
    repetitions: 10, messageSizes: [], randomizeOrder: true, inputSeed: 42, timeoutSeconds: 120,
  };
  async function awaitJob(id: string) {
    for (let i = 0; i < 180; i++) {
      const current = await json<{ status: string; error?: string; progress: { completed: number; total: number } }>(`/cryptography/jobs/${id}`);
      if (['completed', 'failed', 'cancelled'].includes(current.status)) return current;
      await delay(1000);
    }
    throw new Error('Gateway job did not reach a terminal state within 180 seconds.');
  }
  async function runProfile(name: string, workload: Configuration, experimentType: 'benchmark' | 'protocol' = 'benchmark') {
    const experiment = await json<{ id: string }>('/cryptography/experiments', 'POST', {
      name, experimentType, configuration: workload,
    });
    const job = await json<{ id: string }>(`/cryptography/experiments/${experiment.id}/run`, 'POST', {});
    runner!.nudge();
    const completed = await awaitJob(job.id);
    if (completed.status !== 'completed') {
      const diagnostic = await fetch(`${process.env.CRYPTO_SERVICE_URL}/jobs/${job.id}`, {
        headers: { Authorization: `Bearer ${process.env.CRYPTO_SERVICE_TOKEN}` }, signal: AbortSignal.timeout(2000),
      }).then(async response => {
        const state = await response.json();
        return { http: response.status, status: state.status, progress: state.progress, error: state.error, logs: state.logs };
      }).catch(() => ({ status: 'worker unreachable' }));
      assert.fail(`${name}: ${completed.error ?? completed.status}; gateway progress=${JSON.stringify(completed.progress)}; worker=${JSON.stringify(diagnostic)}`);
    }
    return { id: experiment.id, result: await json<Result>(`/cryptography/experiments/${experiment.id}/results`) };
  }
  const badSession = await call('/auth/signup', 'POST', {
    email: `crypto-other-${randomUUID()}@example.test`, password: randomBytes(24).toString('base64url'),
  });
  const otherCookie = badSession.headers.get('set-cookie')?.split(';')[0] || '';
  assert(otherCookie);
  if (protocolOnly) {
    const caps = await json<{ protocols: ProtocolCapabilities }>('/cryptography/capabilities');
    const offered = caps.protocols.tls;
    assert.equal(caps.protocols.network.find(p => p.id === 'netem')?.supported, false);
    const shared: Configuration = { implementationIds: [], operations: [], messageSizes: [], randomizeOrder: true,
      inputSeed: 42, timeoutSeconds: 120, iterations: 1, warmup: 2, repetitions: 10 };
    const plan: ProtocolPlan = { kind: 'tls', scenario: 'repeated', groups: [], baseline: 'X25519', authentication: 'ecdsa',
      network: 'loopback', connections: 4, concurrency: 1, payloadBytes: 1, resources: true };
    async function protocol(name: string, base: Configuration, configuration: ProtocolPlan) {
      const experiment = await runProfile(name, { ...base, protocol: configuration }, 'protocol');
      const evidence = experiment.result.protocolResult!;
      assert.equal(experiment.result.schemaVersion, 5);
      assert.equal(evidence.trials.length, (configuration.kind === 'tls' ? configuration.groups.length : base.implementationIds.length) * base.repetitions);
      assert.equal(new Set(evidence.trials.flatMap(t => [t.client.processId, t.server.processId])).size, evidence.trials.length * 2);
      for (const t of evidence.trials) {
        assert.equal(t.failed, 0, t.target);
        assert.equal(t.completed, configuration.connections);
        if (configuration.resources) assert(t.client.peakRssBytes! > 0 && t.server.peakRssBytes! > 0);
        for (const sample of t.samples) {
          assert.equal(sample.clientSentBytes, sample.serverReceivedBytes);
          assert.equal(sample.serverSentBytes, sample.clientReceivedBytes);
          if (configuration.resources) assert(sample.clientCpuNs! > 0 && sample.serverCpuNs! > 0);
          if (configuration.kind === 'tls') {
            assert.equal(sample.negotiated?.group, t.target);
            assert.equal(sample.negotiated?.version, 'TLSv1.3');
            assert.equal(sample.negotiated?.cipher, 'TLS_AES_128_GCM_SHA256');
            assert.equal(sample.negotiated?.resumed, configuration.scenario === 'resumed');
            assert(sample.handshakeNs! > 0 && sample.clientHandshakeBytes! > 0 && sample.serverHandshakeBytes! > 0);
          }
        }
      }
      return { experiment, evidence };
    }
    if (offered.groups.includes('X25519') && offered.authentication.includes('ecdsa')) {
      const targets = ['X25519', ...(offered.groups.includes('X25519MLKEM768') ? ['X25519MLKEM768'] : [])];
      const setup = { ...plan, groups: targets };
      const { experiment, evidence } = await protocol('Acceptance: matched classical and hybrid TLS', shared, setup);
      const metrics = (id: string) => {
        const row = evidence.summaries.find(s => s.target === id)!.metrics;
        return { group: id, handshakeNs: row.handshakeNs.mean, ci95: row.handshakeNs.confidenceInterval95?.map(Math.round).join('–'),
          clientHandshakeBytes: row.clientHandshakeBytes.mean, serverHandshakeBytes: row.serverHandshakeBytes.mean,
          clientCpuNs: row.clientCpuNs.mean, serverCpuNs: row.serverCpuNs.mean, clientPeakRssBytes: row.clientPeakRssBytes.mean,
          serverPeakRssBytes: row.serverPeakRssBytes.mean };
      };
      console.table(targets.map(metrics));
      assert(evidence.summaries.every(row => row.metrics.handshakeNs.count === 10 && row.metrics.handshakeNs.confidenceInterval95));
      if (targets.length > 1) {
        const baseline = metrics('X25519'), hybrid = metrics('X25519MLKEM768');
        assert(hybrid.clientHandshakeBytes > baseline.clientHandshakeBytes);
        assert(hybrid.serverHandshakeBytes > baseline.serverHandshakeBytes);
        assert(evidence.comparisons.some(row => row.metric === 'handshakeNs' && row.percentDifference != null));
      }
      const endpoint = `/cryptography/experiments/${experiment.id}`;
      assert.equal((await call(endpoint + '/results', 'GET', undefined, otherCookie)).status, 404);
      const stored = await db.collection<{ experimentId: string; result?: Result }>(CRYPTO_COLLECTIONS.jobs).findOne({ experimentId: experiment.id, status: 'completed' });
      assert.deepEqual(stored?.result, experiment.result);
      for (const format of ['json', 'environment.json', 'protocol-config.json', 'protocol-summary.csv', 'protocol-raw.csv',
        'protocol-traffic.csv', 'protocol-resources.csv', 'report.html']) {
        const exportResponse = await call(endpoint + '/export?format=' + format);
        assert.equal(exportResponse.status, 200, format);
        const body = await exportResponse.text();
        assert(body.length > 100);
        if (format === 'json') assert.deepEqual(JSON.parse(body), experiment.result);
        if (format === 'protocol-traffic.csv') assert.equal(body.trim().split('\r\n').length, 1 + targets.length * 40);
        if (format === 'report.html') assert(body.includes('Observed negotiation') && body.includes('X25519'));
        console.log(`Protocol export ${format}: ${Buffer.byteLength(body)} bytes`);
      }
      const resumed = await protocol('Acceptance: resumed TLS', { ...shared, repetitions: 2, warmup: 0 },
        { ...setup, groups: ['X25519'], scenario: 'resumed', connections: 2 });
      const compare = await json<{ comparable: boolean; warnings: string[] }>('/cryptography/compare', 'POST', { experimentIds: [experiment.id, resumed.experiment.id] });
      assert.equal(compare.comparable, false);
      assert(compare.warnings.some(warning => warning.includes('Protocol workload')));
      await protocol('Acceptance: bounded concurrent TLS', { ...shared, repetitions: 1, warmup: 1 },
        { ...setup, groups: ['X25519'], scenario: 'concurrent', concurrency: 2 });
      const transfer = await protocol('Acceptance: TLS transfer', { ...shared, repetitions: 1, warmup: 0 },
        { ...setup, groups: ['X25519'], scenario: 'transfer', payloadBytes: 65536 });
      assert(transfer.evidence.summaries[0].metrics.applicationBytesPerSecond.mean > 0);
      assert(transfer.evidence.trials[0].samples.every(sample => sample.applicationBytes === 131072));
      assert.equal((await call('/cryptography/experiments', 'POST', {
        name: 'Blocked arbitrary destination', experimentType: 'protocol',
        configuration: { ...shared, protocol: { ...setup, host: '192.0.2.1' } },
      })).status, 400);
    } else console.log('TLS provider unavailable for the matched acceptance profile.');
    const ids = ['cryptography-x25519', 'cryptography-ecdh-p256', 'pqcrypto-ml-kem-512', 'pqcrypto-ml-kem-768', 'pqcrypto-ml-kem-1024'];
    const { evidence } = await protocol('Acceptance: standalone classical and ML-KEM', {
      ...shared, implementationIds: ids, operations: ['keygen'], repetitions: 3, warmup: 1,
    }, { ...plan, kind: 'key-establishment', authentication: 'none', baseline: ids[0] });
    console.table(evidence.summaries.map(s => ({ target: s.target, establishmentNs: s.metrics.establishmentNs.mean,
      clientBytes: s.metrics.clientSentBytes.mean, serverBytes: s.metrics.serverSentBytes.mean })));
    console.log('PASS: actual local protocol workloads, two-sided traffic agreement, resource measurements, persistence, ownership and exports.');
  } else {
  let referenceExperimentId: string | undefined;
  if (!sdkOnly) {
    const experiment = await json<{ id: string }>('/cryptography/experiments', 'POST', {
      name: 'Acceptance: real ML-KEM parameter comparison', description: 'Disposable end-to-end acceptance run.',
      experimentType: 'benchmark', configuration,
    });
    const job = await json<{ id: string }>(`/cryptography/experiments/${experiment.id}/run`, 'POST', {});
    runner.nudge();
    const finished = await awaitJob(job.id);
    assert.equal(finished.status, 'completed', finished.error);
    assert.equal(finished.progress.completed, finished.progress.total);
    const result = await json<Result>(`/cryptography/experiments/${experiment.id}/results`);
    assert.equal(result.schemaVersion, 3);
    assert.equal(result.methodologyVersion, 'case-process-v3');
    assert.equal(result.profiling?.configuration.mode, 'standard');
    assert.equal(result.operationResults.length, 90);
    assert.equal(new Set(result.operationResults.map(row => row.processId)).size, 90);
    assert.deepEqual(result.operationResults.map(row => row.executionOrder), Array.from({length: 90}, (_, i) => i + 1));
    assert.deepEqual((await db.collection<{ _id: string; result?: Result }>(CRYPTO_COLLECTIONS.jobs).findOne({_id: job.id}))?.result, result);
    for (const row of result.operationResults) {
      assert.equal(row.samplesNs.length, 12);
      assert.equal(row.cpuSamplesNs.length, 12);
      assert(row.samplesNs.every(n => Number.isFinite(n) && n > 0));
      assert.equal(row.statistics.count, 12);
      assert(row.statistics.mean > 0);
      assert.equal(row.warmupCount, 2);
      assert.equal(row.failureCount, 0);
      const metrics = row.profiling!.collectors.flatMap(c => c.metrics);
      assert(metrics.some(m => m.id === 'userCpuTime' && m.status === 'available' && m.value !== null));
      assert(metrics.some(m => m.id === 'pythonPeakLiveBytes' && m.status === 'not-selected' && m.value === null));
      assert.equal(row.statistics.confidenceInterval95, null);
      assert.equal(row.statistics.mean, row.samplesNs.reduce((sum, sample) => sum + sample, 0) / row.samplesNs.length);
      assert(row.baselineRssBytes! > 0 && row.peakMemoryBytes! > 0);
      if (row.incrementalPeakRssBytes != null) assert.equal(row.incrementalPeakRssBytes, row.peakMemoryBytes! - row.baselineRssBytes!);
      assert(Object.keys(row.artifactSizes).length > 0);
    }
    assert.equal(result.correctnessResults.filter(f => f.test === 'Shared-secret agreement' && f.status === 'PASS').length, 3);
    assert.equal(result.correctnessResults.filter(f => f.test.startsWith('NIST ACVP') && f.status === 'PASS').length, 12);
    assert(!result.correctnessResults.some(f => f.status === 'FAIL'));
    assert(Object.keys(result.environment).length > 0);
    const aggregates = result.aggregates ?? [];
    assert.equal(aggregates.length, 9);
    for (const aggregate of aggregates) {
      const matching = result.operationResults.filter(row => row.implementationId === aggregate.implementationId && row.operation === aggregate.operation);
      const stats = aggregate.metrics.latency.statistics!;
      assert.equal(stats.count, 10);
      assert(Math.abs(stats.mean - matching.reduce((sum, row) => sum + row.statistics.median, 0) / 10) < 1e-8);
      assert(stats.confidenceInterval95 && stats.confidenceInterval95[0] <= stats.mean && stats.confidenceInterval95[1] >= stats.mean);
    }
    const comparisons = result.baselineComparisons ?? [];
    const latency = comparisons.filter(row => row.metric === 'latency');
    assert.equal(latency.length, 6);
    for (const comparison of latency) {
      assert.equal(comparison.direction, 'lower');
      assert(Math.abs(comparison.ratio! - comparison.value! / comparison.baseline!) < 1e-10);
      assert.equal(comparison.absoluteDifference, comparison.value! - comparison.baseline!);
      assert(Math.abs(comparison.percentDifference! - (comparison.ratio! - 1) * 100) < 1e-10);
    }
    assert(comparisons.some(row => row.metric === 'throughput' && row.direction === 'higher'));
    const publicKey = comparisons.find(row => row.metric === 'artifact:publicKey'
      && row.implementationId === 'pqcrypto-ml-kem-768' && row.operation === 'keygen');
    assert.equal(publicKey?.absoluteDifference, 384);
    assert.equal(publicKey?.ratio, 1184 / 800);
    for (const format of ['json', 'summary.csv', 'raw.csv', 'aggregates.csv', 'baseline.csv', 'profiling.csv', 'environment.json', 'report.html']) {
      const exported = await call(`/cryptography/experiments/${experiment.id}/export?format=${format}`);
      assert.equal(exported.status, 200, format);
      const body = await exported.text();
      assert(body.length > 30, `${format} is not empty`);
      if (format === 'json') assert.deepEqual(JSON.parse(body), result);
      if (format === 'raw.csv') assert.equal(body.trim().split('\r\n').length, 1081);
      if (format === 'summary.csv') assert.equal(body.trim().split('\r\n').length, 91);
      if (format === 'aggregates.csv') assert.equal(body.trim().split('\r\n').length, 1 + aggregates.reduce((n, group) => n + Object.keys(group.metrics).length, 0));
      if (format === 'baseline.csv') assert.equal(body.trim().split('\r\n').length, 1 + comparisons.length);
      if (format === 'profiling.csv') assert(body.includes('"userCpuTime"') && body.includes('"not-selected"'));
      if (format === 'environment.json') assert.deepEqual(JSON.parse(body).environment, result.environment);
      if (format === 'report.html') assert(body.includes('Matched baseline comparisons') && body.includes('NIST ACVP keygen'));
      console.log(`Export ${format}: ${Buffer.byteLength(body)} bytes`);
    }
    console.table(aggregates.map(row => {
      const stats = row.metrics.latency.statistics!;
      const ratio = latency.find(item => item.operation === row.operation && item.implementationId === row.implementationId)?.ratio;
      return { implementation: row.implementationId, operation: row.operation, meanOfMediansNs: stats.mean,
        ci95Ns: stats.confidenceInterval95?.map(value => Math.round(value)).join('–'), baselineRatio: ratio ?? 1,
        baselineRssMean: row.metrics.baselineRss.statistics?.mean, peakRssMean: row.metrics.peakRss.statistics?.mean,
        incrementalRssReps: row.metrics.incrementalPeakRss.availableRepetitions };
    }));
    assert.equal((await call(`/cryptography/experiments/${experiment.id}`, 'GET', undefined, otherCookie)).status, 404);
    assert.equal((await call(`/cryptography/jobs/${job.id}`, 'GET', undefined, otherCookie)).status, 404);
    assert.equal((await call(`/cryptography/experiments/${experiment.id}/export?format=baseline.csv`, 'GET', undefined, otherCookie)).status, 404);
    const sig = await json<{ id: string }>('/cryptography/experiments', 'POST', {
      name: 'Acceptance: real ML-DSA correctness and robustness', experimentType: 'security',
      configuration: { ...configuration, implementationIds: [signature.id], baselineImplementationId: signature.id,
        operations: ['keygen', 'sign', 'verify'], repetitions: 1, iterations: 3, messageSizes: [32] },
    });
    const sigJob = await json<{ id: string }>(`/cryptography/experiments/${sig.id}/run`, 'POST', {});
    runner.nudge();
    assert.equal((await awaitJob(sigJob.id)).status, 'completed');
    const sigResult = await json<Result & { securityFindings: { status: string }[] }>(`/cryptography/experiments/${sig.id}/results`);
    assert(sigResult.correctnessResults.some(f => f.test === 'NIST ACVP verify' && f.status === 'PASS'));
    assert(sigResult.securityFindings.some(f => f.status === 'PASS'));
    assert(!sigResult.securityFindings.some(f => f.status === 'FAIL'));
    for (const [family, ids, operations, sizes] of [
      ['KEM', configuration.implementationIds, configuration.operations, []],
      ['DSA', registry.items.filter(item => /^ML-DSA-(44|65|87)$/.test(item.name) && item.available).map(item => item.id), ['keygen', 'sign', 'verify'], [32]],
    ] as const) {
      assert.equal(ids.length, 3);
      const memory = await runProfile(`Acceptance: Phase 3 ${family} memory`, {
        ...configuration, implementationIds: [...ids], baselineImplementationId: ids[0],
        operations: [...operations], messageSizes: [...sizes], iterations: 40, repetitions: 2, timeoutSeconds: 45, profiling: { mode: 'memory' },
      });
      assert.equal(memory.result.operationResults.length, 18);
      assert(memory.result.aggregates?.every(group => group.metrics.latency === undefined
        && group.metrics.pythonPeakLiveBytes.statistics?.count === 2));
      assert(memory.result.baselineComparisons?.some(c => c.metric === 'pythonPeakLiveBytes' && c.ratio !== null));
      assert(memory.result.operationResults.every(row => row.profiling?.collectors.some(c =>
        c.id === 'python-tracemalloc' && Array.isArray(c.raw.topLiveFiles) && c.metrics.some(m => m.id === 'pythonPeakLiveBytes' && m.value! > 0))));
      console.table(memory.result.aggregates!.map(group => ({
        family, implementation: group.implementationId, operation: group.operation,
        tracedPythonPeakMeanBytes: group.metrics.pythonPeakLiveBytes.statistics?.mean,
        profileProcessCpuPercent: group.metrics.cpuUtilization.statistics?.mean,
        profileBatchOpsPerSecond: group.metrics.batchThroughput.statistics?.mean,
      })));
      if (family === 'KEM') {
        const incompatibleModes = await json<{ comparable: boolean; warnings: string[] }>('/cryptography/compare', 'POST', {
          experimentIds: [experiment.id, memory.id], baselineExperimentId: experiment.id,
        });
        assert.equal(incompatibleModes.comparable, false);
        assert(incompatibleModes.warnings.some(warning => warning.includes('Profiling modes')));
      }
    }
    for (const [hardwareTarget, metric, group] of [['counters', 'cpuCycles', 'cpu-architecture'], ['energy', 'energy', 'energy']] as const) {
      const available = result.profiling?.capabilities.some(cap => cap.group === group && cap.supported);
      const profile = await runProfile(`Acceptance: ${hardwareTarget} capability path`, {
        ...configuration, implementationIds: [configuration.implementationIds[0]], operations: ['keygen'],
        repetitions: 1, iterations: available ? 4000 : 12, profiling: { mode: 'hardware', hardwareTarget },
      });
      const values = profile.result.operationResults[0].profiling!.collectors.flatMap(c => c.metrics);
      const reading = values.find(m => m.id === metric)!;
      if (process.platform === 'darwin') {
        assert.equal(reading.status, 'unsupported-platform');
        assert.equal(reading.value, null);
      }
      console.log(`${hardwareTarget} ${metric}:`, reading.status, reading.value ?? '(no measurement)');
    }
    const repeat = await json<{ id: string }>('/cryptography/experiments', 'POST', {
      name: 'Acceptance: equivalent-environment repeat', experimentType: 'benchmark', configuration,
    });
    const repeatJob = await json<{ id: string }>(`/cryptography/experiments/${repeat.id}/run`, 'POST', {});
    runner.nudge();
    assert.equal((await awaitJob(repeatJob.id)).status, 'completed');
    const repeated = await json<Result>(`/cryptography/experiments/${repeat.id}/results`);
    const order = (r: Result) => r.operationResults.map(row => [row.implementationId, row.operation, row.messageBytes, row.repetition]);
    assert.deepEqual(order(repeated), order(result));
    const comparison = await json<{ items: unknown[]; comparable: boolean; warnings: string[] }>('/cryptography/compare', 'POST', {
      experimentIds: [experiment.id, repeat.id], baselineExperimentId: experiment.id,
    });
    assert.equal(comparison.items.length, 2);
    assert.equal(comparison.comparable, true, comparison.warnings.join(' '));
    const incompatible = await json<{ comparable: boolean; warnings: string[] }>('/cryptography/compare', 'POST', {
      experimentIds: [experiment.id, sig.id], baselineExperimentId: experiment.id,
    });
    assert.equal(incompatible.comparable, false);
    assert(incompatible.warnings.length > 0);
    const cancellable = await json<{ id: string }>('/cryptography/experiments', 'POST', {
      name: 'Acceptance: cancellation', experimentType: 'benchmark', configuration,
    });
    const cancelledJob = await json<{ id: string }>(`/cryptography/experiments/${cancellable.id}/run`, 'POST', {});
    await json(`/cryptography/jobs/${cancelledJob.id}/cancel`, 'POST', {});
    runner.nudge();
    assert.equal((await awaitJob(cancelledJob.id)).status, 'cancelled');
    referenceExperimentId = experiment.id;
  }
  const reviewerSignup = await call('/auth/signup', 'POST', {
    email: `reviewer-${randomUUID()}@example.test`, password: randomBytes(24).toString('base64url'),
  });
  const reviewer = await reviewerSignup.json() as { user: { id: string } };
  const reviewerCookie = reviewerSignup.headers.get('set-cookie')!.split(';')[0];
  process.env.CRYPTO_REVIEW_ADMIN_IDS = reviewer.user.id;
  const sdk = await json<{ manifest: { implementationId: string; version: string; artifactDigest: string }; artifact: { files: {path: string; content: string}[] } }>('/cryptography/research/sdk');
  const sdkId = `${sdk.manifest.implementationId}@${sdk.manifest.version}`;
  assert(!registry.items.some(item => item.id === sdkId));
  assert.equal((await call('/cryptography/research/review', 'GET', undefined, otherCookie)).status, 403);
  assert.equal((await call('/cryptography/research', 'POST', { manifest: sdk.manifest, artifact: { files: [{ path: '../adapter.py', content: 'example' }] } })).status, 400);
  assert.equal((await call('/cryptography/research', 'POST', { manifest: sdk.manifest, artifact: { files: [{ ...sdk.artifact.files[0], content: 'different bytes' }] } })).status, 400);
  const version = await json<{ id: string; state: string }>('/cryptography/research', 'POST', { manifest: sdk.manifest, artifact: sdk.artifact });
  assert.equal(version.state, 'draft');
  const versionPath = `/cryptography/research/versions/${version.id}`;
  const act = (action: string, session = cookie, note?: string) => call(`${versionPath}/actions`, 'POST', { action, ...(note ? { note } : {}) }, session);
  assert.equal((await call(versionPath + '/artifact', 'GET', undefined, otherCookie)).status, 404);
  assert.equal((await call(versionPath + '/artifact', 'GET', undefined, reviewerCookie)).status, 404);
  assert.equal((await call('/cryptography/research', 'POST', { manifest: sdk.manifest, artifact: sdk.artifact })).status, 409);
  const studio = await json<{ id: string; revision: number; validation: { valid: boolean; diagnostics: unknown[] } }>('/cryptography/research/projects', 'POST', {
    manifestText: JSON.stringify(sdk.manifest, null, 2), files: sdk.artifact.files,
  });
  assert.equal(studio.validation.valid, true, JSON.stringify(studio.validation.diagnostics));
  assert.equal((await call(`/cryptography/research/projects/${studio.id}`, 'GET', undefined, reviewerCookie)).status, 404);
  const submitted = await json<{ id: string; state: string }>(`/cryptography/research/projects/${studio.id}/submit`, 'POST', { revision: studio.revision });
  assert.equal(submitted.id, version.id);
  assert.equal(submitted.state, 'pending-review');
  assert.equal((await call(versionPath + '/artifact', 'GET', undefined, reviewerCookie)).status, 200);
  const nextDraft = await json<{ id: string }>('/cryptography/research', 'POST', {
    manifest: { ...sdk.manifest, version: '1.0.1' }, artifact: sdk.artifact,
  });
  const reviewerDetail = await (await call(versionPath, 'GET', undefined, reviewerCookie)).json();
  assert.equal(reviewerDetail.history.some((entry: { id: string }) => entry.id === nextDraft.id), false);
  const ownerDetail = await json<{ history: { id: string }[] }>(versionPath);
  assert(ownerDetail.history.some(entry => entry.id === nextDraft.id));
  process.env.CRYPTO_REVIEW_ADMIN_IDS += ',' + researcher.user.id;
  assert.equal((await act('approve', cookie, 'Self approval is forbidden')).status, 403);
  process.env.CRYPTO_REVIEW_ADMIN_IDS = reviewer.user.id;
  const customConfiguration = { ...configuration, implementationIds: [sdkId, 'cryptography-ed25519'],
    baselineImplementationId: 'cryptography-ed25519', operations: ['keygen', 'sign', 'verify'],
    messageSizes: [32], iterations: 10, repetitions: 2 };
  assert.equal((await call('/cryptography/experiments', 'POST', { name: 'Blocked unready adapter',
    experimentType: 'benchmark', configuration: customConfiguration })).status, 400);
  const ungranted = await fetch(`${process.env.CRYPTO_SERVICE_URL}/jobs`, { method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CRYPTO_SERVICE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'no-approval', experimentType: 'benchmark', configuration: customConfiguration }) });
  assert.equal(ungranted.status, 422);
  assert.equal((await act('approve', reviewerCookie, 'Reviewed pinned Ed25519 implementation and digest.')).status, 200);
  assert.equal((await act('install', reviewerCookie)).status, 200);
  assert.equal((await act('validate', reviewerCookie)).status, 200);
  for (let i = 0; i < 35; i++) {
    const check = await act('refresh-validation', reviewerCookie);
    assert.equal(check.status, 200, await check.clone().text());
    version.state = (await check.json()).state;
    if (version.state !== 'installed') break;
    await delay(400);
  }
  assert.equal(version.state, 'ready');
  const after = await json<{ items: Implementation[] }>('/cryptography/implementations');
  assert(after.items.some(item => item.id === sdkId && item.available));
  assert(!(await (await call('/cryptography/implementations', 'GET', undefined, otherCookie)).json()).items.some((item: Implementation) => item.id === sdkId));
  const custom = await runProfile('Acceptance: reviewed Ed25519 against built-in', customConfiguration);
  const provenance = custom.result.implementations.find(item => item.id === sdkId)!;
  assert.equal(provenance.manifest?.artifactDigest, sdk.manifest.artifactDigest);
  const reviewedHistory = await (await call(versionPath, 'GET', undefined, reviewerCookie)).json();
  assert.deepEqual(reviewedHistory.benchmarkHistory, []);
  assert.equal(custom.result.operationResults.length, 12);
  assert(custom.result.correctnessResults.some(f => f.implementationId === sdkId && f.status === 'PASS'));
  assert(custom.result.operationResults.every(row => row.samplesNs.length === 10));
  const customRatios = custom.result.baselineComparisons!.filter(row => row.implementationId === sdkId && row.metric === 'latency');
  assert.equal(customRatios.length, 3);
  assert(customRatios.every(row => row.ratio !== null));
  console.table(customRatios.map(row => ({ operation: row.operation, sdkNs: row.value, builtInNs: row.baseline, ratio: row.ratio })));
  console.log('Research SDK proof: immutable source digest, 12 cases, 120 measured wall/CPU pairs, real RFC 8032 checks, private baseline ratios and provenance.');
  if (!sdkOnly || securityOnly) {
    const evaluatorConfig: Configuration = {
      implementationIds: ['pqcrypto-ml-kem-512', signature.id, 'cryptography-ed25519', sdkId],
      operations: ['keygen'], messageSizes: [], iterations: 1, warmup: 64, repetitions: 2,
      randomizeOrder: true, inputSeed: 42, timeoutSeconds: 120,
      evaluation: { tests: ['conformance', 'timing', 'memory-safety', 'robustness', 'secret-handling', 'hardware-security'],
        samplesPerClass: 512, robustnessCases: 32, environment: 'local-reviewed-worker' },
    };
    const input = { name: 'Acceptance: dedicated security evidence', experimentType: 'security', configuration: evaluatorConfig };
    assert.equal((await call('/cryptography/experiments', 'POST', input, otherCookie)).status, 400);
    assert.equal((await call('/cryptography/experiments', 'POST', { ...input, experimentType: 'benchmark' })).status, 400);
    const evaluation = await json<{ id: string }>('/cryptography/experiments', 'POST', input);
    const evaluationJob = await json<{ id: string }>(`/cryptography/experiments/${evaluation.id}/run`, 'POST', {});
    runner.nudge();
    const completed = await awaitJob(evaluationJob.id);
    assert.equal(completed.status, 'completed', completed.error);
    const path = `/cryptography/experiments/${evaluation.id}`;
    const result = await json<Result>(path + '/results');
    assert.equal(result.schemaVersion, 4);
    assert.equal(result.operationResults.length, 0);
    assert.equal(result.implementations.find(i => i.id === sdkId)?.manifest?.artifactDigest, sdk.manifest.artifactDigest);
    assert.deepEqual((await db.collection<{ _id: string; result?: Result }>(CRYPTO_COLLECTIONS.jobs).findOne({ _id: evaluationJob.id }))?.result, result);
    assert.equal((await call(path + '/results', 'GET', undefined, otherCookie)).status, 404);
    const findings = result.securityEvaluation!.findings;
    assert.equal(findings.length, 28);
    assert.equal(findings.filter(f => f.status === 'NOT SUPPORTED').length, 12);
    const checks = findings.flatMap(f => f.trials.flatMap(t => t.checks ?? []));
    assert(checks.some(f => f.test === 'NIST ACVP implicit-rejection' && f.status === 'PASS'));
    assert(checks.some(f => f.test === 'NIST ACVP verify' && f.status === 'PASS'));
    assert(checks.some(f => f.implementationId === sdkId && f.test.includes('RFC 8032') && f.status === 'PASS'));
    assert(checks.every(f => f.status !== 'FAIL'));
    const timing = findings.filter(f => f.evaluator === 'timing');
    assert(timing.every(f => f.trials.length === 2 && f.trials.every(t => t.raw?.length === 1024 &&
      t.controls?.positive.raw.length === 1024 && t.controls.negative.raw.length === 1024)));
    const robust = findings.filter(f => f.evaluator === 'robustness');
    assert(robust.every(f => f.trials.flatMap(t => t.cases ?? []).length === 64));
    console.table(timing.map(f => ({ implementation: f.implementationId, classification: f.status,
      t: f.trials.map(t => t.statistics?.t?.toFixed(3)).join(', '),
      effect: f.trials.map(t => t.statistics?.cohenD?.toFixed(3)).join(', '),
      positive: f.trials.map(t => t.controls?.positive.statistics.t?.toFixed(3)).join(', '),
      negative: f.trials.map(t => t.controls?.negative.statistics.t?.toFixed(3)).join(', ') })));
    console.table(robust.map(f => ({ implementation: f.implementationId, outcome: f.observed })));
    console.log('Conformance states:', Object.fromEntries([...new Set(checks.map(f => f.status))].map(status => [status, checks.filter(f => f.status === status).length])));
    for (const format of ['json', 'security-findings.csv', 'security-raw.csv', 'report.html']) {
      const response = await call(path + '/export?format=' + format);
      assert.equal(response.status, 200, format);
      const body = await response.text();
      assert(body.length > 100);
      if (format === 'security-findings.csv') assert.equal(body.trim().split('\r\n').length, 29);
      if (format === 'security-raw.csv') assert.equal(body.trim().split('\r\n').length, 24577);
      if (format === 'json') assert.deepEqual(JSON.parse(body), result);
      if (format === 'report.html') assert(body.includes('Evidence and limitations') && body.includes(sdk.manifest.artifactDigest));
      console.log(`Security export ${format}: ${Buffer.byteLength(body)} bytes`);
    }
    const comparisonRun = await json<{ id: string }>('/cryptography/experiments', 'POST', { ...input, name: 'Acceptance: matching security evidence' });
    const comparisonJob = await json<{ id: string }>(`/cryptography/experiments/${comparisonRun.id}/run`, 'POST', {});
    runner.nudge();
    assert.equal((await awaitJob(comparisonJob.id)).status, 'completed');
    const comparison = await json<{ comparable: boolean; warnings: string[] }>('/cryptography/compare', 'POST', { experimentIds: [evaluation.id, comparisonRun.id] });
    assert(comparison.comparable, comparison.warnings.join(' '));
    console.log('PASS: dedicated security evaluations, retained evidence comparison, private version provenance and exports.');
  }
  const revocation = await json<{ id: string }>('/cryptography/experiments', 'POST', {
    name: 'Acceptance: revoke an active managed run', experimentType: 'benchmark',
    configuration: { ...customConfiguration, operations: ['verify'], iterations: 9900, repetitions: 5 },
  });
  const activeManaged = await json<{ id: string }>(`/cryptography/experiments/${revocation.id}/run`, 'POST', {});
  let reachedWorker = false;
  for (let i = 0; i < 35; i++) {
    const observed = await json<{ status: string; progress: { total: number } }>(`/cryptography/jobs/${activeManaged.id}`);
    if (observed.status === 'running' && observed.progress.total > 0) { reachedWorker = true; break; }
    if (['failed', 'cancelled', 'completed'].includes(observed.status)) break;
    await delay(125);
  }
  assert(reachedWorker, 'Managed run must reach the worker before testing revocation.');
  assert.equal((await act('disable', reviewerCookie, 'Audit revocation test')).status, 200);
  const revoked = await awaitJob(activeManaged.id);
  assert.equal(revoked.status, 'failed');
  assert.match(revoked.error ?? '', /approval was withdrawn/);
  const workerRevoked = await fetch(`${process.env.CRYPTO_SERVICE_URL}/jobs/${activeManaged.id}`, {
    headers: { Authorization: `Bearer ${process.env.CRYPTO_SERVICE_TOKEN}` },
  }).then(response => response.json());
  assert.equal(workerRevoked.status, 'cancelled');
  assert.equal((await call(`/cryptography/experiments/${custom.id}/run`, 'POST', {})).status, 400);
  const historical = await call(`/cryptography/experiments/${custom.id}/export?format=json`);
  assert.equal(historical.status, 200);
  assert.equal((await historical.json()).implementations.find((item: Implementation) => item.id === sdkId).manifest.artifactDigest, sdk.manifest.artifactDigest);
  assert.equal((await act('archive')).status, 200);
  if (!serve && referenceExperimentId) {
    const exited = once(worker, 'exit');
    worker.kill('SIGTERM');
    await exited;
    const offline = await json<{ connected: boolean }>('/cryptography/health');
    assert.equal(offline.connected, false);
    assert.equal((await call(`/cryptography/experiments/${referenceExperimentId}/results`)).status, 200);
    assert.equal((await call('/health')).status, 200, 'Core platform remains healthy with crypto offline.');
    assert.equal((await call(`/cryptography/experiments/${referenceExperimentId}/run`, 'POST', {})).status, 503);
  }
  if (!sdkOnly) console.log('PASS: Phase 3 standard ML-KEM, ML-KEM/ML-DSA memory modes, counter and energy capability paths, MongoDB persistence, eight exports, ownership, comparisons and cancellation.');
  if (!serve && !sdkOnly) console.log('PASS: worker outage preserves stored results and core platform health; new execution is disabled.');
  }
  if (serve) {
    console.log('Disposable acceptance API retained at http://127.0.0.1:3002. Use a new test account in the UI. Ctrl+C stops the API, worker and temporary MongoDB.');
    await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]);
  }
} finally {
  await runner?.stop();
  if (httpServer) await new Promise<void>(resolve => httpServer?.close(() => resolve()));
  await mongoClient?.close();
  await mongo?.stop();
  if (worker.pid && worker.exitCode == null && worker.signalCode == null) {
    const exited = once(worker, 'exit');
    worker.kill('SIGTERM');
    const killTimer = setTimeout(() => worker.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(killTimer);
  }
}
