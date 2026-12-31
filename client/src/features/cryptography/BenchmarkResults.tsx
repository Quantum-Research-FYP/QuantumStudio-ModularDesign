import { useMemo, useState } from 'react';
import type { Result } from './types';
import { ArtifactSizes, CpuTimeChart, LatencyChart, Performance, Resources, StatisticsTable } from './charts';
import { Empty, Findings, Notice, Panel } from './components';
import { hasProfileRecords, ProfileResults } from './Profiling';
import { ExecutionEnvironment, RawJson } from './ResultGroups';
import { BenchmarkTrialsChart } from './BenchmarkTrialsChart';

export const benchmarkResultTabs = ['Overview', 'Performance', 'CPU Performance', 'Hardware Counters',
  'Memory & Resources', 'Energy Efficiency', 'Artifact Sizes', 'Correctness', 'Security', 'Environment', 'Raw Data'] as const;
type Section = typeof benchmarkResultTabs[number];

const sectionDescriptions: Record<Section, string> = {
  Overview: 'See how many cases ran and how many calls succeeded or failed. A case is one operation and input size in one repeat.',
  Performance: 'Latency is how long a call takes. Throughput is how many successful calls fit into a second of measured call time. Use the repetition charts to see how the readings vary.',
  'CPU Performance': 'Process CPU time measures processor work during a call. The profile readings show CPU use and process activity over the measured batch.',
  'Hardware Counters': 'See hardware events from the profiled batch, such as CPU cycles, instructions, and cache misses. Availability depends on the worker and its permissions.',
  'Memory & Resources': 'See the process memory after setup, its highest recorded memory use, and the increase after setup when it can be measured.',
  'Energy Efficiency': 'See energy use, average power, and work per joule for the measured power domain. Other activity in that domain can affect the readings.',
  'Artifact Sizes': 'See how many bytes the keys, ciphertexts, signatures, or shared secrets occupy. The report lists measured sizes and registry declarations separately.',
  Correctness: 'See whether the implementation produced the expected results for the recorded checks, including official test vectors when available.',
  Security: 'Review the recorded benchmark security observations and their scope. The dedicated Security tab runs its own evaluation.',
  Environment: 'See which hardware, runtime, library version, and measurement method produced the results.',
  'Raw Data': 'Inspect the exact per-case statistics, samples, and saved configuration. Use Export to download the report.',
};

export function benchmarkSections(result?: Result | null): Section[] {
  const profile = result?.profiling?.configuration;
  const captured = (group: Parameters<typeof hasProfileRecords>[1]) =>
    result ? hasProfileRecords(result.operationResults, group) : false;
  return benchmarkResultTabs.filter(tab => {
    if (tab === 'CPU Performance') return !!result?.operationResults.some(row => row.cpuStatistics?.count) || captured('performance');
    if (tab === 'Hardware Counters') return profile?.hardwareTarget === 'counters' || captured('cpu-architecture');
    if (tab === 'Energy Efficiency') return profile?.hardwareTarget === 'energy' || captured('energy');
    return true;
  });
}

function groupMeasurements(result: Result) {
  const implementations = new Map(result.implementations.map(item => [item.id, item]));
  const ids = new Set([
    ...implementations.keys(), ...result.configuration.implementationIds,
    ...[result.operationResults, result.aggregates ?? [], result.baselineComparisons ?? [],
      result.correctnessResults, result.securityFindings].flatMap(rows => rows.map(row => row.implementationId)),
  ]);

  return [...ids].map(id => {
    const implementation = implementations.get(id);
    const matches = (row: { implementationId: string }) => row.implementationId === id;
    const measurements: Result = {
      ...result,
      implementations: implementation ? [implementation] : [],
      operationResults: result.operationResults.filter(matches),
      aggregates: result.aggregates?.filter(matches),
      baselineComparisons: result.baselineComparisons?.filter(matches),
      correctnessResults: result.correctnessResults.filter(matches),
      securityFindings: result.securityFindings.filter(matches),
    };
    return { id, name: implementation?.name ?? id, measurements };
  });
}

function RunMetrics({ result }: { result: Result }) {
  const rows = result.operationResults;
  const metrics = [
    ['Recorded cases', rows.length],
    ['Successful calls', rows.reduce((n, row) => n + row.successCount, 0)],
    ['Failed calls', rows.reduce((n, row) => n + row.failureCount, 0)],
  ] as const;
  return <div className="crypto-metrics crypto-benchmark-summary">{metrics.map(([label, value]) => <div className="crypto-metric" key={label}>
    <span>{label}</span><strong>{value.toLocaleString()}</strong>
  </div>)}</div>;
}

