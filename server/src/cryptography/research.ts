import { randomUUID } from 'node:crypto';
import { type Db, MongoServerError } from 'mongodb';
import { CryptoError, missing } from './config.js';
import { packageChecks, parseArtifact, parseManifest, type Manifest, type SourceArtifact } from './manifest.js';
import type { Configuration, Implementation, Job } from './types.js';
import type { CryptoService } from './service.js';
import { exact, invalid, record, resultInput, textValue } from './validation.js';

const versionsName = 'cryptography_implementation_versions';
const artifactsName = 'cryptography_source_artifacts';
const reviewStates = ['submitted', 'pending-review', 'approved', 'installed', 'ready'] as const;
const reviewerVisibleStates = [...reviewStates, 'rejected', 'disabled'] as const;
type State = 'draft' | typeof reviewStates[number] | 'validation-failed' | 'rejected' | 'disabled' | 'archived';
type Event = { action: string; actor: string; at: string; note?: string };
type Check = { name: string; passed: boolean; detail: string };
type Version = {
  _id: string; ownerId: string; key: string; quotaSlot: number; manifest: Manifest; state: State;
  artifactBytes: number; updatedAt: string; revision: number; events: Event[]; staticChecks?: Check[];
  validation?: { id: string; configuration: Configuration; checks?: Check[] };
};
type ArtifactDoc = { _id: string; ownerId: string; data: SourceArtifact };
const identity = (m: Manifest) => `${m.implementationId}@${m.version}`;
const now = () => new Date().toISOString();
const isDuplicate = (error: unknown) => error instanceof MongoServerError && error.code === 11000;
const conflict = (message: string) => new CryptoError(409, 'CRYPTO_IMPLEMENTATION_STATE', message);
const forbidden = () => new CryptoError(403, 'CRYPTO_REVIEW_FORBIDDEN', 'A separate research administrator is required.');
export function canReview(ownerId: string) {
  return Boolean(ownerId) && (process.env.CRYPTO_REVIEW_ADMIN_IDS ?? '').split(',').some(id => id.trim() === ownerId);
}
export const managedKey = (key: string) => key.startsWith('research-');

export async function ensureResearchIndexes(db: Db) {
  const versions = db.collection(versionsName);
  await versions.createIndex({ ownerId: 1, key: 1 }, { unique: true });
  await versions.createIndex({ ownerId: 1, quotaSlot: 1 }, { unique: true });
  await versions.createIndex({ state: 1, updatedAt: -1 });
}

export function matchesInstallation(manifest: Manifest, item: Implementation | undefined) {
  if (!item?.managed || !item.available || item.id !== identity(manifest) || !item.manifest) return false;
  try { return JSON.stringify(parseManifest(item.manifest)) === JSON.stringify(manifest); }
  catch { return false; }
}

