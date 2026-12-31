import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChevronRight, Copy, Play, RefreshCw, Square } from 'lucide-react';
import { api, CryptoApiError } from './api';
import { useJob, useResource, useRunAvailability } from './hooks';
import { errorMessage, number, terminal } from './utils';
import { BenchmarkResults, benchmarkResultTabs, benchmarkSections } from './BenchmarkResults';
import { ProtocolResults, protocolTabs } from './ProtocolLab';
import { SecurityResults, securityResultSections } from './SecurityEvaluation';
import { ActiveRunNotice, Empty, ExportButton, JsonView, Modal, Notice, PageTitle, Panel, ResourceState, StatusBadge } from './components';

const tabs = [...benchmarkResultTabs, 'Logs'] as const;
const sectionLabels: Partial<Record<(typeof tabs)[number] | (typeof protocolTabs)[number], string>> = {
  'CPU Performance': 'CPU',
  'Hardware Counters': 'Counters',
  'Memory & Resources': 'Memory',
  'Energy Efficiency': 'Energy',
  'Artifact Sizes': 'Artifacts',
  'Handshake Performance': 'Handshake',
  'Network Traffic': 'Traffic',
  'Client & Server Resources': 'Resources',
  'Protocol Configuration': 'Configuration',
  'Statistical Analysis': 'Statistics',
};
const resultOrigins = new Map([
  ['overview', { path: '', label: 'Overview' }],
  ['benchmark', { path: 'benchmark', label: 'Benchmark' }],
  ['security', { path: 'security', label: 'Security Evaluation' }],
  ['security/legacy', { path: 'security/legacy', label: 'Security Evaluation' }],
  ['protocols', { path: 'protocols', label: 'Protocols' }],
  ['compare-run', { path: 'compare', label: 'Compare' }],
  ['compare-saved', { path: 'compare', label: 'Compare' }],
  ['history', { path: 'history', label: 'History' }],
  ['registry', { path: 'registry?view=mine', label: 'Registry' }],
]);

export function resultNavigationPath(origin: string | null) {
  return resultOrigins.get(origin ?? '')?.path.split(/[/?]/, 1)[0];
}

