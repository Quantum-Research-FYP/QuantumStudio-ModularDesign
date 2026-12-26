import { randomUUID } from 'node:crypto';
import { type Db, MongoServerError } from 'mongodb';
import { cryptoConfig, CryptoError, missing } from './config.js';
import type { Experiment, Implementation, Job, Registration, Result } from './types.js';
import { ensureResearchIndexes } from './research.js';
import { ensureStudioIndexes } from './studio-projects.js';

export const CRYPTO_COLLECTIONS = {
  experiments: 'cryptography_experiments', jobs: 'cryptography_jobs',
  registrations: 'cryptography_registrations', rates: 'cryptography_rate_limits', catalog: 'cryptography_catalog',
} as const;
export type ExperimentDoc = Experiment & { _id: string; quotaSlot: number; deletedAt: Date | null; expiresAt?: Date };
export type JobDoc = Job & {
  _id: string; ownerId: string; experimentId: string; active: boolean; quotaSlot: number; runNumber: number; holdsRunSlot?: boolean;
  snapshot: Pick<Experiment, 'name' | 'description' | 'configuration' | 'experimentType'> & { implementations: Implementation[] };
  cancelRequested: boolean; cancelPending: boolean; leaseToken?: string; leaseUntil: Date;
  nextPollAt: Date; deadlineAt?: Date; expiresAt?: Date;
};
type RegistrationDoc = Registration & { _id: string; ownerId: string; createdAt: string };
const duplicate = (error: unknown): error is MongoServerError => error instanceof MongoServerError && error.code === 11000;

export async function ensureCryptoIndexes(db: Db) {
  const e = db.collection(CRYPTO_COLLECTIONS.experiments), j = db.collection(CRYPTO_COLLECTIONS.jobs);
  await e.createIndex({ ownerId: 1, updatedAt: -1 });
  await e.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await j.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await e.createIndex({ ownerId: 1, quotaSlot: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });
  await j.createIndex({ experimentId: 1 }, { unique: true, partialFilterExpression: { active: true } });
  await j.createIndex({ ownerId: 1, quotaSlot: 1 }, { unique: true, partialFilterExpression: { active: true } });
  await j.createIndex({ ownerId: 1, holdsRunSlot: 1 }, { unique: true, partialFilterExpression: { holdsRunSlot: true } });
  await j.createIndex({ experimentId: 1, runNumber: 1 }, { unique: true });
  await j.createIndex({ active: 1, nextPollAt: 1, leaseUntil: 1 });
  await j.createIndex({ cancelPending: 1, nextPollAt: 1, leaseUntil: 1 });
  await j.createIndex({ ownerId: 1, experimentId: 1, status: 1, finishedAt: -1 });
  await db.collection(CRYPTO_COLLECTIONS.registrations).createIndex({ ownerId: 1, implementationId: 1 }, { unique: true });
  await db.collection(CRYPTO_COLLECTIONS.rates).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  // createIndex also durably creates the collections, including an initially empty catalog.
  await db.collection(CRYPTO_COLLECTIONS.catalog).createIndex({ updatedAt: 1 });
  await ensureResearchIndexes(db);
  await ensureStudioIndexes(db);
}

export function publicExperiment(doc: ExperimentDoc): Experiment {
  const { _id, quotaSlot: _quotaSlot, deletedAt: _deletedAt, expiresAt: _expiresAt, ...experiment } = doc;
  return experiment;
}
export function publicJob(doc: JobDoc): Job {
  return {
    id: doc.id, experimentId: doc.experimentId, status: doc.status, progress: doc.progress,
    createdAt: doc.createdAt, startedAt: doc.startedAt, finishedAt: doc.finishedAt,
    error: doc.error, logs: doc.logs, ...(doc.result ? { result: doc.result } : {}),
  };
}

const runInProgress = () => new CryptoError(409, 'CRYPTO_ACTIVE_JOB', 'You can run one cryptography test at a time. Wait for your current run to finish or cancel it.');

