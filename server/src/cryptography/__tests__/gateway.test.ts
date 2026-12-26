import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, type Db } from 'mongodb';
import { createCryptographyRouter } from '../router.js';
import { createCryptoRepository, ensureCryptoIndexes } from '../repository.js';
import { createCryptoJobRunner } from '../runner.js';
import { CryptoError } from '../config.js';
import { checkCatalog, configuration, resultInput } from '../validation.js';
import { comparableEnvironment, compareResults, csvCell, exportResult } from '../exports.js';
import type { Configuration, Experiment, Implementation, Result } from '../types.js';

const config: Configuration = { implementationIds: ['kem'], operations: ['keygen'], warmup: 0, iterations: 2, repetitions: 1, messageSizes: [], randomizeOrder: false, inputSeed: 42, timeoutSeconds: 120 };
const implementation: Implementation = { id: 'kem', algorithmId: 'kem', name: 'KEM', category: 'kem', family: 'lattice', parameterSet: '512', standardization: 'FIPS', securityClaim: 'category 1', library: 'test', libraryVersion: '1', language: 'Python', operations: ['keygen'], available: true, custom: false, sourceReference: 'reviewed', sourceRevision: 'abc', optimization: 'reference', artifactSizes: {}, contractVersion: 1 };
const result: Result = { schemaVersion: 1, engineVersion: '1', configuration: config, environment: { cpu: 'same', timestamp: 'one', workerId: 'one' }, implementations: [implementation], operationResults: [], correctnessResults: [], securityFindings: [], startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() };
let mongod: MongoMemoryServer, client: MongoClient, db: Db;
beforeAll(async () => { mongod = await MongoMemoryServer.create(); client = await new MongoClient(mongod.getUri()).connect(); db = client.db('crypto-tests'); await ensureCryptoIndexes(db); }, 180000);
afterAll(async () => { await client?.close(); await mongod?.stop(); vi.unstubAllEnvs(); });
beforeEach(async () => { for (const collection of await db.collections()) await collection.deleteMany({}); vi.stubEnv('ENABLE_CRYPTOGRAPHY_LAB', 'true'); vi.stubEnv('CRYPTO_MAX_CONCURRENT_JOBS', '2'); });
const input = { name: 'Private', description: '', experimentType: 'benchmark' as const, configuration: config };
function app(service = { catalog: async () => [implementation], request: vi.fn(async () => ({ status: 'ok', engineVersion: '1', workers: { total: 1, active: 0, available: 1 } })) }) {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { if (req.get('test-owner')) req.user = { id: req.get('test-owner')!, email: 'test@example.com' }; next(); });
  app.use('/crypto', createCryptographyRouter(db, { service: service as never })); return app;
}
describe('gateway', () => {
  it('requires authentication and CSRF and keeps experiments owner private', async () => {
    const api = app();
    expect((await request(api).get('/crypto/health')).status).toBe(401);
    expect((await request(api).post('/crypto/experiments').set('test-owner', 'a').send(input)).status).toBe(403);
    const created = await request(api).post('/crypto/experiments').set('test-owner', 'a').set('X-Crypto-Request', '1').send(input);
    expect(created.status).toBe(201);
    expect((await request(api).get(`/crypto/experiments/${created.body.id}`).set('test-owner', 'b')).status).toBe(404);
    expect((await request(api).get('/crypto/experiments').set('test-owner', 'a')).body.total).toBe(1);
  });
  it('returns persisted experiments during independent service failure', async () => {
    const repo = createCryptoRepository(db); await repo.create('a', input);
    const api = app({ catalog: async () => { throw Error('offline'); }, request: vi.fn(async () => { throw Error('secret'); }) });
    expect((await request(api).get('/crypto/health').set('test-owner', 'a')).body.connected).toBe(false);
    expect((await request(api).get('/crypto/experiments').set('test-owner', 'a')).body.total).toBe(1);
  });
  it('lists retained results independently of newer drafts and failed reruns', async () => {
    const repo = createCryptoRepository(db);
    const saved = await repo.create('a', { ...input, name: 'Two algorithms [comparison]' });
    await repo.enqueue('a', saved.id, [implementation]);
    await repo.finish((await repo.claim())!, 'completed', result);
    await repo.enqueue('a', saved.id, [implementation]);
    await repo.finish((await repo.claim())!, 'failed');
    const newer = await repo.create('a', input);
    await repo.experiments.updateOne({ _id: newer.id }, { $set: { updatedAt: '2099-01-01' } });
    const api = request(app());
    const response = await api.get('/crypto/experiments?retained=true&limit=1').set('test-owner', 'a');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ total: 1, items: [{ id: saved.id, status: 'failed' }] });
    expect((await api.get('/crypto/experiments?retained=true').set('test-owner', 'b')).body).toEqual({ total: 0, items: [] });
    const searched = await api.get('/crypto/experiments?retained=true&q=%5Bcomparison%5D').set('test-owner', 'a');
    expect(searched.body.total).toBe(1);
    const loaded = await api.post('/crypto/compare').set('test-owner', 'a').set('X-Crypto-Request', '1').send({ experimentIds: [saved.id] });
    expect(loaded.status).toBe(200);
    expect(loaded.body.items[0]).toMatchObject({ experiment: { id: saved.id }, result });
  });
});
describe('research studio projects', () => {
  const source = `class Adapter(SignatureAdapter):
    def metadata(self): return {}
    def keygen(self): return binding.keygen()
    def sign(self, secret, message): return binding.sign(secret, message)
    def verify(self, public, message, signature): return binding.verify(public, message, signature)
    def key_sizes(self, pair): return binding.key_sizes(pair)
`;
  const manifest = { schemaVersion: 1, contractVersion: 1, name: 'Test adapter', algorithmName: 'Research signature',
    implementationId: 'research-studio-test', algorithmId: 'studio-signature', version: '1.0.0', classification: 'experimental',
    category: 'signature', family: 'Test', language: 'Python', author: 'Researcher', license: 'MIT', parameterSet: 'Local test',
    sourceReference: 'https://example.test/sdk', sourceRevision: 'test', operations: ['keygen', 'sign', 'verify'],
    dependencies: [], build: 'Python adapter', targetOS: ['linux'], targetArch: ['arm64'], description: 'Static test fixture',
    resources: { memoryMiB: 128, timeoutSeconds: 30 }, references: [], securityClaims: '' };
  const draft = { manifestText: JSON.stringify(manifest), files: [{ path: 'adapter.py', content: source }] };
  const path = '/crypto/research/projects';

  it('persists incomplete projects privately, validates edits, and creates immutable review snapshots', async () => {
    const api = request(app());
    const write = (r: ReturnType<typeof api.post>, actor = 'researcher') => r.set('test-owner', actor).set('X-Crypto-Request', '1');
    expect((await api.post(path).send(draft)).status).toBe(401);
    expect((await api.post(path).set('test-owner', 'researcher').send(draft)).status).toBe(403);
    const created = await write(api.post(path)).send({ manifestText: '{', files: [] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.validation.valid).toBe(false);
    const project = `${path}/${created.body.id}`;
    vi.stubEnv('CRYPTO_REVIEW_ADMIN_IDS', 'reviewer');
    expect((await api.get(project).set('test-owner', 'reviewer')).status).toBe(404);
    expect((await write(api.patch(project), 'reviewer').send({ ...draft, revision: 1 })).status).toBe(404);
    expect((await write(api.post(path), 'reviewer').send({ ...draft, origin: { type: 'project', id: created.body.id } })).status).toBe(404);
    expect((await write(api.post(`${project}/submit`)).send({ revision: 1 })).status).toBe(400);
    const edited = await write(api.patch(project)).send({ ...draft, revision: 1 });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.validation.valid, JSON.stringify(edited.body.validation)).toBe(true);
    expect((await write(api.patch(project)).send({ ...draft, revision: 1 })).status).toBe(409);
    expect((await write(api.post(`${project}/submit`), 'reviewer').send({ revision: 2 })).status).toBe(404);
    const submitted = await write(api.post(`${project}/submit`)).send({ revision: 2 });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    expect(submitted.body.state).toBe('pending-review');
    expect(submitted.body.manifest.artifactDigest).toBe(edited.body.validation.digest);
    expect((await write(api.post(`${project}/submit`)).send({ revision: 2 })).body.id).toBe(submitted.body.id);
    const next = await write(api.patch(project)).send({ ...draft, revision: 2, files: [{ path: 'adapter.py', content: `${source}\n# revised\n` }] });
    expect(next.body.revision).toBe(3);
    expect((await write(api.post(`${project}/submit`)).send({ revision: 3 })).status).toBe(409);
    const versionPath = `/crypto/research/versions/${submitted.body.id}`;
    expect((await api.get(`${versionPath}/artifact`).set('test-owner', 'reviewer')).body.files).toEqual(draft.files);
    expect((await api.get(versionPath).set('test-owner', 'researcher')).body.executionAvailable).toBe(false);
    const revised = await write(api.patch(project)).send({ manifestText: JSON.stringify({ ...manifest, version: '1.0.1' }), files: next.body.files, revision: 3 });
    const newVersion = await write(api.post(`${project}/submit`)).send({ revision: revised.body.revision });
    expect(newVersion.body.id).not.toBe(submitted.body.id);
    expect(newVersion.body.manifest.artifactDigest).not.toBe(submitted.body.manifest.artifactDigest);
    expect((await api.get(versionPath).set('test-owner', 'researcher')).body.history).toHaveLength(2);
  });

  it('reports source lines, incompatible signatures, missing operations and stubs', async () => {
    const files = [{ path: 'adapter.py', content: `class Adapter(SignatureAdapter):\n    async def keygen(self): return 1\n    def sign(self, secret, message): raise NotImplementedError()\n` },
      { path: 'syntax.py', content: 'def unfinished(\n' }];
    const response = await request(app()).post(path).set('test-owner', 'a').set('X-Crypto-Request', '1').send({ ...draft, files });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body.validation.methods).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'keygen', status: 'incompatible', path: 'adapter.py', line: 2 }),
      expect.objectContaining({ name: 'sign', status: 'stub', line: 3 }),
      expect.objectContaining({ name: 'verify', status: 'missing' }),
    ]));
    expect(response.body.validation.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'syntax.py', line: expect.any(Number) })]));
  });
});
describe('durable repository and runner', () => {
  it('persists a completed immutable result and final worker progress', async () => {
    const repo = createCryptoRepository(db), e = await repo.create('a', input), job = await repo.enqueue('a', e.id, [implementation]);
    const service = { catalog: async () => [implementation], request: async <T>() => ({ id: job.id, status: 'completed', progress: { completed: 2, total: 2 }, result } as T) };
    await createCryptoJobRunner(db, { service }).tick();
    const stored = await repo.job('a', job.id);
    expect(stored.status).toBe('completed'); expect(stored.progress).toEqual({ completed: 2, total: 2 });
    expect(await repo.latestResult('a', e.id)).toEqual(result);
  });
  it('atomically prevents duplicate active jobs and permits one lease claim', async () => {
    const repo = createCryptoRepository(db), e = await repo.create('a', input);
    const attempts = await Promise.allSettled([repo.enqueue('a', e.id, [implementation]), repo.enqueue('a', e.id, [implementation])]);
    expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1);
    const claims = await Promise.all([repo.claim(), repo.claim()]); expect(claims.filter(Boolean)).toHaveLength(1);
  });
  it('shares one slot across experiment types and holds it during worker cleanup', async () => {
    const repo = createCryptoRepository(db);
    const experiments = await Promise.all((['benchmark', 'security', 'protocol'] as const).map(experimentType =>
      repo.create('a', { ...input, name: experimentType, experimentType })));
    const attempts = await Promise.all(experiments.map(experiment =>
      repo.enqueue('a', experiment.id, [implementation]).catch(error => error)));
    expect(attempts.filter(attempt => attempt.errorCode === 'CRYPTO_ACTIVE_JOB')).toHaveLength(2);
    const first = (await repo.claim())!;
    const api = request(app());
    const path = '/crypto/jobs/active';
    expect((await api.get(path)).status).toBe(401);
    expect((await api.get(path).set('test-owner', 'b')).body).toEqual({ job: null });
    expect((await api.get(path).set('test-owner', 'a')).body.job).toMatchObject({ id: first.id, status: 'queued' });
    await repo.finish(first, 'failed', undefined, 'Worker offline', true);
    expect((await api.get(path).set('test-owner', 'a')).body.job.status).toBe('cancelling');
    await expect(repo.enqueue('a', experiments[0].id, [implementation])).rejects.toMatchObject({ errorCode: 'CRYPTO_ACTIVE_JOB' });
    // Pending cleanup is scheduled after finish; advance the lease clock for this test.
    await repo.jobs.updateOne({ _id: first.id }, { $set: { nextPollAt: new Date(0) } });
    await createCryptoJobRunner(db, { service: { catalog: async () => [], request: async <T>() => ({} as T) } }).tick();
    expect((await api.get(path).set('test-owner', 'a')).body).toEqual({ job: null });
    await expect(repo.enqueue('a', experiments[0].id, [implementation])).resolves.toMatchObject({ active: true });
    const otherOwner = await repo.create('b', input);
    await expect(repo.enqueue('b', otherOwner.id, [implementation])).resolves.toMatchObject({ ownerId: 'b' });
  });
  it('recovers expired leases and retains earlier successful results after a failed run', async () => {
    const repo = createCryptoRepository(db), e = await repo.create('a', input);
    await repo.enqueue('a', e.id, [implementation]); const job = (await repo.claim())!;
    await repo.jobs.updateOne({ _id: job.id }, { $set: { leaseUntil: new Date(0) } });
    const recovered = (await repo.claim())!; expect(recovered.leaseToken).not.toBe(job.leaseToken);
    await repo.finish(recovered, 'completed', result);
    await repo.enqueue('a', e.id, [implementation]); await repo.finish((await repo.claim())!, 'failed');
    expect((await repo.latestResult('a', e.id)).engineVersion).toBe('1');
  });
  it('does not redispatch a lost worker job and records bounded lifecycle logs', async () => {
    const repo = createCryptoRepository(db), e = await repo.create('a', input), job = await repo.enqueue('a', e.id, [implementation]);
    await repo.jobs.updateOne({ _id: job.id }, { $set: { startedAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 10000) } });
    const remote = vi.fn(async (_path: string) => { throw new CryptoError(404, 'LOST', 'lost'); });
    const runner = createCryptoJobRunner(db, { service: { request: remote, catalog: async () => [] } }); await runner.tick();
    expect(remote).toHaveBeenCalledTimes(1); expect(remote.mock.calls[0][0]).toBe(`/jobs/${job.id}`);
    const stored = await repo.job('a', job.id); expect(stored.status).toBe('failed'); expect(stored.logs).toContain('Job failed.');
  });
  it('keeps cancellation active until propagation succeeds and only TTLs settled deleted work', async () => {
    const repo = createCryptoRepository(db), e = await repo.create('a', input), job = await repo.enqueue('a', e.id, [implementation]);
    await repo.jobs.updateOne({ _id: job.id }, { $set: { startedAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 10000), cancelRequested: true } });
    const runner = createCryptoJobRunner(db, { service: { request: async () => { throw Error('offline'); }, catalog: async () => [] } });
    await runner.tick(); expect((await repo.job('a', job.id)).active).toBe(true);
    await repo.remove('a', e.id); await repo.cleanupDeleted(); expect((await repo.experiments.findOne({ _id: e.id }))?.expiresAt).toBeUndefined();
    await repo.jobs.updateOne({ _id: job.id }, { $set: { active: false, cancelPending: false } }); await repo.cleanupDeleted();
    expect((await repo.experiments.findOne({ _id: e.id }))?.expiresAt).toBeInstanceOf(Date);
  });
});
describe('validation and exports', () => {
  it('retains legacy results and exports without inventing v2 values', () => {
    const experiment = { ...input, id: 'legacy' } as Experiment;
    expect(resultInput(result, config)).toEqual(result);
    expect(exportResult(experiment, result, 'summary.csv').body).not.toContain('baselineRssBytes');
    expect(() => exportResult(experiment, result, 'baseline.csv')).toThrow('does not contain measurements');
    expect(() => resultInput({ ...result, schemaVersion: 2 }, config)).toThrow('invalid result');
    expect(csvCell(-25.5)).toBe('"-25.5"');
    expect(csvCell('-25.5')).toBe('"\'-25.5"');
  });
  it('accepts a schema 2 case and retains its historical CSV layout', () => {
    const stats = { count: 2, min: 4, max: 4, mean: 4, median: 4, stddev: 0, variance: 0,
      q1: 4, q3: 4, iqr: 0, p90: 4, p95: 4, p99: 4, confidenceInterval95: null,
      standardError: null, coefficientOfVariation: 0, medianAbsoluteDeviation: 0,
      inferenceStatus: 'correlated-operation-samples', stability: 'descriptive-only' };
    const previous: Result = { ...result, methodologyVersion: 'case-process-v2', schemaVersion: 2,
      operationResults: [{ implementationId: 'kem', operation: 'keygen', messageBytes: null, repetition: 1,
        samplesNs: [4, 4], cpuSamplesNs: [4, 4], statistics: stats, cpuStatistics: stats, processId: 123,
        executionOrder: 1, warmupCount: 0, baselineRssBytes: 1024, peakMemoryBytes: 1536,
        incrementalPeakRssBytes: 512, operationsPerSecond: 250000000, artifactSizes: {}, successCount: 2, failureCount: 0 }],
      aggregates: [{ implementationId: 'kem', operation: 'keygen', messageBytes: null,
        repetitions: 1, successCount: 2, failureCount: 0, metrics: {} }], baselineComparisons: [] };
    const experiment = { ...input, id: 'legacy-v2' } as Experiment;
    expect(resultInput(previous, config)).toEqual(previous);
    expect(exportResult(experiment, previous, 'summary.csv').body).toContain('baselineRssBytes');
    expect(exportResult(experiment, previous, 'summary.csv').body).not.toContain('measurementMode');
    expect(() => exportResult(experiment, previous, 'profiling.csv')).toThrow('does not contain measurements');
  });
  it('enforces one profiling target and explicit CPU bounds', () => {
    expect(configuration({ ...config, profiling: { mode: 'hardware', hardwareTarget: 'counters', cpu: 2 } }).profiling)
      .toEqual({ mode: 'hardware', hardwareTarget: 'counters', cpu: 2 });
    expect(() => configuration({ ...config, profiling: { mode: 'memory', hardwareTarget: 'energy' } })).toThrow();
    expect(() => configuration({ ...config, profiling: { mode: 'hardware' } })).toThrow();
    expect(() => configuration({ ...config, profiling: { mode: 'standard', cpu: 4096 } })).toThrow();
  });
  it('rejects oversized results and mismatched immutable configuration', () => {
    vi.stubEnv('CRYPTO_MAX_RESULT_BYTES', '1024');
    expect(() => resultInput({ ...result, environment: { payload: 'x'.repeat(2000) } }, config)).toThrow('persistence limit');
    vi.stubEnv('CRYPTO_MAX_RESULT_BYTES', '10485760');
    expect(() => resultInput({ ...result, configuration: { ...config, inputSeed: 7 } }, config)).toThrow('invalid result');
  });
  it('aligns key agreement dimensions and aggregate sample budgets', () => {
    expect(checkCatalog(config, [{ ...implementation, category: 'key-agreement' }])).toHaveLength(1);
    expect(() => configuration({ ...config, iterations: 10000, warmup: 1, repetitions: 10 })).toThrow();
    expect(configuration({ ...config, iterations: 10000, repetitions: 2, messageSizes: [0, 1, 2, 3, 4, 5, 6, 7] }).iterations).toBe(10000);
  });
  it('escapes formulas and HTML and compares scientific environment without volatile identifiers', () => {
    expect(csvCell(' =HYPERLINK("evil")')).toContain("'");
    const experiment = { ...input, id: 'id', ownerId: 'a', status: 'completed', rowVersion: 1, createdAt: '', updatedAt: '', module: 'cryptography' } as Experiment;
    expect(exportResult({ ...experiment, name: '<script>alert(1)</script>' }, result, 'report.html').body).not.toContain('<script>');
    const second = { ...result, environment: { cpu: 'same', timestamp: 'two', workerId: 'two' } };
    expect(compareResults([{ experiment, result }, { experiment: { ...experiment, id: 'two' }, result: second }]).comparable).toBe(true);
    const otherAlgorithm = { ...second, implementations: [{ ...implementation, id: 'other-kem', library: 'other' }] };
    expect(compareResults([{ experiment, result }, { experiment, result: otherAlgorithm }])).toMatchObject({ comparable: false, workloadMatched: true });
    expect(comparableEnvironment({ cpu: 'different', workerId: 'x' })).toEqual({ cpu: 'different' });
    expect(compareResults([{ experiment, result }, { experiment, result: { ...second, environment: { cpu: 'different' } } }]).comparable).toBe(false);
  });
});