export function RunDetail() {
  const { experimentId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const runAvailability = useRunAvailability();
  const experiment = useResource(`experiment-${experimentId}`, signal => api.experiment(experimentId, signal));
  // Prefer the persisted latest job; a URL job is used immediately after creation until persistence refreshes.
  const jobId = params.get('job') || experiment.data?.latestJobId;
  const live = useJob(jobId);
  const job = live.job;
  const finished = job && terminal(job.status);
  const retained = useResource(`result-${experimentId}-${finished ? `${job?.id}-${job?.status}` : 'retained'}`, async signal => {
    try { return await api.result(experimentId, signal); } catch (e) { if (e instanceof CryptoApiError && e.status === 404) return null; throw e; }
  });
  const result = (job?.status === 'completed' ? job.result : undefined) ?? retained.data;
  const selectedTab = params.get('tab');
  const protocol = !!(experiment.data?.configuration.protocol || result?.protocolResult);
  const appTabs = protocol ? protocolTabs : result?.securityEvaluation ? [...securityResultSections, 'Logs'] as const
    : [...benchmarkSections(result), 'Logs'] as const;
  const tab = appTabs.find(value => value === selectedTab) ?? 'Overview';
  const benchmarkSection = benchmarkResultTabs.find(value => value === tab);
  const securitySection = securityResultSections.find(value => value === tab);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [confirmCancel, setConfirmCancel] = useState(false);
  const retryExperiment = experiment.retry;
  useEffect(() => { if (finished) retryExperiment(); }, [finished, job?.id, retryExperiment]);
  const configurationPath = protocol ? 'protocols' : experiment.data?.experimentType === 'security'
    ? experiment.data.configuration.evaluation ? 'security' : 'security/legacy' : 'benchmark';
  const origin = params.get('from');
  const knownOrigin = origin !== null && resultOrigins.has(origin);
  const hasExperiment = !!experiment.data;
  useEffect(() => {
    if (knownOrigin || !hasExperiment) return;
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.set('from', configurationPath);
      return next;
    }, { replace: true });
  }, [configurationPath, hasExperiment, knownOrigin, setParams]);
  const breadcrumb = origin === 'overview' ? undefined
    : resultOrigins.get(origin ?? '') ?? (experiment.data ? resultOrigins.get(configurationPath) : undefined);
  const jobStatus = job?.status ?? experiment.data?.status;
  const active = job ? !terminal(job.status) : ['queued', 'running'].includes(jobStatus ?? '');
  const configuration = experiment.data?.configuration;
  const configuredTargets = configuration?.protocol?.kind === 'tls'
    ? configuration.protocol.groups : configuration?.implementationIds;
  const multiTarget = (configuredTargets?.length ?? 0) > 1;
  const startedAt = Date.parse(job?.startedAt ?? '');
  const finishedAt = job?.finishedAt ? Date.parse(job.finishedAt) : active ? Date.now() : NaN;
  const elapsedMs = finishedAt - startedAt;
  const runtime = Number.isFinite(elapsedMs) && elapsedMs >= 0
    ? elapsedMs < 1000 ? `${number(elapsedMs, 0)} ms` : `${number(elapsedMs / 1000, 1)} s`
    : undefined;
  async function run() {
    if (multiTarget || busy || active || runAvailability.blocked || live.loading || live.error) return;
    setBusy(true); setError('');
    try {
      const next = await api.run(experimentId);
      setParams(previous => {
        const updated = new URLSearchParams(previous);
        updated.set('job', next.id);
        updated.set('tab', 'Overview');
        return updated;
      });
      experiment.retry();
    }
    catch (e) { setError(errorMessage(e)); experiment.retry(); runAvailability.refresh(); } finally { setBusy(false); }
  }
  async function cancel() {
    if (!jobId) return;
    setBusy(true); setError('');
    try { await api.cancel(jobId); setConfirmCancel(false); live.refresh(); experiment.retry(); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  const duplicatePath = `/cryptography/${configurationPath}?duplicate=${encodeURIComponent(experimentId)}`;
  function changeSection(section: string) {
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.set('tab', section);
      return next;
    }, { replace: true });
  }

  return <div className="crypto-lab-workflow crypto-result-page crypto-stack">
    <PageTitle title={experiment.data?.name ?? 'Experiment detail'} description={experiment.data?.description} breadcrumb={
      <nav className="crypto-result-breadcrumb" aria-label="Breadcrumb">
        <ol>
          <li><Link to="/cryptography">Cryptography Lab</Link></li>
          {breadcrumb && <li><ChevronRight size={14} aria-hidden="true"/><Link to={`/cryptography/${breadcrumb.path}`}>{breadcrumb.label}</Link></li>}
          <li><ChevronRight size={14} aria-hidden="true"/><span aria-current="page">Results</span></li>
        </ol>
      </nav>
    } actions={<>
      {origin !== 'history' && <Link className="crypto-button" to="/cryptography/history">History</Link>}
      {experiment.data && <>
        {result && <Link className="crypto-button" to={`/cryptography/compare?ids=${encodeURIComponent(experimentId)}`}>Compare results</Link>}
        <Link className="crypto-button" to={duplicatePath}><Copy size={14} aria-hidden="true"/>{multiTarget ? 'Choose one target' : 'Duplicate'}</Link>
        {!multiTarget && <button className="crypto-button crypto-primary" disabled={busy || active || runAvailability.blocked || live.loading || !!live.error} onClick={() => void run()}>
          <Play size={14} aria-hidden="true"/>{busy ? 'Working…' : experiment.data.status === 'draft' ? 'Start experiment' : 'Rerun configuration'}
        </button>}
      </>}
    </>}/>
    <ResourceState {...experiment} loading={experiment.loading && !experiment.data} hasData={!!experiment.data}/>
    {error && <Notice error>{error}</Notice>}
    {runAvailability.activeRun && (!active || runAvailability.activeRun.id !== jobId) && <ActiveRunNotice run={runAvailability.activeRun}/>}

    {experiment.data && <section className="crypto-panel crypto-result-status" aria-labelledby="crypto-execution-title">
      <div className="crypto-run-status">
        <div className="crypto-run-status-heading">
          <h2 id="crypto-execution-title">Execution status</h2>
          <span role="status"><StatusBadge value={job?.status ?? experiment.data.status}/></span>
        </div>
        <div className="crypto-actions">
          {active && jobId && <button className="crypto-button crypto-danger" disabled={busy} onClick={() => setConfirmCancel(true)}>
            <Square size={13} aria-hidden="true"/>Cancel run
          </button>}
          <button className="crypto-button" disabled={live.loading} onClick={() => { live.refresh(); retained.retry(); experiment.retry(); }}>
            <RefreshCw size={14} aria-hidden="true"/>Refresh
          </button>
        </div>
      </div>
      {job && <>
        <div className="crypto-run-details">
          <span className="crypto-numeric">{job.progress.completed} / {job.progress.total} cases</span>
          {job.progress.operation && <span>{job.progress.operation}</span>}
          {runtime && <span className="crypto-numeric">{active ? 'Elapsed' : 'Runtime'} {runtime}</span>}
        </div>
        {active && <progress aria-label="Completed cases" value={job.progress.completed} max={Math.max(1, job.progress.total)}/>}
        {protocol && job.progress.connectionsCompleted !== undefined && <p className="crypto-muted">
          {job.progress.connectionsCompleted} completed · {job.progress.connectionsFailed} failed{job.progress.lastVerifiedTarget ? ` · Last verified ${job.progress.lastVerifiedTarget}` : ''}
        </p>}
        {job.error && <Notice error>{job.error}</Notice>}
      </>}
      <ResourceState loading={live.loading && !job} error={live.error} retry={live.refresh} hasData={!!job}/>
      {live.retrySeconds && <p className="crypto-muted" role="status">Retrying in approximately {live.retrySeconds} seconds. Showing the last known job state.</p>}
      {active && !live.error && <p className="crypto-muted">Updates every 2 seconds while this page is visible.</p>}
    </section>}

    <section className="crypto-result-report crypto-stack" aria-label="Experiment report">
      {retained.error && <ResourceState loading={false} error={retained.error} retry={retained.retry} hasData={!!result}/>}
      {result && jobStatus && jobStatus !== 'completed' && <Notice>Showing the latest successful result from an earlier run.</Notice>}
      <div className="crypto-result-toolbar">
        {result && <div className="crypto-result-heading">
          <div>
            <h2>Retained result</h2>
            <p>Engine {result.engineVersion} · schema {result.schemaVersion} · {result.methodologyVersion ?? 'historical methodology'}</p>
          </div>
          <ExportButton experimentId={experimentId} security={!!result.securityEvaluation} protocol={!!result.protocolResult}/>
        </div>}
        <nav className="crypto-tabs crypto-result-sections" aria-label="Result sections">
          {appTabs.map(value => <button type="button" key={value} aria-current={tab === value ? 'page' : undefined} aria-label={value}
            title={sectionLabels[value] ? value : undefined} onClick={() => changeSection(value)}>
            {sectionLabels[value] ?? value}
          </button>)}
        </nav>
        <label className="crypto-result-section-picker">
          Section
          <span className="crypto-select-control">
            <select value={tab} onChange={event => changeSection(event.target.value)}>
              {appTabs.map(value => <option key={value}>{value}</option>)}
            </select>
          </span>
        </label>
      </div>
      <div className="crypto-tab-content">
        {tab === 'Logs' ? <Panel title="Execution logs" subtitle="Read the job messages for queueing, progress, completion, and any errors.">
          {job?.logs.length ? <pre className="crypto-code" tabIndex={0}>{job.logs.join('\n')}</pre>
            : <Empty title="No logs recorded yet">Refresh the job to retrieve any new engine logs.</Empty>}
        </Panel> : !result ? <Empty title={retained.loading ? 'Loading retained results…' : 'No successful result retained'}>
          {active ? 'This run is in progress. Watch its status and logs. Completed measurements will appear here.'
            : 'Start or rerun the experiment to collect measurements.'}
        </Empty> : result.protocolResult ? <ProtocolResults result={result} section={tab as typeof protocolTabs[number]}/>
          : result.securityEvaluation ? securitySection && <SecurityResults key={experimentId} result={result} section={securitySection}/>
          : benchmarkSection && <BenchmarkResults key={experimentId} result={result} section={benchmarkSection}/>}
      </div>
    </section>

    {experiment.data && !result && <Panel title="Saved configuration" className="crypto-result-config">
      <JsonView value={experiment.data.configuration}/>
      <button className="crypto-button" onClick={() => navigate(duplicatePath)}>Edit a duplicate configuration</button>
    </Panel>}
    {confirmCancel && <Modal title="Cancel active run" busy={busy} onClose={() => setConfirmCancel(false)}>
      <p>Request cancellation of this job? Partial work may not produce a result. Any previous successful result stays retained.</p>
      {error && <Notice error>{error}</Notice>}
      <div className="crypto-actions">
        <button className="crypto-button" disabled={busy} onClick={() => setConfirmCancel(false)}>Keep running</button>
        <button className="crypto-button crypto-danger" disabled={busy} onClick={() => void cancel()}>{busy ? 'Cancelling…' : 'Cancel run'}</button>
      </div>
    </Modal>}
  </div>;
}