export function createCryptoRepository(db: Db) {
  const experiments = db.collection<ExperimentDoc>(CRYPTO_COLLECTIONS.experiments);
  const jobs = db.collection<JobDoc>(CRYPTO_COLLECTIONS.jobs);
  const registrations = db.collection<RegistrationDoc>(CRYPTO_COLLECTIONS.registrations);
  const rates = db.collection<{ _id: string; count: number; expiresAt: Date }>(CRYPTO_COLLECTIONS.rates);
  const catalog = db.collection<{ _id: string; items: Implementation[]; updatedAt: string }>(CRYPTO_COLLECTIONS.catalog);

  async function experiment(ownerId: string, id: string) {
    const doc = await experiments.findOne({ _id: id, ownerId, deletedAt: null });
    if (!doc) throw missing();
    return doc;
  }
  async function job(ownerId: string, id: string) {
    const doc = await jobs.findOne({ _id: id, ownerId });
    if (!doc) throw missing();
    await experiment(ownerId, doc.experimentId);
    return doc;
  }
  function activeRun(ownerId: string) {
    // Include pending worker cleanup and jobs created before per-user slots were introduced.
    return jobs.findOne({ ownerId, $or: [{ active: true }, { cancelPending: true }] });
  }
  return {
    experiments, jobs, registrations, experiment, job, activeRun,
    async cleanupDeleted() {
      const deleted = await experiments.find({ deletedAt: { $ne: null }, expiresAt: { $exists: false } }).limit(100).toArray();
      for (const exp of deleted) {
        // Keep cancellation records until the service acknowledges cancellation. Never TTL active work.
        if (await jobs.findOne({ experimentId: exp.id, $or: [{ active: true }, { cancelPending: true }] })) continue;
        const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        await jobs.updateMany({ experimentId: exp.id, active: false, cancelPending: false }, { $set: { expiresAt } });
        await experiments.updateOne({ _id: exp.id, deletedAt: { $ne: null } }, { $set: { expiresAt } });
      }
    },
    async rate(ownerId: string, kind: string, limit: number) {
      const minute = Math.floor(Date.now() / 60000), id = `${ownerId}:${kind}:${minute}`;
      // Fixed-window counters are shared across all gateway instances.
      try {
        await rates.updateOne({ _id: id }, { $setOnInsert: { count: 0, expiresAt: new Date((minute + 2) * 60000) } }, { upsert: true });
      } catch (error) { if (!duplicate(error)) throw error; }
      const result = await rates.updateOne({ _id: id, count: { $lt: limit } }, { $inc: { count: 1 } });
      if (!result.modifiedCount) throw new CryptoError(429, 'CRYPTO_RATE_LIMIT', 'Request limit reached. Try again in a minute.');
    },
    async create(ownerId: string, input: Pick<Experiment, 'name' | 'description' | 'experimentType' | 'configuration'>) {
      const id = randomUUID(), now = new Date().toISOString();
      for (let quotaSlot = 0; quotaSlot < cryptoConfig().maxExperiments; quotaSlot++) {
        const doc: ExperimentDoc = { ...input, id, _id: id, ownerId, quotaSlot, deletedAt: null, status: 'draft', rowVersion: 1, createdAt: now, updatedAt: now, module: 'cryptography' };
        try { await experiments.insertOne(doc); return doc; } catch (error) { if (!duplicate(error)) throw error; }
      }
      throw new CryptoError(429, 'CRYPTO_EXPERIMENT_QUOTA', 'Private experiment quota reached.');
    },
    async rename(ownerId: string, id: string, name: string, rowVersion: number) {
      await experiment(ownerId, id);
      const doc = await experiments.findOneAndUpdate({ _id: id, ownerId, deletedAt: null, rowVersion }, { $set: { name, updatedAt: new Date().toISOString() }, $inc: { rowVersion: 1 } }, { returnDocument: 'after' });
      if (!doc) throw new CryptoError(409, 'CRYPTO_VERSION_CONFLICT', 'Experiment changed. Reload before editing.');
      return doc;
    },
    async remove(ownerId: string, id: string) {
      await experiment(ownerId, id);
      await experiments.updateOne({ _id: id, ownerId, deletedAt: null }, { $set: { deletedAt: new Date() } });
      await jobs.updateMany({ experimentId: id, ownerId, active: true }, { $set: { cancelRequested: true, nextPollAt: new Date() } });
    },
    async enqueue(ownerId: string, id: string, implementations: Implementation[]) {
      const exp = await experiment(ownerId, id);
      if (await activeRun(ownerId)) throw runInProgress();
      const runNumber = await jobs.countDocuments({ experimentId: id });
      if (runNumber >= cryptoConfig().maxRuns) throw new CryptoError(429, 'CRYPTO_RUN_QUOTA', 'Run history quota reached. Create a new experiment.');
      const jobId = randomUUID();
      const doc: JobDoc = {
        _id: jobId, id: jobId, ownerId, experimentId: id, status: 'queued', active: true, holdsRunSlot: true, quotaSlot: 0, runNumber,
        snapshot: { name: exp.name, description: exp.description, experimentType: exp.experimentType, configuration: exp.configuration, implementations },
        progress: { completed: 0, total: 0 }, createdAt: new Date().toISOString(), logs: ['Job queued.'],
        cancelRequested: false, cancelPending: false, leaseUntil: new Date(0), nextPollAt: new Date(),
      };
      try { await jobs.insertOne(doc); }
      catch (error) {
        if (!duplicate(error)) throw error;
        if (error.keyPattern?.runNumber) throw new CryptoError(409, 'CRYPTO_RUN_CONFLICT', 'The run history changed. Try starting the experiment again.');
        throw runInProgress();
      }
      await experiments.updateOne({ _id: id, ownerId, deletedAt: null }, { $set: { status: 'queued', latestJobId: jobId, updatedAt: new Date().toISOString() }, $inc: { rowVersion: 1 } });
      return doc;
    },
    async cancel(ownerId: string, id: string) {
      const existing = await job(ownerId, id);
      if (!existing.active) return existing;
      await jobs.updateOne({ _id: id, ownerId, active: true }, { $set: { cancelRequested: true, nextPollAt: new Date() }, $push: { logs: { $each: ['Cancellation requested.'], $slice: -100 } } });
      return (await jobs.findOne({ _id: id, ownerId }))!;
    },
    async latestResult(ownerId: string, id: string): Promise<Result> {
      await experiment(ownerId, id);
      const successful = await jobs.findOne({ experimentId: id, ownerId, status: 'completed' }, { sort: { finishedAt: -1 } });
      if (!successful?.result) throw new CryptoError(404, 'CRYPTO_RESULT_NOT_FOUND', 'No successful result is available.');
      return successful.result;
    },
    async claim(now = new Date()) {
      return jobs.findOneAndUpdate({ $or: [{ active: true }, { cancelPending: true }], leaseUntil: { $lte: now }, nextPollAt: { $lte: now } }, { $set: { leaseToken: randomUUID(), leaseUntil: new Date(now.getTime() + cryptoConfig().leaseMs) } }, { sort: { nextPollAt: 1 }, returnDocument: 'after' });
    },
    async release(doc: JobDoc, changes: Partial<JobDoc> = {}, delayMs = 1000) {
      await jobs.updateOne({ _id: doc.id, leaseToken: doc.leaseToken }, { $set: { ...changes, leaseUntil: new Date(0), nextPollAt: new Date(Date.now() + delayMs) }, $unset: { leaseToken: '' } });
    },
    async finish(doc: JobDoc, status: 'completed' | 'failed' | 'cancelled', result?: Result, error?: string, cancelPending = false) {
      const finishedAt = new Date().toISOString();
      const updated = await jobs.updateOne({ _id: doc.id, active: true, leaseToken: doc.leaseToken, ...(status === 'completed' ? { cancelRequested: false } : {}) }, {
        $set: { status, active: false, holdsRunSlot: cancelPending && doc.holdsRunSlot === true, finishedAt, cancelPending, ...(result ? { result } : {}), ...(error ? { error } : {}), leaseUntil: new Date(0), nextPollAt: new Date(Date.now() + 1000) }, $unset: { leaseToken: '' }, $push: { logs: { $each: [`Job ${status}.`], $slice: -100 } },
      });
      if (updated.modifiedCount) await experiments.updateOne({ _id: doc.experimentId, latestJobId: doc.id, deletedAt: null }, { $set: { status, updatedAt: finishedAt }, $inc: { rowVersion: 1 } });
      return updated.modifiedCount === 1;
    },
    async register(ownerId: string, input: Registration) {
      const id = `${ownerId}:${input.implementationId}`;
      await registrations.updateOne({ _id: id }, { $set: input, $setOnInsert: { ownerId, createdAt: new Date().toISOString() } }, { upsert: true });
      return { ...input, id: input.implementationId };
    },
    async cacheCatalog(items: Implementation[]) { await catalog.updateOne({ _id: 'reviewed' }, { $set: { items, updatedAt: new Date().toISOString() } }, { upsert: true }); },
    async cachedCatalog() { return (await catalog.findOne({ _id: 'reviewed' }))?.items ?? []; },
  };
}
