import { protocolCapabilities } from './protocol.js';
import { Router, type Request, type Response, type NextFunction } from 'express';
import type { Db } from 'mongodb';
import { cryptoConfig, CryptoError, missing } from './config.js';
import { createCryptoRepository, publicExperiment, publicJob } from './repository.js';
import { createCryptoService, type CryptoService } from './service.js';
import { checkCatalog, createInput, exact, invalid, measurementStates, record, registration, textValue, validateRegistration } from './validation.js';
import type { MeasurementState } from './types.js';
import { compareResults, exportResult } from './exports.js';
import { evaluatorCapabilities } from './evaluation.js';
import { canReview, researchRepository } from './research.js';
import { draftContent, projectOrigin, projectRevision, studioProjects } from './studio-projects.js';
import { inspectProject } from './studio-validation.js';

type Handler = (req: Request, res: Response) => Promise<unknown>;
const route = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => { void fn(req, res).catch(next); };
const id = (req: Request) => String(req.params.id);
const owner = (req: Request) => req.user!.id;

export function cryptoErrorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction) {
  const safe = error instanceof CryptoError ? error : new CryptoError(500, 'CRYPTO_INTERNAL_ERROR', 'Cryptography request could not be completed.');
  if (safe.status === 429) res.setHeader('Retry-After', '60');
  res.status(safe.status).json({ error: safe.message, errorCode: safe.errorCode });
}

