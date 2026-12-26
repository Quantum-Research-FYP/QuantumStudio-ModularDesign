import type { Db } from 'mongodb';
import { cryptoConfig, CryptoError } from './config.js';
import { createCryptoRepository, type JobDoc } from './repository.js';
import { createCryptoService, type CryptoService } from './service.js';
import { resultInput } from './validation.js';
import type { Job } from './types.js';
import { managedKey, researchRepository } from './research.js';

export function createCryptoJobRunner(db: Db, options: { service?: CryptoService; pollIntervalMs?: number } = {}) {
  const repo = createCryptoRepository(db), service = options.service ?? createCryptoService();
  const research = researchRepository(db);
  let timer: ReturnType<typeof setInterval> | undefined, ticking = false, stopped = false;

  async function cancelRemote(job: JobDoc): Promise<boolean> {
    try { await service.request(`/jobs/${encodeURIComponent(job.id)}/cancel`, {}); return true; }
    catch (error) { return error instanceof CryptoError && error.status === 404; }
  }
  async function advance(job: JobDoc) {
    try {
      if (!job.active) {
        const cancelled = await cancelRemote(job);
        await repo.release(job, cancelled ? { cancelPending: false, holdsRunSlot: false } : {}, 5000);
        return;
      }
      const exp = await repo.experiments.findOne({ _id: job.experimentId, ownerId: job.ownerId, deletedAt: null });
      const fresh = await repo.jobs.findOne({ _id: job.id, leaseToken: job.leaseToken });
      if (!fresh) return;
      const approvedAdapters = await research.grants(job.ownerId, job.snapshot.configuration.implementationIds, job.snapshot.implementations);
      if (approvedAdapters === null) {
        const propagated = !job.startedAt || await cancelRemote(job);
        await repo.finish(job, 'failed', undefined, 'Research implementation approval was withdrawn.', !propagated);
        return;
      }
      const deadline = job.deadlineAt ?? new Date(Date.now() + job.snapshot.configuration.timeoutSeconds * 1000);
      const expired = deadline.getTime() <= Date.now();
      if (!exp || fresh.cancelRequested || expired) {
        const propagated = !job.startedAt || await cancelRemote(job);
        if (!propagated && !expired) { await repo.release(job, {}, 1000); return; }
        await repo.finish(job, expired && !fresh.cancelRequested && exp ? 'failed' : 'cancelled', undefined, expired ? 'Execution exceeded its time limit.' : undefined, !propagated);
        return;
      }
      const firstDispatch = !job.startedAt;
      if (firstDispatch) {
        job.startedAt = new Date().toISOString(); job.deadlineAt = deadline;
        // Persist dispatch intent first. Recovery only polls; it never starts a second execution.
        await repo.jobs.updateOne({ _id: job.id, leaseToken: job.leaseToken }, { $set: { startedAt: job.startedAt, deadlineAt: deadline, status: 'running' }, $push: { logs: { $each: ['Dispatching to authenticated worker.'], $slice: -100 } } });
        await repo.experiments.updateOne({ _id: job.experimentId, latestJobId: job.id, deletedAt: null }, { $set: { status: 'running' } });
      }
      const observed = firstDispatch
        ? await service.request<Job>('/jobs', { id: job.id, experimentType: job.snapshot.experimentType, configuration: job.snapshot.configuration,
          ...(Object.keys(approvedAdapters).length ? { approvedAdapters } : {}) })
        : await service.request<Job>(`/jobs/${encodeURIComponent(job.id)}`);
      if (observed.id !== job.id || !['queued', 'running', 'completed', 'failed', 'cancelled'].includes(observed.status)) throw new CryptoError(502, 'CRYPTO_INVALID_RESULT', 'Invalid service job response.');
      const p = observed.progress;
      if (!p || !Number.isSafeInteger(p.completed) || !Number.isSafeInteger(p.total) || p.completed < 0 || p.total < p.completed || p.total > cryptoConfig().maxSamples * 10) throw new CryptoError(502, 'CRYPTO_INVALID_RESULT', 'Invalid service progress.');
      job.progress = { completed: p.completed, total: p.total, ...(typeof p.operation === 'string' && (job.snapshot.configuration.operations.includes(p.operation) || job.snapshot.configuration.evaluation?.tests.some(id => id === p.operation) || (job.snapshot.configuration.protocol && p.operation === 'protocol')) ? { operation: p.operation } : {}) };
      const protocol = job.snapshot.configuration.protocol;
      if (protocol && p.connectionsCompleted !== undefined && p.connectionsFailed !== undefined) {
        const total = p.connectionsCompleted + p.connectionsFailed;
        if (![p.connectionsCompleted, p.connectionsFailed].every(v => Number.isSafeInteger(v) && v >= 0)
            || total !== p.completed * protocol.connections) throw new CryptoError(502, 'CRYPTO_INVALID_RESULT', 'Invalid protocol progress.');
        job.progress.connectionsCompleted = p.connectionsCompleted;
        job.progress.connectionsFailed = p.connectionsFailed;
        const targets = protocol.kind === 'tls' ? protocol.groups : job.snapshot.configuration.implementationIds;
        if (p.lastVerifiedTarget && targets.includes(p.lastVerifiedTarget)) job.progress.lastVerifiedTarget = p.lastVerifiedTarget;
      }
      await repo.jobs.updateOne({ _id: job.id, leaseToken: job.leaseToken }, { $set: { progress: job.progress }, $push: { logs: { $each: [`Worker progress: ${p.completed}/${p.total}.`], $slice: -100 } } });
      if (observed.status === 'completed') {
        const result = resultInput(observed.result, job.snapshot.configuration);
        if (result.implementations.some(i => managedKey(i.id) && i.manifest?.artifactDigest !== approvedAdapters[i.id])) {
          throw new CryptoError(502, 'CRYPTO_ARTIFACT_MISMATCH', 'Worker result did not match the approved artifact.');
        }
        const finished = await repo.finish(job, 'completed', result);
        if (!finished) await repo.release(job); // A concurrent cancellation wins over completion.
      } else if (observed.status === 'failed' || observed.status === 'cancelled') {
        const explanation = observed.error === 'EXPERIMENT_TIMEOUT' ? 'The worker reached its execution deadline.'
          : observed.error === 'WORKER_CLEANUP_FAILED' ? 'The worker stopped after process cleanup failed.'
            : 'Cryptography execution failed. Inspect configuration and adapter availability.';
        await repo.finish(job, observed.status, undefined, observed.status === 'failed' ? explanation : undefined);
      } else {
        await repo.release(job, { status: 'running', progress: job.progress });
      }
    } catch (error) {
      if (error instanceof CryptoError && error.status === 404) {
        await repo.finish(job, 'failed', undefined, 'Worker lost this job; execution was not automatically restarted.');
        return;
      }
      if (error instanceof CryptoError && error.status === 502) {
        const propagated = await cancelRemote(job);
        await repo.finish(job, 'failed', undefined, error.message, !propagated);
      } else {
        // Transient failure leaves the durable job claimable after backoff, with the original deadline.
        await repo.release(job, {}, 2000);
      }
    }
  }
  async function tick() {
    if (ticking || stopped || !cryptoConfig().enabled) return;
    ticking = true;
    try {
      await repo.cleanupDeleted();
      for (let i = 0; i < cryptoConfig().maxActiveJobs && !stopped; i++) {
        const job = await repo.claim();
        if (!job) break;
        await advance(job);
      }
    } finally { ticking = false; }
  }
  const nudge = () => { void tick().catch(() => console.warn('[cryptography] Queue processing will retry.')); };
  return {
    start() { if (timer) return; stopped = false; timer = setInterval(nudge, options.pollIntervalMs ?? 1000); timer.unref(); nudge(); },
    stop() { stopped = true; if (timer) clearInterval(timer); timer = undefined; },
    nudge, tick,
  };
}
