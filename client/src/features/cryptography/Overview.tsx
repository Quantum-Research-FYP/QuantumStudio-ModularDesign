import { Link } from 'react-router-dom';
import { ArrowRight, Code2, FlaskConical, Network, RefreshCw, ShieldCheck } from 'lucide-react';
import { api } from './api';
import { useResource } from './hooks';
import { Empty, Notice, Panel, ResourceState } from './components';
import { ExperimentTable } from './History';
import { LatencyChart, MetricChart } from './charts';
import { caseLabel, date } from './utils';
import './overview.css';

const workflows = [
  { title: 'Algorithm Research Studio', description: 'Start from editable source, work in the Crypto IDE, and submit an implementation for review.', path: 'registry', action: 'Open the registry', Icon: Code2 },
  { title: 'Security Evaluation', description: 'Run supported conformance and robustness checks and inspect the evidence for each result.', path: 'security', action: 'Open security evaluation', Icon: ShieldCheck },
  { title: 'Network & Protocol Lab', description: 'Measure TLS handshakes and key establishment on the local worker.', path: 'protocols', action: 'Open the protocol lab', Icon: Network },
] as const;

export function OverviewPage() {
  const overview = useResource('overview', api.overview);
  const data = overview.data;
  const successful = data?.recentExperiments.find(item => item.status === 'completed');
  const results = useResource(`overview-result-${successful?.id ?? ''}`, signal => successful ? api.result(successful.id, signal) : Promise.resolve(null));

  return (
    <div className="crypto-overview">
      <header className="crypto-overview-hero">
        <h1>Cryptography experiments in your browser</h1>
        <p>Benchmark classical and post-quantum algorithms, compare measured results, and explore editable implementations in one research workspace.</p>
        <div className="crypto-overview-actions">
          <Link className="crypto-button crypto-primary" to="/cryptography/benchmark"><FlaskConical size={17} aria-hidden="true"/>Run a benchmark</Link>
          <Link className="crypto-button" to="/cryptography/compare">Compare results</Link>
          <Link className="crypto-button" to="/cryptography/documentation">Research guide</Link>
        </div>
      </header>

      <section className="crypto-overview-workflows" aria-labelledby="crypto-overview-workflows">
        <h2 id="crypto-overview-workflows">Choose a research workflow</h2>
        <div className="crypto-overview-cards">{workflows.map(({ title, description, path, action, Icon }) => (
          <Link key={path} className="crypto-overview-card" to={`/cryptography/${path}`}>
            <span className="crypto-overview-card-icon"><Icon size={21} aria-hidden="true"/></span>
            <h3>{title}</h3><p>{description}</p>
            <span className="crypto-overview-card-action">{action}<ArrowRight size={15} aria-hidden="true"/></span>
          </Link>
        ))}</div>
      </section>

      <section className="crypto-overview-activity" aria-labelledby="crypto-overview-activity">
        <div className="crypto-overview-activity-heading">
          <h2 id="crypto-overview-activity">Experiment activity</h2>
          <div className="crypto-service">
            {data && <span className="crypto-overview-service-state" role="status">
              <span className={`crypto-service-dot ${data.service.connected ? 'is-connected' : ''}`} aria-hidden="true"/>
              {!data.service.enabled ? 'Worker disabled' : data.service.connected ? 'Worker connected' : 'Worker disconnected'}
            </span>}
            <button type="button" className="crypto-button" onClick={() => { overview.retry(); if (successful) results.retry(); }} disabled={overview.loading}>
              <RefreshCw size={14} aria-hidden="true"/>Refresh
            </button>
          </div>
        </div>
        <ResourceState {...overview} hasData={!!data}/>
        {data && <>
          {!data.service.connected && <Notice>New runs may be unavailable. You can still open saved results.</Notice>}
          <dl className="crypto-metrics">
            {[
              ['Registered implementations', data.registeredImplementations],
              ['Completed experiments', data.completedExperiments],
              ['Active jobs', data.activeJobs],
              ['Available workers', data.availableWorkers ?? 'Unavailable'],
            ].map(([label, value]) => (
              <div key={label} className="crypto-metric"><dt>{label}</dt><dd>{typeof value === 'number' ? value.toLocaleString() : value}</dd></div>
            ))}
          </dl>
          <Panel title="Recent experiments">
            {data.recentExperiments.length > 0
              ? <ExperimentTable items={data.recentExperiments}/>
              : <Empty title="No recent experiments">Run a benchmark to see its status and results here.</Empty>}
            <Link className="crypto-inline-link" to="/cryptography/history">View experiment history <ArrowRight size={14} aria-hidden="true"/></Link>
          </Panel>
          {successful && <>
            <div className="crypto-section-title">
              <div><h2>Latest completed experiment</h2><p>{successful.name}</p></div>
              <Link className="crypto-button" to={`/cryptography/experiments/${encodeURIComponent(successful.id)}?from=overview`}>Inspect results</Link>
            </div>
            <ResourceState {...results} hasData={!!results.data}/>
            {results.data && results.data.operationResults.length > 0 && <>
              <p className="crypto-muted">Engine {results.data.engineVersion} · finished {date(results.data.finishedAt)}</p>
              <div className="crypto-grid-two">
                <LatencyChart rows={results.data.operationResults}/>
                <MetricChart title="Peak memory by measured case" subtitle="Missing values were not measured." unit="bytes" fields={['peak']} rows={results.data.operationResults.map(row => ({ label: caseLabel(row), caseDetails: row, peak: row.peakMemoryBytes }))}/>
              </div>
            </>}
          </>}
        </>}
      </section>
    </div>
  );
}