export function researchRepository(db: Db) {
  const versions = db.collection<Version>(versionsName);
  const artifacts = db.collection<ArtifactDoc>(artifactsName);
  const expose = ({ _id, quotaSlot: _slot, ...value }: Version) => ({ id: _id, ...value });

  async function get(actor: string, id: string) {
    const v = await versions.findOne({ _id: id, ...(canReview(actor)
      ? { $or: [{ ownerId: actor }, { state: { $in: reviewerVisibleStates } }] }
      : { ownerId: actor }) });
    if (!v) throw missing();
    return v;
  }
  async function checkedArtifact(v: Version) {
    const stored = await artifacts.findOne({ _id: v._id, ownerId: v.ownerId });
    if (!stored) throw conflict('Source package is missing. Upload the recorded digest before submitting.');
    return parseArtifact({ files: stored.data.files });
  }
  async function installMatch(v: Version, service: CryptoService) {
    const item = (await service.catalog()).find(i => i.id === v.key);
    const artifact = await checkedArtifact(v);
    if (artifact.digest !== v.manifest.artifactDigest || !matchesInstallation(v.manifest, item)) {
      throw conflict('The worker has no available reviewed installation matching this exact manifest and artifact digest.');
    }
    return item!;
  }
  async function update(v: Version, state: State, actor: string, action: string, note?: string, extra: Partial<Version> = {}) {
    const at = now();
    const result = await versions.findOneAndUpdate({ _id: v._id, revision: v.revision }, {
      $set: { ...extra, state, updatedAt: at }, $inc: { revision: 1 },
      $push: { events: { action, actor, at, ...(note ? { note } : {}) } },
    }, { returnDocument: 'after' });
    if (!result) throw conflict('The implementation changed. Refresh and retry.');
    return result;
  }
  function need(v: Version, state: State) {
    if (v.state !== state) throw conflict(`Action requires the ${state} state.`);
  }
  return {
    async create(actor: string, value: unknown) {
      const body = record(value); exact(body, ['manifest', 'artifact']);
      const manifest = parseManifest(body.manifest), data = parseArtifact(body.artifact);
      if (data.digest !== manifest.artifactDigest) invalid('Artifact does not match the SHA-256 digest in its manifest.');
      const key = identity(manifest), id = randomUUID();
      for (let quotaSlot = 0; quotaSlot < 20; quotaSlot++) {
        const at = now();
        const v: Version = { _id: id, ownerId: actor, quotaSlot, key, manifest, state: 'draft', artifactBytes: data.byteCount,
          revision: 1, updatedAt: at, events: [{ action: 'create', actor, at }] };
        try { await versions.insertOne(v); }
        catch (error) {
          if (!isDuplicate(error)) throw error;
          if (await versions.findOne({ ownerId: actor, key })) throw conflict('That implementation version already exists. Create a new version.');
          continue;
        }
        try { await artifacts.insertOne({ _id: id, ownerId: actor, data }); }
        catch (error) { await versions.deleteOne({ _id: id, ownerId: actor, revision: 1 }); throw error; }
        return expose(v);
      }
      throw new CryptoError(429, 'CRYPTO_IMPLEMENTATION_QUOTA', 'At most 20 private implementation versions are retained per account.');
    },
    async list(actor: string, review: boolean) {
      if (review && !canReview(actor)) throw forbidden();
      const query = review ? { state: { $in: [...reviewStates] }, ownerId: { $ne: actor } } : { ownerId: actor };
      return (await versions.find(query).sort({ updatedAt: -1 }).limit(review ? 100 : 20).toArray()).map(expose);
    },
    async detail(actor: string, id: string) {
      const v = await get(actor, id);
      const own = v.ownerId === actor;
      const history = await versions.find({ ownerId: v.ownerId, 'manifest.implementationId': v.manifest.implementationId,
        ...(own ? {} : { state: { $in: reviewerVisibleStates } }) })
        .sort({ updatedAt: -1 }).limit(20).toArray();
      const benchmarkHistory = own ? await db.collection('cryptography_experiments')
        .find({ ownerId: v.ownerId, deletedAt: null, 'configuration.implementationIds': v.key },
          { projection: { _id: 0, id: 1, name: 1, status: 1, updatedAt: 1 } }).sort({ updatedAt: -1 }).limit(20).toArray() : [];
      return { version: expose(v), history: history.map(row => ({ id: row._id, version: row.manifest.version, state: row.state })), benchmarkHistory };
    },
    async artifact(actor: string, id: string) {
      const v = await get(actor, id);
      const data = await checkedArtifact(v);
      if (data.digest !== v.manifest.artifactDigest) throw conflict('Stored artifact digest mismatch.');
      return { files: data.files };
    },
    async visible(actor: string, catalog: Implementation[]) {
      const ready = await versions.find({ ownerId: actor, state: 'ready' }).limit(20).toArray();
      return catalog.filter(item => !item.managed && !managedKey(item.id) || ready.some(v => matchesInstallation(v.manifest, item)));
    },
    async grants(actor: string, ids: string[], snapshots: Implementation[]) {
      const keys = ids.filter(managedKey);
      if (!keys.length) return {};
      const ready = await versions.find({ ownerId: actor, key: { $in: keys }, state: 'ready' }).toArray();
      const result: Record<string, string> = {};
      for (const key of keys) {
        const row = ready.find(x => x.key === key);
        if (!row || !matchesInstallation(row.manifest, snapshots.find(x => x.id === key))) return null;
        result[key] = row.manifest.artifactDigest;
      }
      return result;
    },
    async action(actor: string, id: string, value: unknown, service: CryptoService) {
      const body = record(value); exact(body, ['action', 'note']);
      const action = textValue(body.action, 40), note = body.note === undefined ? undefined : textValue(body.note, 1200, true);
      const v = await get(actor, id);
      const own = v.ownerId === actor;
      if (['submit', 'check', 'archive'].includes(action)) {
        if (!own) throw missing();
      } else if (!canReview(actor) || own) throw forbidden();
      if (action === 'submit') {
        need(v, 'draft'); await checkedArtifact(v);
        return expose(await update(v, 'submitted', actor, action));
      }
      if (action === 'check') {
        need(v, 'submitted');
        const checks = packageChecks(v.manifest, await checkedArtifact(v));
        return expose(await update(v, checks.every(c => c.passed) ? 'pending-review' : 'validation-failed', actor, action, undefined, { staticChecks: checks }));
      }
      if (action === 'approve' || action === 'reject') {
        need(v, 'pending-review');
        if (!note) invalid('Review feedback is required.');
        return expose(await update(v, action === 'approve' ? 'approved' : 'rejected', actor, action, note));
      }
      if (action === 'install') {
        need(v, 'approved'); await installMatch(v, service);
        return expose(await update(v, 'installed', actor, action, note));
      }
      if (action === 'validate') {
        need(v, 'installed');
        if (v.validation) throw conflict('Validation is already recorded. Refresh its status.');
        await installMatch(v, service);
        const configuration: Configuration = { implementationIds: [v.key], operations: v.manifest.operations,
          messageSizes: v.manifest.category === 'signature' ? [32] : [], iterations: 3, warmup: 1, repetitions: 1,
          randomizeOrder: false, inputSeed: 42, timeoutSeconds: Math.min(30, v.manifest.resources.timeoutSeconds) };
        const verification = { id: randomUUID(), configuration };
        const stored = await update(v, 'installed', actor, action, undefined, { validation: verification });
        await service.request('/jobs', { id: verification.id, experimentType: 'security', configuration,
          approvedAdapters: { [v.key]: v.manifest.artifactDigest } });
        if (!(await versions.findOne({ _id: v._id, revision: stored.revision, state: 'installed' }))) {
          await service.request(`/jobs/${verification.id}/cancel`, {}).catch(() => undefined);
          throw conflict('Validation was superseded by another review action.');
        }
        return expose(stored);
      }
      if (action === 'refresh-validation') {
        need(v, 'installed');
        if (!v.validation) throw conflict('Start execution validation first.');
        let job: Job;
        try { job = await service.request<Job>(`/jobs/${v.validation.id}`); }
        catch (error) {
          if (!(error instanceof CryptoError && error.status === 404)) throw error;
          return expose(await update(v, 'validation-failed', actor, action, 'Worker lost the isolated validation job.'));
        }
        if (job.status === 'queued' || job.status === 'running') return expose(v);
        const item = await installMatch(v, service);
        const report = job.status === 'completed' ? resultInput(job.result, v.validation.configuration) : undefined;
        const workerMatches = report?.implementations.some(i => matchesInstallation(v.manifest, i)) ?? false;
        const didRun = report?.schemaVersion === 3 && report.operationResults.length === v.manifest.operations.length
          && report.operationResults.every(row => row.successCount === 3 && row.failureCount === 0
            && Object.keys(row.artifactSizes).length > 0 && Object.values(row.artifactSizes).every(size => size > 0));
        const findings = [...(report?.correctnessResults ?? []), ...(report?.securityFindings ?? [])];
        const evidence = findings.map(f => ({ name: f.test, passed: f.status === 'PASS', detail: `${f.status}: ${f.observed}` }));
        const passed = workerMatches && didRun && findings.some(f => f.status === 'PASS') && findings.every(f => f.status !== 'FAIL');
        const checks = [{ name: 'Installed version integrity', passed: workerMatches, detail: item.manifest!.artifactDigest },
          { name: 'Isolated operation samples and artifact sizes', passed: didRun, detail: 'Checked required operations and nonempty artifact metadata.' }, ...evidence];
        return expose(await update(v, passed ? 'ready' : 'validation-failed', actor, action, undefined, {
          validation: { ...v.validation, checks },
        }));
      }
      if (action === 'disable') {
        if (!['approved', 'installed', 'ready'].includes(v.state)) throw conflict('This version cannot be disabled.');
        if (!note) invalid('A revocation reason is required.');
        const updated = await update(v, 'disabled', actor, action, note);
        if (v.validation && !v.validation.checks) {
          await service.request(`/jobs/${v.validation.id}/cancel`, {}).catch(() => undefined);
        }
        return expose(updated);
      }
      if (action === 'archive') {
        if (['submitted', 'pending-review', 'approved', 'installed', 'archived'].includes(v.state)) throw conflict('Resolve pending work before archiving.');
        return expose(await update(v, 'archived', actor, action));
      }
      invalid('Unknown implementation action.');
    },
  };
}
