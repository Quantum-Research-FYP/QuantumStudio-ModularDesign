import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Copy, Play, Square } from 'lucide-react';
import { api, CryptoApiError } from './api';
import { useJob, useResource } from './hooks';
import { date, errorMessage, terminal } from './utils';
import { ArtifactSizes, LatencyChart, Performance, Resources, StatisticsTable } from './charts';
import { ProtocolResults, protocolTabs } from './ProtocolLab';
import { SecurityResults } from './SecurityEvaluation';
import { ProfileResults } from './Profiling';
import { Empty, ExportButton, Findings, JsonView, Modal, Notice, PageTitle, Panel, ResourceState, StatusBadge } from './components';

const tabs = ['Overview', 'Performance', 'CPU Performance', 'Hardware Counters', 'Memory & Resources', 'Energy Efficiency', 'Artifact Sizes', 'Correctness', 'Security', 'Environment', 'Raw Data', 'Logs'] as const;
type Tab = typeof tabs[number];
export function RunDetail() {
  const { experimentId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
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
  const protocol = !!experiment.data?.configuration.protocol;
  const appTabs = protocol ? protocolTabs : tabs;
  const tab = (appTabs as readonly string[]).includes(selectedTab ?? '') ? selectedTab as Tab | typeof protocolTabs[number] : 'Overview';
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [confirmCancel, setConfirmCancel] = useState(false);
  const retryExperiment = experiment.retry;
  useEffect(() => { if (finished) retryExperiment(); }, [finished, job?.id, retryExperiment]);
  const configurationPath = protocol ? 'protocols' : experiment.data?.experimentType === 'security'
    ? experiment.data.configuration.evaluation ? 'security' : 'security/legacy' : 'benchmark';
  const active = job ? !terminal(job.status) : ['queued', 'running'].includes(experiment.data?.status ?? '');
  async function run() {
    setBusy(true); setError('');
    try { const next = await api.run(experimentId); setParams({ job: next.id, tab: 'Overview' }); experiment.retry(); }
    catch (e) { setError(errorMessage(e)); experiment.retry(); } finally { setBusy(false); }
  }
  async function cancel() {
    if (!jobId) return;
    setBusy(true); setError('');
    try { await api.cancel(jobId); setConfirmCancel(false); live.refresh(); experiment.retry(); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return <><PageTitle eyebrow={`${experiment.data?.experimentType ?? 'Experiment'} / execution & evidence`} title={experiment.data?.name ?? 'Experiment detail'} description={experiment.data?.description} actions={<><Link className="crypto-button" to="/cryptography/history">History</Link>{experiment.data && <><Link className="crypto-button" to={`/cryptography/${configurationPath}?duplicate=${encodeURIComponent(experimentId)}`}><Copy size={14}/>Duplicate</Link><button className="crypto-button crypto-primary" disabled={busy || active || live.loading || !!live.error} onClick={() => void run()}><Play size={14}/>{busy ? 'Working…' : experiment.data.status === 'draft' ? 'Start experiment' : 'Rerun configuration'}</button></>}</>}/><ResourceState {...experiment} hasData={!!experiment.data}/>{error && <Notice error>{error}</Notice>}
    {experiment.data && <Panel title="Execution status" subtitle="Live job state is separate from the latest successful immutable result."><div className="crypto-run-status"><StatusBadge value={job?.status ?? experiment.data.status}/><span className="crypto-mono">{jobId ?? 'No job started'}</span>{active && jobId && <button className="crypto-button crypto-danger" disabled={busy} onClick={() => setConfirmCancel(true)}><Square size={13}/>Cancel run</button>}<button className="crypto-button" disabled={live.loading} onClick={() => { live.refresh(); retained.retry(); experiment.retry(); }}>Refresh</button></div>{job && <><div className="crypto-progress-label"><span>{job.progress.completed} / {job.progress.total} cases</span><span>{job.progress.operation ?? 'No current operation'}</span></div>{protocol && job.progress.connectionsCompleted !== undefined && <p>{job.progress.connectionsCompleted} completed · {job.progress.connectionsFailed} failed{job.progress.lastVerifiedTarget ? ` · Last verified ${job.progress.lastVerifiedTarget}` : ''}</p>}<progress aria-label="Completed cases" value={job.progress.completed} max={Math.max(1, job.progress.total)}/><p className="crypto-muted">Started {date(job.startedAt)} · finished {date(job.finishedAt)}</p>{job.error && <Notice error>{job.error}</Notice>}</>}<ResourceState loading={live.loading} error={live.error} retry={live.refresh} hasData={!!job}/>{live.retrySeconds && <p className="crypto-muted" role="status">Polling will retry with backoff in approximately {live.retrySeconds} seconds. Last known job state is retained.</p>}{active && !live.error && <p className="crypto-muted">Refreshing every 2 seconds while visible. Polling stops when the job completes, fails, or is cancelled.</p>}</Panel>}
    <ResourceState {...retained} hasData={!!result}/>{result && <div className="crypto-result-heading"><div><h2>Retained result</h2><p>Finished {date(result.finishedAt)} · engine {result.engineVersion} · schema {result.schemaVersion} · {result.methodologyVersion ?? 'historical methodology'}</p></div><ExportButton experimentId={experimentId} security={!!result.securityEvaluation} protocol={!!result.protocolResult}/></div>}{result && job?.status !== 'completed' && <Notice>Showing the latest successful result. It does not represent measurements from the {job?.status ?? 'current'} job.</Notice>}
    <nav className="crypto-tabs" aria-label="Result sections">{appTabs.filter(value => result?.securityEvaluation ? ['Overview', 'Security', 'Environment', 'Raw Data', 'Logs'].includes(value) : result?.profiling || !['CPU Performance', 'Hardware Counters', 'Energy Efficiency'].includes(value)).map(value => <button key={value} aria-current={tab === value ? 'page' : undefined} className={tab === value ? 'is-active' : ''} onClick={() => setParams(previous => { const next = new URLSearchParams(previous); next.set('tab', value); return next; }, { replace: true })}>{value}</button>)}</nav>
    <div className="crypto-tab-content">{tab === 'Logs' ? <Panel title="Execution logs" subtitle="Logs returned by the selected job; no browser-generated execution messages.">{job?.logs.length ? <pre className="crypto-code" tabIndex={0}>{job.logs.join('\n')}</pre> : <Empty title="No logs recorded yet">Refresh the job to retrieve any new engine logs.</Empty>}</Panel> : !result ? <Empty title={retained.loading ? 'Loading retained results…' : 'No successful result retained'}>{active ? 'This run is in progress. Watch its status and logs; completed measurements will appear here.' : 'Start or rerun the experiment to collect real measurements. Failed or cancelled runs may not produce a complete result.'}</Empty> : result.protocolResult ? <ProtocolResults result={result} section={tab as typeof protocolTabs[number]}/> : <>
      {result.securityEvaluation && (tab === 'Overview' || tab === 'Security') && <SecurityResults result={result}/>}
      {!result.securityEvaluation && tab === 'Overview' && <><div className="crypto-metrics"><div className="crypto-metric"><span>Implementations</span><strong>{result.implementations.length}</strong></div><div className="crypto-metric"><span>Measured cases</span><strong>{result.operationResults.length}</strong></div><div className="crypto-metric"><span>Successful operations</span><strong>{result.operationResults.reduce((n, row) => n + row.successCount, 0).toLocaleString()}</strong></div><div className="crypto-metric"><span>Failed operations</span><strong>{result.operationResults.reduce((n, row) => n + row.failureCount, 0).toLocaleString()}</strong></div></div><LatencyChart rows={result.operationResults}/><Panel title="Saved measurement configuration"><JsonView value={result.configuration}/></Panel></>}
      {tab === 'Performance' && <Performance result={result}/>}{tab === 'CPU Performance' && <ProfileResults result={result} title="CPU Performance" group="performance"/>}{tab === 'Hardware Counters' && <ProfileResults result={result} title="Hardware Counters" group="cpu-architecture"/>}{tab === 'Memory & Resources' && <><Resources result={result}/>{result.profiling && <ProfileResults result={result} title="Detailed memory profiling" group="memory"/>}</>}{tab === 'Energy Efficiency' && <ProfileResults result={result} title="Energy Efficiency" group="energy"/>}{tab === 'Artifact Sizes' && <ArtifactSizes result={result}/>}
      {tab === 'Correctness' && <Findings findings={result.correctnessResults}/>} {!result.securityEvaluation && tab === 'Security' && <><Findings security findings={result.securityFindings}/><Panel title="Official vector validation" subtitle="Pinned NIST ACVP samples report the verified operations and limitations. Sample checks do not grant certification."><Findings findings={result.correctnessResults.filter(finding => finding.test.startsWith('NIST ACVP'))}/></Panel></>}
      {tab === 'Environment' && <><Notice>Comparisons require matching hardware, runtime, implementation versions, operations, input sizes, and measurement scope. Environment metadata is engine-reported.</Notice><Panel title="Execution environment"><dl className="crypto-metadata">{Object.entries(result.environment).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{typeof value === 'object' ? <JsonView value={value}/> : String(value ?? 'Not measured')}</dd></div>)}</dl>{!Object.keys(result.environment).length && <Empty title="No environment metadata provided"/>}</Panel><Panel title="Implementation provenance"><JsonView value={result.implementations}/></Panel></>}
      {tab === 'Raw Data' && <>{result.profiling?.configuration.mode && result.profiling.configuration.mode !== 'standard' && <Notice>Per-operation times in this run are diagnostic and include instrumentation effects.</Notice>}{!result.securityEvaluation && <StatisticsTable rows={result.operationResults}/>}<Panel title="Raw result JSON" subtitle="Includes recorded samples, configuration, environment, and findings. Use exports for machine-readable analysis."><JsonView value={result}/></Panel></>}
    </>}</div>{experiment.data && !result && <Panel title="Saved configuration"><JsonView value={experiment.data.configuration}/><button className="crypto-button" onClick={() => navigate(`/cryptography/${configurationPath}?duplicate=${encodeURIComponent(experimentId)}`)}>Edit a duplicate configuration</button></Panel>}
    {confirmCancel && <Modal title="Cancel active run" busy={busy} onClose={() => setConfirmCancel(false)}><p>Request cancellation of this job? Partial work may not produce a result. Any previous successful result stays retained.</p>{error && <Notice error>{error}</Notice>}<div className="crypto-actions"><button className="crypto-button" disabled={busy} onClick={() => setConfirmCancel(false)}>Keep running</button><button className="crypto-button crypto-danger" disabled={busy} onClick={() => void cancel()}>{busy ? 'Cancelling…' : 'Cancel run'}</button></div></Modal>}</>;
}