function ImplementationOutput({ result, section, operation, grouped }: { result: Result; section: Section; operation: string; grouped: boolean }) {
  const standard = !result.profiling || result.profiling.configuration.mode === 'standard';
  switch (section) {
    case 'Overview': return <>
      <RunMetrics result={result}/>
      {result.correctnessResults.some(finding => finding.status === 'FAIL') &&
        <Notice error>One or more recorded correctness checks failed. Open Correctness for details.</Notice>}
      <LatencyChart rows={result.operationResults}/>
    </>;
    case 'Performance': return <>
      {standard && <BenchmarkTrialsChart rows={result.operationResults.filter(row =>
        (operation === 'all' || row.operation === operation) && (!row.profiling || row.profiling.mode === 'standard'))}/>}
      <Performance key={operation} result={result} operation={operation}/>
    </>;
    case 'CPU Performance': return <>
      {standard ? <CpuTimeChart rows={result.operationResults}/> : <Notice>Instrumentation can affect CPU timing. Raw Data contains the diagnostic per-call samples.</Notice>}
      {hasProfileRecords(result.operationResults, 'performance') && <ProfileResults result={result} title="CPU and process readings" group="performance"/>}
    </>;
    case 'Hardware Counters': return <ProfileResults result={result} title="Hardware Counters" group="cpu-architecture"/>;
    case 'Memory & Resources': return <><Resources result={result}/>{(result.profiling?.configuration.mode === 'memory' ||
      hasProfileRecords(result.operationResults, 'memory')) && <ProfileResults result={result} title="Detailed memory profiling" group="memory"/>}</>;
    case 'Energy Efficiency': return <ProfileResults result={result} title="Energy Efficiency" group="energy"/>;
    case 'Artifact Sizes': return <ArtifactSizes result={result}/>;
    case 'Correctness': {
      const findings = result.correctnessResults;
      const passed = findings.filter(finding => finding.status === 'PASS').length;
      const failed = findings.filter(finding => finding.status === 'FAIL').length;
      return <Panel title="Recorded checks">
        {findings.length > 0 && <p>{passed} passed · {failed} failed · {findings.length - passed - failed} other outcomes</p>}
        <Findings findings={findings}/>
      </Panel>;
    }
    case 'Security': return <Panel title="Recorded security observations"><Findings security findings={result.securityFindings}/></Panel>;
    case 'Environment': return <Panel title="Implementation provenance">
      {result.implementations.length ? <>
        <dl className="crypto-metadata">{result.implementations.map(item => <div key={item.id}>
          <dt>{item.name}</dt><dd>{item.library} {item.libraryVersion} · {item.language}<small>{item.id}</small></dd>
        </div>)}</dl>
        <RawJson title="View full implementation metadata" value={result.implementations}/>
      </> : <Empty title="No implementation metadata provided"/>}
    </Panel>;
    case 'Raw Data': return <><StatisticsTable rows={result.operationResults}/>{grouped && <RawJson title="Raw implementation measurements" value={{
      operationResults: result.operationResults, aggregates: result.aggregates, baselineComparisons: result.baselineComparisons,
      correctnessResults: result.correctnessResults, securityFindings: result.securityFindings,
    }}/>}</>;
  }
}

export function BenchmarkResults({ result, section }: { result: Result; section: Section }) {
  const groups = useMemo(() => groupMeasurements(result), [result]);
  const [implementation, setImplementation] = useState('');
  const [operation, setOperation] = useState('all');
  const operations = [...new Set(result.operationResults.map(row => row.operation))];
  const activeImplementation = groups.some(group => group.id === implementation) ? implementation : '';
  const activeOperation = operations.includes(operation) ? operation : 'all';
  const grouped = groups.length > 1;
  const showOperation = section === 'Performance' && (!result.profiling || result.profiling.configuration.mode === 'standard');

  return <>
    <div className="crypto-benchmark-section-intro"><h3>{section}</h3><p>{sectionDescriptions[section]}</p></div>
    {section === 'Environment' && <ExecutionEnvironment result={result}/>}
    {section === 'Raw Data' && result.profiling && result.profiling.configuration.mode !== 'standard' && <Notice>Per-operation times in this run are diagnostic and include instrumentation effects.</Notice>}
    {(grouped || showOperation) && <div className="crypto-toolbar">
      {grouped && <label>Implementation<select value={activeImplementation} onChange={event => setImplementation(event.target.value)}>
        <option value="">All implementations</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name} · {group.id}</option>)}
      </select></label>}
      {showOperation && <label>Operation<select value={activeOperation} onChange={event => setOperation(event.target.value)}>
        <option value="all">All operations</option>{operations.map(value => <option key={value}>{value}</option>)}
      </select></label>}
    </div>}
    {grouped ? groups.filter(group => !activeImplementation || group.id === activeImplementation).map(group => (
      <section className="crypto-implementation-results" aria-label={`${group.name} results`} key={group.id}>
        <header><h3>{group.name}</h3>{group.name !== group.id && <p className="crypto-muted">{group.id}</p>}</header>
        <ImplementationOutput result={group.measurements} section={section} operation={activeOperation} grouped/>
      </section>
    )) : <ImplementationOutput result={result} section={section} operation={activeOperation} grouped={false}/>}
    {section === 'Overview' && <Panel title="Saved measurement configuration">
      <dl className="crypto-metadata">
        <div><dt>Operations</dt><dd>{result.configuration.operations.join(', ') || 'Not recorded'}</dd></div>
        {result.configuration.messageSizes.length > 0 && <div><dt>Input sizes</dt><dd>{result.configuration.messageSizes.map(size => `${size.toLocaleString()} B`).join(', ')}</dd></div>}
        <div><dt>Measured calls per case</dt><dd>{result.configuration.iterations.toLocaleString()}</dd></div>
        <div><dt>Warmup calls per case</dt><dd>{result.configuration.warmup.toLocaleString()}</dd></div>
        <div><dt>{result.schemaVersion === 1 ? 'Repetitions' : 'Independent repetitions'}</dt><dd>{result.configuration.repetitions.toLocaleString()}</dd></div>
      </dl>
      <RawJson title="View configuration JSON" value={result.configuration}/>
    </Panel>}
    {section === 'Raw Data' && <Panel title="Raw result JSON" subtitle="Complete run with recorded samples, configuration, environment, and findings.">
      <RawJson title="View complete run JSON" value={result}/>
    </Panel>}
  </>;
}