export function createCryptographyRouter(db: Db, options: { service?: CryptoService; onJobCreated?: () => void } = {}) {
  const router = Router(), repo = createCryptoRepository(db), service = options.service ?? createCryptoService();
  const research = researchRepository(db);
  const studio = studioProjects(db);
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.user) return res.status(401).json({ error: 'Authentication required.', errorCode: 'CRYPTO_AUTH_REQUIRED' });
    next();
  });
  router.use((req, _res, next) => { void repo.rate(owner(req), 'read', cryptoConfig().requestsPerMinute).then(() => next(), next); });
  router.get('/health', route(async (_req, res) => {
    if (!cryptoConfig().enabled) return res.json({ enabled: false, connected: false });
    try {
      const health = await service.request<Record<string, unknown>>('/health');
      if (health.status !== 'ok' || typeof health.engineVersion !== 'string') throw new Error('invalid health');
      res.json({ enabled: true, connected: true, status: 'ok', engineVersion: health.engineVersion, workers: workerCounts(health.workers) });
    } catch { res.json({ enabled: true, connected: false }); }
  }));
  router.use((req, res, next) => {
    if (!cryptoConfig().enabled) return res.status(503).json({ error: 'Cryptography lab is disabled.', errorCode: 'CRYPTO_DISABLED' });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('X-Crypto-Request') !== '1' || !req.is('application/json')) return res.status(403).json({ error: 'JSON and X-Crypto-Request: 1 are required.', errorCode: 'CRYPTO_CSRF_REQUIRED' });
      void repo.rate(owner(req), 'write', cryptoConfig().writesPerMinute).then(() => next(), next);
      return;
    }
    next();
  });
  async function liveCatalog(actor: string) {
    const items = await service.catalog();
    await repo.cacheCatalog(items.filter(item => !item.managed));
    return research.visible(actor, items);
  }
  router.get('/research', route(async (req, res) => res.json({ items: await research.list(owner(req), false), canReview: canReview(owner(req)) })));
  router.get('/research/review', route(async (req, res) => res.json({ items: await research.list(owner(req), true) })));
  router.get('/research/sdk', route(async (_req, res) => res.json(await service.request('/sdk'))));
  router.get('/research/projects', route(async (req, res) => res.json({ items: await studio.list(owner(req)) })));
  router.post('/research/projects', route(async (req, res) => {
    const body = record(req.body); exact(body, ['manifestText', 'files', 'origin']);
    const actor = owner(req), origin = projectOrigin(body.origin), content = draftContent(body);
    if (origin?.type === 'project') await studio.get(actor, origin.id);
    if (origin?.type === 'version' && (await research.detail(actor, origin.id)).version.ownerId !== actor) throw missing();
    const project = await studio.create(actor, content, origin);
    res.status(201).json({ ...project, validation: inspectProject(project).report });
  }));
  router.get('/research/projects/:id', route(async (req, res) => {
    const project = await studio.get(owner(req), id(req));
    res.json({ ...project, validation: inspectProject(project).report });
  }));
  router.patch('/research/projects/:id', route(async (req, res) => {
    const body = record(req.body); exact(body, ['revision', 'manifestText', 'files']);
    const content = draftContent(body);
    const project = await studio.save(owner(req), id(req), projectRevision(body.revision), content);
    res.json({ ...project, validation: inspectProject(project).report });
  }));
  router.post('/research/projects/:id/submit', route(async (req, res) => {
    const body = record(req.body); exact(body, ['revision']);
    const actor = owner(req);
    const project = await studio.snapshot(actor, id(req), projectRevision(body.revision));
    const { manifest, artifact, report } = inspectProject(project);
    if (!manifest || !report.valid) invalid('Resolve the project diagnostics before submitting for review.');
    const key = `${manifest.implementationId}@${manifest.version}`;
    let version;
    try { version = await research.create(actor, { manifest, artifact: { files: artifact.files } }); }
    catch (error) {
      if (!(error instanceof CryptoError) || error.status !== 409) throw error;
      version = (await research.list(actor, false)).find(item => item.key === key);
      if (!version || JSON.stringify(version.manifest) !== JSON.stringify(manifest)) throw error;
    }
    if (version.state === 'draft') version = await research.action(actor, version.id, { action: 'submit' }, service);
    if (version.state === 'submitted') version = await research.action(actor, version.id, { action: 'check' }, service);
    res.json(version);
  }));
  router.get('/research/algorithms', route(async (req, res) => {
    const list = await liveCatalog(owner(req));
    const specs = new Map<string, { id: string; category: string; family: string; implementations: string[] }>();
    for (const item of list) {
      const key = `${item.category}:${item.algorithmId.toLowerCase()}:${item.parameterSet.toLowerCase()}`;
      const spec = specs.get(key) ?? { id: item.algorithmId, category: item.category, family: item.family, implementations: [] };
      spec.implementations.push(item.id); specs.set(key, spec);
    }
    res.json({ items: [...specs.values()] });
  }));
  router.post('/research', route(async (req, res) => res.status(201).json(await research.create(owner(req), req.body))));
  router.get('/research/versions/:id', route(async (req, res) => {
    const detail = await research.detail(owner(req), id(req));
    const executionAvailable = detail.version.ownerId === owner(req) && detail.version.state === 'ready'
      && await liveCatalog(owner(req)).then(items => items.some(item => item.id === detail.version.key)).catch(() => false);
    res.json({ ...detail, executionAvailable, canReview: canReview(owner(req)), isOwner: detail.version.ownerId === owner(req) });
  }));
  router.get('/research/versions/:id/artifact', route(async (req, res) => {
    const artifact = await research.artifact(owner(req), id(req));
    res.attachment('research-source.json').json(artifact);
  }));
  router.post('/research/versions/:id/actions', route(async (req, res) => {
    const item = await research.action(owner(req), id(req), req.body, service);
    options.onJobCreated?.();
    res.json(item);
  }));
  router.get(['/algorithms', '/implementations'], route(async (req, res) => {
    let items, connected = true;
    try { items = await liveCatalog(owner(req)); }
    catch { connected = false; items = (await repo.cachedCatalog()).map(item => ({ ...item, available: false, unavailableReason: 'Execution service is disconnected; catalog metadata is cached.' })); }
    const registered = await repo.registrations.find({ ownerId: owner(req) }, { projection: { _id: 0, ownerId: 0 } }).toArray();
    res.json({ items, connected, registrations: registered });
  }));
  router.get('/capabilities', route(async (_req, res) => {
    const c = await service.request<Record<string, unknown>>('/capabilities');
    if (typeof c.engineVersion !== 'string' || !Array.isArray(c.metrics) || c.metrics.length > 100) throw new CryptoError(502, 'CRYPTO_INVALID_CAPABILITIES', 'Invalid service capabilities.');
    const limits = record(c.limits), local = cryptoConfig();
    const bounded = (key: string, maximum: number) => typeof limits[key] === 'number' && Number.isSafeInteger(limits[key]) && (limits[key] as number) > 0 ? Math.min(limits[key] as number, maximum) : maximum;
    const metrics = c.metrics.map(m => {
      const metric = record(m);
      if (typeof metric.id !== 'string' || typeof metric.supported !== 'boolean') throw new CryptoError(502, 'CRYPTO_INVALID_CAPABILITIES', 'Invalid service capabilities.');
      const status = measurementStates.includes(metric.status as MeasurementState) ? metric.status : undefined;
      return { id: metric.id.slice(0, 100), supported: metric.supported, status,
        ...(typeof metric.reason === 'string' ? { reason: metric.reason.slice(0, 1000) } : {}),
        ...(typeof metric.unit === 'string' ? { unit: metric.unit.slice(0, 30) } : {}),
        ...(typeof metric.group === 'string' ? { group: metric.group.slice(0, 30) } : {}),
        ...(typeof metric.collector === 'string' ? { collector: metric.collector.slice(0, 80) } : {}),
        ...(typeof metric.version === 'string' ? { version: metric.version.slice(0, 30) } : {}) };
    });
    const cpuAffinity = Array.isArray(c.cpuAffinity) ? [...new Set(c.cpuAffinity.filter(cpu => Number.isSafeInteger(cpu) && cpu >= 0 && cpu <= 4095))] : [];
    res.json({ engineVersion: c.engineVersion, securityEvaluators: evaluatorCapabilities(c.securityEvaluators), protocols: protocolCapabilities(c.protocols), metrics, cpuAffinity, workers: workerCounts(c.workers), limits: { maxIterations: bounded('maxIterations', local.maxIterations), maxRepetitions: bounded('maxRepetitions', local.maxRepetitions), maxCases: bounded('maxCases', local.maxCases), maxSamples: bounded('maxSamples', local.maxSamples), timeoutSeconds: bounded('timeoutSeconds', local.timeoutSeconds) } });
  }));
  router.get('/overview', route(async (req, res) => {
    const ownerId = owner(req);
    let connected = false, availableWorkers: number | null = null;
    try { const health = await service.request<Record<string, unknown>>('/health'); connected = health.status === 'ok'; if (connected) availableWorkers = workerCounts(health.workers).available; } catch { /* persisted data remains readable */ }
    const [registeredImplementations, completedExperiments, activeJobs, recent] = await Promise.all([
      repo.registrations.countDocuments({ ownerId }),
      repo.jobs.distinct('experimentId', { ownerId, status: 'completed', experimentId: { $in: await repo.experiments.distinct('_id', { ownerId, deletedAt: null }) } }).then(ids => ids.length),
      repo.jobs.countDocuments({ ownerId, active: true }),
      repo.experiments.find({ ownerId, deletedAt: null }).sort({ updatedAt: -1 }).limit(8).toArray(),
    ]);
    res.json({ registeredImplementations, completedExperiments, activeJobs, availableWorkers, recentExperiments: recent.map(publicExperiment), service: { enabled: true, connected } });
  }));
  router.get('/experiments', route(async (req, res) => {
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
    if (!Number.isInteger(page) || !Number.isInteger(limit)) invalid('Invalid pagination.');
    const ownerId = owner(req);
    const retained = req.query.retained === 'true';
    const ids = retained ? await repo.jobs.distinct('experimentId', { ownerId, status: 'completed', result: { $exists: true } }) : undefined;
    const query = retained && typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
    const search = query ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : undefined;
    const filter = { ownerId, deletedAt: null, ...(ids ? { _id: { $in: ids } } : {}), ...(search ? { $or: [
      { name: search }, { _id: search }, { 'configuration.implementationIds': search }, { 'configuration.protocol.groups': search },
    ] } : {}) };
    const [items, total] = await Promise.all([repo.experiments.find(filter).sort({ updatedAt: -1, _id: 1 }).skip((page - 1) * limit).limit(limit).toArray(), repo.experiments.countDocuments(filter)]);
    res.json({ items: items.map(publicExperiment), total });
  }));
  async function validateProtocolAvailability(config: import('./types.js').Configuration) {
    if (config.protocol?.kind !== 'tls') return;
    const observed = await service.request<Record<string, unknown>>('/capabilities');
    const tls = protocolCapabilities(observed.protocols)?.tls;
    if (!tls || config.protocol.groups.some(group => !tls.groups.includes(group))
        || !tls.authentication.some(auth => auth === config.protocol?.authentication)) invalid('Selected TLS group or authentication is unavailable.');
  }
  router.post('/experiments', route(async (req, res) => {
    const input = createInput(req.body);
    checkCatalog(input.configuration, await liveCatalog(owner(req)));
    await validateProtocolAvailability(input.configuration);
    res.status(201).json(publicExperiment(await repo.create(owner(req), input)));
  }));
  router.get('/experiments/:id', route(async (req, res) => res.json(publicExperiment(await repo.experiment(owner(req), id(req))))));
  router.patch('/experiments/:id', route(async (req, res) => {
    const body = record(req.body); exact(body, ['name', 'rowVersion']);
    if (typeof body.rowVersion !== 'number' || !Number.isSafeInteger(body.rowVersion) || body.rowVersion < 1) invalid('rowVersion is required.');
    res.json(publicExperiment(await repo.rename(owner(req), id(req), textValue(body.name, 200), body.rowVersion)));
  }));
  router.delete('/experiments/:id', route(async (req, res) => {
    await repo.remove(owner(req), id(req)); options.onJobCreated?.(); res.status(204).end();
  }));
  router.post('/experiments/:id/run', route(async (req, res) => {
    exact(record(req.body ?? {}), []);
    const experiment = await repo.experiment(owner(req), id(req));
    const implementations = checkCatalog(experiment.configuration, await liveCatalog(owner(req)));
    await validateProtocolAvailability(experiment.configuration);
    const job = await repo.enqueue(owner(req), id(req), implementations);
    options.onJobCreated?.(); res.status(202).json(publicJob(job));
  }));
  router.get('/jobs/active', route(async (req, res) => {
    const job = await repo.activeRun(owner(req));
    res.json({ job: job ? { id: job.id, experimentId: job.experimentId, name: job.snapshot.name,
      status: job.cancelRequested || job.cancelPending ? 'cancelling' : job.status } : null });
  }));
  router.get('/jobs/:id', route(async (req, res) => res.json(publicJob(await repo.job(owner(req), id(req))))));
  router.post('/jobs/:id/cancel', route(async (req, res) => {
    exact(record(req.body ?? {}), []);
    const job = await repo.cancel(owner(req), id(req)); options.onJobCreated?.(); res.json(publicJob(job));
  }));
  router.get('/experiments/:id/results', route(async (req, res) => res.json(await repo.latestResult(owner(req), id(req)))));
  router.get('/experiments/:id/export', route(async (req, res) => {
    const experiment = publicExperiment(await repo.experiment(owner(req), id(req)));
    const result = await repo.latestResult(owner(req), id(req));
    const output = exportResult(experiment, result, typeof req.query.format === 'string' ? req.query.format : 'json');
    res.setHeader('Content-Disposition', `attachment; filename="${output.filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox; base-uri 'none'; form-action 'none'");
    res.type(output.contentType).send(output.body);
  }));
  router.post('/compare', route(async (req, res) => {
    const body = record(req.body); exact(body, ['experimentIds', 'baselineExperimentId']);
    if (!Array.isArray(body.experimentIds) || body.experimentIds.length < 1 || body.experimentIds.length > 8) invalid('Select one to eight experiments.');
    const ids = body.experimentIds.map(i => textValue(i, 100));
    if (new Set(ids).size !== ids.length) invalid('Duplicate experiments.');
    const baseline = body.baselineExperimentId === undefined ? undefined : textValue(body.baselineExperimentId, 100);
    if (baseline && !ids.includes(baseline)) invalid('Baseline must be selected.');
    const items = await Promise.all(ids.map(async experimentId => ({ experiment: publicExperiment(await repo.experiment(owner(req), experimentId)), result: await repo.latestResult(owner(req), experimentId) })));
    res.json(compareResults(items, baseline));
  }));
  router.post('/implementations', route(async (req, res) => {
    const input = registration(req.body), catalog = await liveCatalog(owner(req));
    const report = validateRegistration(input, catalog.find(item => item.id === input.implementationId));
    if (!report.valid) invalid('Registration must match an installed, reviewed adapter and its provenance.');
    res.status(201).json(await repo.register(owner(req), input));
  }));
  router.post('/implementations/:id/validate', route(async (req, res) => {
    exact(record(req.body ?? {}), []);
    const catalog = await liveCatalog(owner(req)), item = catalog.find(i => i.id === id(req));
    if (!item) throw missing();
    const registration = await repo.registrations.findOne({ ownerId: owner(req), implementationId: id(req) });
    const local = registration ? validateRegistration(registration, item) : { valid: true, executable: item.available, checks: [{ name: 'allowlist', passed: true, message: 'Adapter is installed in the reviewed service catalog.' }] };
    const remote = await service.request<Record<string, unknown>>(`/implementations/${encodeURIComponent(id(req))}/validate`, {});
    if (typeof remote.valid !== 'boolean' || typeof remote.executable !== 'boolean' || !Array.isArray(remote.checks)) throw new CryptoError(502, 'CRYPTO_INVALID_VALIDATION', 'Invalid adapter validation response.');
    const checks = remote.checks.slice(0, 30).map(check => { const c = record(check); return { name: textValue(c.name, 200), passed: c.passed === true, message: textValue(c.message, 2000, true) }; });
    res.json({ valid: local.valid && remote.valid, executable: local.executable && remote.executable, checks: [...local.checks, ...checks] });
  }));
  router.use((_req, res) => res.status(404).json({ error: 'Resource not found.', errorCode: 'CRYPTO_NOT_FOUND' }));
  router.use(cryptoErrorHandler);
  return router;
}

function workerCounts(value: unknown) {
  const workers = record(value);
  for (const key of ['total', 'active', 'available']) if (typeof workers[key] !== 'number' || !Number.isSafeInteger(workers[key]) || (workers[key] as number) < 0) throw new CryptoError(502, 'CRYPTO_INVALID_CAPABILITIES', 'Invalid worker capacity.');
  return { total: workers.total as number, active: workers.active as number, available: workers.available as number };
}
