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
    expect(comparableEnvironment({ cpu: 'different', workerId: 'x' })).toEqual({ cpu: 'different' });
    expect(compareResults([{ experiment, result }, { experiment, result: { ...second, environment: { cpu: 'different' } } }]).comparable).toBe(false);
  });
});
