import { Link } from 'react-router-dom';
import { ArrowRight, FlaskConical } from 'lucide-react';
import { api } from './api';
import { useResource } from './hooks';
import { Empty, Notice, PageTitle, Panel, ResourceState } from './components';
import { ExperimentTable } from './History';
import { LatencyChart, MetricChart } from './charts';
import { caseLabel, date } from './utils';

export function OverviewPage() {
  const overview = useResource('overview', api.overview);
  const data = overview.data;
  const successful = data?.recentExperiments.find(item => item.status === 'completed');
  const results = useResource(`overview-result-${successful?.id ?? ''}`, signal => successful ? api.result(successful.id, signal) : Promise.resolve(null));

  return (
    <>
      <PageTitle
        title="Research overview"
        description="Monitor worker availability and review recent experiments."
        actions={<>
          <Link className="crypto-button" to="/cryptography/documentation">Research guide</Link>
          <Link className="crypto-button crypto-primary" to="/cryptography/benchmark"><FlaskConical size={16}/>New benchmark</Link>
        </>}
      />
      <ResourceState {...overview} hasData={!!data}/>
      {data && <>
        <div className="crypto-service">
          <span className={`crypto-service-dot ${data.service.connected ? 'is-connected' : ''}`} aria-hidden="true"/>
          {!data.service.enabled ? 'Execution service disabled' : data.service.connected ? 'Execution service connected' : 'Execution service disconnected'}
          <button className="crypto-button" onClick={() => { overview.retry(); results.retry(); }} disabled={overview.loading}>Refresh</button>
        </div>
        {!data.service.connected && <Notice>New execution may be unavailable. Saved experiments and retained results remain available through the gateway.</Notice>}
        <div className="crypto-metrics">
          {[
            ['Registered implementations', data.registeredImplementations],
            ['Completed experiments', data.completedExperiments],
            ['Active jobs', data.activeJobs],
            ['Available workers', data.availableWorkers ?? 'Unavailable'],
          ].map(([label, value]) => (
            <div key={label} className="crypto-metric">
              <span>{label}</span><strong>{typeof value === 'number' ? value.toLocaleString() : value}</strong>
            </div>
          ))}
        </div>
        <Panel title="Recent experiments">
          {data.recentExperiments.length > 0
            ? <ExperimentTable items={data.recentExperiments}/>
            : <Empty title="No recent experiments">Run a benchmark to see its status and results here.</Empty>}
          <Link className="crypto-inline-link" to="/cryptography/history">View experiment history <ArrowRight size={14}/></Link>
        </Panel>
        {successful && <>
          <div className="crypto-section-title">
            <div><h2>Latest completed experiment</h2><p>{successful.name}</p></div>
            <Link className="crypto-button" to={`/cryptography/experiments/${encodeURIComponent(successful.id)}`}>Inspect results</Link>
          </div>
          <ResourceState {...results} hasData={!!results.data}/>
          {results.data && results.data.operationResults.length > 0 && <>
            <p className="crypto-muted">Engine {results.data.engineVersion} · finished {date(results.data.finishedAt)}</p>
            <div className="crypto-grid-two">
              <LatencyChart rows={results.data.operationResults}/>
              <MetricChart title="Peak memory by measured case" subtitle="Missing values were not measured." unit="bytes" fields={['peak']} rows={results.data.operationResults.map(row => ({ label: caseLabel(row), peak: row.peakMemoryBytes }))}/>
            </div>
          </>}
        </>}
      </>}
    </>
  );
}
