import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from './api';
import { ActiveRunNotice, Empty, Findings, JsonView, Notice, PageTitle, Panel, ResourceState, StatusBadge } from './components';
import { implementationTarget, LabRunReview, LabTargetTable, revealInvalidSetting } from './LabSetup';
import { quantumClass } from './quantumClass';
import { TargetSource } from './TargetSource';
import { ExecutionEnvironment, RawJson, ResultGroups } from './ResultGroups';
import { useResource, useRunAvailability } from './hooks';
import type { Capabilities, Configuration, EvaluationFinding, EvaluationID, EvaluationTrial, Implementation, Result, TimingSeries } from './types';
import { categories, errorMessage, filterImplementations } from './utils';

const evaluationCategories = categories.filter(category => ['kem', 'signature', 'key-agreement'].includes(category.id));

export function SecurityEvaluation() {
  const [params] = useSearchParams();
  const sourceId = params.get('duplicate');
  const resource = useResource(`security-config-${sourceId ?? ''}`, async signal => {
    const [catalog, capabilities, source] = await Promise.all([
      api.implementations(signal), api.capabilities(signal), sourceId ? api.experiment(sourceId, signal) : undefined,
    ]);
    return { catalog: catalog.items, capabilities, source: source?.configuration };
  });
  return <div className="crypto-lab-workflow"><PageTitle title="Security Evaluation" description="Run controlled tests on authorized, reviewed implementations using synthetic inputs."/>
    <ResourceState {...resource} hasData={!!resource.data}/>
    {resource.data && <EvaluationForm key={sourceId ?? ''} {...resource.data} initial={params.get('implementation')}/>}</div>;
}

function EvaluationForm({ catalog, capabilities, source, initial }: {
  catalog: Implementation[]; capabilities: Capabilities; source?: Configuration; initial: string | null;
}) {
  const navigate = useNavigate();
  const runAvailability = useRunAvailability();
  const evaluators = capabilities.securityEvaluators ?? [];
  const [name, setName] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [classification, setClassification] = useState('all');
  const [implementation, setImplementation] = useState(source?.implementationIds[0] ?? initial ?? undefined);
  const [tests, setTests] = useState<EvaluationID[]>(source?.evaluation?.tests ?? ['conformance', 'timing', 'robustness']);
  const [samples, setSamples] = useState(source?.evaluation?.samplesPerClass ?? 256);
  const [cases, setCases] = useState(source?.evaluation?.robustnessCases ?? 24);
  const [repetitions, setRepetitions] = useState(source?.evaluation ? source.repetitions : 2);
  const [warmup, setWarmup] = useState(source?.evaluation ? source.warmup : 64);
  const [seed, setSeed] = useState(source?.inputSeed ?? 42);
  const eligible = catalog.filter(item => evaluationCategories.some(category => category.id === item.category));
  const implementations = implementation ? [implementation] : [];
  const visible = filterImplementations(eligible, query, category)
    .filter(item => classification === 'all' || quantumClass(item) === classification);
  const selected = eligible.filter(item => implementations.includes(item.id));
  const timeout = Math.min(120, capabilities.limits.timeoutSeconds, ...selected.flatMap(item => item.manifest ? [item.manifest.resources.timeoutSeconds] : []));
  const timing = tests.includes('timing'), robust = tests.includes('robustness');
  const workload = implementations.length * repetitions * ((timing ? samples * 6 + warmup * 3 : 0) + (robust ? cases : 0));
  const trials = implementations.length * tests.reduce((total, id) => total + (id === 'timing' || id === 'robustness' ? repetitions : 1), 0);
  const sampleBudget = Math.min(60000, capabilities.limits.maxSamples ?? 60000);
  const overBudget = workload > sampleBudget || trials > capabilities.limits.maxCases;
  const invalidSelection = selected.length !== implementations.length || selected.some(item => !item.available);
  const suggestedName = (selected.length === 1 ? `${selected[0].name} evaluation` : 'Security evaluation').slice(0, 200);
  const disabled = runAvailability.blocked || !tests.length || !implementations.length || invalidSelection || overBudget;
  async function run() {
    if (busy || disabled) return;
    setBusy(true); setError('');
    try {
      const config: Configuration = {
        implementationIds: implementations, operations: ['keygen'], messageSizes: [], warmup, iterations: 1, repetitions,
        inputSeed: seed, randomizeOrder: true, timeoutSeconds: timeout,
        evaluation: { tests, samplesPerClass: samples, robustnessCases: cases, environment: 'local-reviewed-worker' },
      };
      const id = saved || (await api.create({ name: name.trim() || suggestedName, experimentType: 'security', configuration: config })).id;
      setSaved(id);
      const job = await api.run(id);
      navigate(`/cryptography/experiments/${encodeURIComponent(id)}?job=${encodeURIComponent(job.id)}&from=security`);
    } catch (e) { setError(errorMessage(e)); runAvailability.refresh(); } finally { setBusy(false); }
  }
  if (!evaluators.length) return <Notice>The connected worker does not advertise dedicated security evaluators.</Notice>;
  return <form className="crypto-benchmark" onInvalidCapture={revealInvalidSetting}
    onSubmit={event => { event.preventDefault(); void run(); }}>
    {runAvailability.activeRun && <ActiveRunNotice run={runAvailability.activeRun}/>}
    <fieldset className="crypto-configuration-fieldset crypto-stack" disabled={busy || !!saved}>
      <Panel title="Choose an implementation" subtitle="Select one built-in or approved private implementation." className="crypto-registry-catalog">
        <TargetSource disabled={busy || !!saved}>
          <div className="crypto-toolbar crypto-registry-toolbar crypto-benchmark-toolbar" role="search" aria-label="Filter evaluation targets">
            <label>Search<span className="crypto-search"><Search size={15} aria-hidden="true"/>
              <input type="search" placeholder="Name, library, or parameter set" value={query} onChange={event => setQuery(event.target.value)}/>
            </span></label>
            <label>Category<select value={category} onChange={event => setCategory(event.target.value)}>
              <option value="all">All categories</option>
              {evaluationCategories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select></label>
            <label>Quantum classification<select value={classification} onChange={event => setClassification(event.target.value)}>
              <option value="all">Any</option><option>Classical</option><option>Post-quantum</option><option>Unclassified</option>
            </select></label>
            {(query || category !== 'all' || classification !== 'all') && <button type="button" className="crypto-button"
              onClick={() => { setQuery(''); setCategory('all'); setClassification('all'); }}>Clear filters</button>}
          </div>
          <div className="crypto-benchmark-selection">
            <p className="crypto-muted" role="status">{visible.length} of {eligible.length} listed · {implementations.length} selected</p>
            {implementation && <button type="button" className="crypto-button" onClick={() => setImplementation(undefined)}>Clear selection</button>}
          </div>
          <LabTargetTable targets={visible.map(implementationTarget)} selected={implementation} onChange={setImplementation}
            emptyTitle={eligible.length ? 'No matching implementations' : 'No compatible implementations'}
            emptyText={eligible.length ? 'Clear the filters or try another search.' : undefined}/>
        </TargetSource>
      </Panel>

      <Panel title="Configure evaluation" subtitle="Choose the checks to run on the selected implementation.">
        <fieldset className="crypto-benchmark-operations">
          <legend>Checks</legend>
          <div className="crypto-evaluation-checks">{evaluators.map(evaluator => <label className="crypto-benchmark-operation" key={evaluator.id}>
            <input type="checkbox" checked={tests.includes(evaluator.id)} onChange={event =>
              setTests(previous => event.target.checked ? [...previous, evaluator.id] : previous.filter(id => id !== evaluator.id))}/>
            <span><strong>{evaluator.title}</strong><small>{evaluator.requirement}</small>
              {!evaluator.supported && <StatusBadge value="Unavailable"/>}</span>
          </label>)}</div>
        </fieldset>
        <p className="crypto-muted">Include an unavailable check to record its status in the report.</p>
        <div className="crypto-form-grid">
          <label className="crypto-field">Independent repetitions<input type="number" min={timing ? 2 : 1}
            max={Math.min(5, capabilities.limits.maxRepetitions)} required value={Number.isNaN(repetitions) ? '' : repetitions}
            onChange={event => setRepetitions(event.target.valueAsNumber)}/></label>
        </div>
        <details className="crypto-benchmark-advanced">
          <summary>Advanced evaluation settings</summary>
          <div className="crypto-form-grid">
            <label className="crypto-field">Timing samples per class<input type="number" min={64} max={2000} required value={Number.isNaN(samples) ? '' : samples} onChange={event => setSamples(event.target.valueAsNumber)}/></label>
            <label className="crypto-field">Robustness cases per repetition<input type="number" min={8} max={128} required value={Number.isNaN(cases) ? '' : cases} onChange={event => setCases(event.target.valueAsNumber)}/></label>
            <label className="crypto-field">Warmup calls per timing series<input type="number" min={0} max={1000} required value={Number.isNaN(warmup) ? '' : warmup} onChange={event => setWarmup(event.target.valueAsNumber)}/></label>
            <label className="crypto-field">Synthetic input seed<input type="number" min={0} max={2147483647} required value={Number.isNaN(seed) ? '' : seed} onChange={event => setSeed(event.target.valueAsNumber)}/></label>
          </div>
          <p className="crypto-muted">Checks run on the local reviewed worker. Timing screens use public synthetic inputs and cannot establish constant-time behavior.</p>
        </details>
      </Panel>
    </fieldset>

    <LabRunReview title="Review evaluation" metrics={[
      { label: 'Targets', value: implementations.length }, { label: 'Checks', value: tests.length },
      { label: 'Cases', value: Number.isFinite(trials) ? trials.toLocaleString() : '—' },
    ]} targets={selected} name={name} suggestedName={suggestedName} onName={setName} busy={busy} error={error}
      disabled={disabled} savedHref={saved ? `/cryptography/experiments/${encodeURIComponent(saved)}?from=security` : undefined}
      runLabel="Run evaluation" hint={!implementation ? 'Choose an implementation to continue.' : !tests.length ? 'Choose at least one check to run.' : undefined}>
      {Number.isFinite(workload) && <p className="crypto-benchmark-samples">Up to {workload.toLocaleString()} timing and robustness calls · {timeout} s deadline</p>}
      {invalidSelection && <Notice error>The selected implementation is unavailable. Choose another implementation.</Notice>}
      {overBudget && <Notice error>Reduce the samples or repetitions to fit the worker’s budget.</Notice>}
    </LabRunReview>
  </form>;
}

const stat = (value: number | null) => value === null ? 'Unavailable' : value.toLocaleString(undefined, { maximumFractionDigits: 3 });

function TimingDistribution({ series, workload }: { series: TimingSeries; workload: boolean }) {
  if (!series.raw.length) return <Empty title="No timing samples recorded"/>;
  const byClass = [series.raw.filter(([label]) => label === 0), series.raw.filter(([label]) => label === 1)];
  const values = series.raw.map(([, elapsed]) => elapsed);
  const min = Math.min(...values), max = Math.max(...values);
  const width = Math.max(1, Math.ceil((max - min + 1) / 10));
  const bins = Array.from({ length: 10 }, (_, index) => byClass.map(group =>
    group.filter(([, elapsed]) => Math.floor((elapsed - min) / width) === index).length));
  const labels = workload ? ['Fixed public input', 'Random corpus input'] : ['Control class 0', 'Control class 1'];
  const data = bins.map(([fixed, random], index) => ({ bin: index + 1, fixed, random,
    range: `${min + index * width}–${min + (index + 1) * width - 1} ns` }));
  return <>
    <div className="crypto-chart" role="img" aria-label="Timing histogram by input class. Exact counts follow in the data table.">
      <ResponsiveContainer width="100%" height="100%"><BarChart data={data}>
        <CartesianGrid vertical={false} stroke="var(--color-border-strong)"/>
        <XAxis dataKey="bin" tick={{ fill: 'var(--crypto-muted)' }}/>
        <YAxis allowDecimals={false} tick={{ fill: 'var(--crypto-muted)' }}/>
        <Tooltip labelFormatter={value => data[Number(value) - 1]?.range ?? value}
          contentStyle={{ background: 'var(--color-surface)', color: 'var(--color-text)', borderColor: 'var(--color-border-strong)' }}/>
        <Legend/>
        <Bar name={labels[0]} dataKey="fixed" fill="var(--crypto-series-1)" isAnimationActive={false}/>
        <Bar name={labels[1]} dataKey="random" fill="var(--crypto-series-2)" isAnimationActive={false}/>
      </BarChart></ResponsiveContainer>
    </div>
    <details className="crypto-data-table"><summary>View timing data</summary><div className="crypto-table-wrap"><table>
      <caption>Timing counts by bin and input class</caption>
      <thead><tr><th scope="col">Bin</th><th scope="col">Range</th>{labels.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{data.map(({ bin, range, fixed, random }) => <tr key={bin}><th scope="row">{bin}</th><td>{range}</td><td>{fixed}</td><td>{random}</td></tr>)}</tbody>
    </table></div></details>
  </>;
}

const timingSeriesLabels = { workload: 'Recorded workload', positive: 'Positive control', negative: 'Negative control' } as const;
type TimingSeriesKey = keyof typeof timingSeriesLabels;

function TimingExplorer({ trials }: { trials: EvaluationTrial[] }) {
  const [repetition, setRepetition] = useState<number>();
  const [seriesKey, setSeriesKey] = useState<TimingSeriesKey>('workload');
  const measured = trials.filter(trial => trial.raw?.length || trial.controls?.positive.raw.length || trial.controls?.negative.raw.length);
  const trial = measured.find(item => item.repetition === repetition) ?? measured[0];
  if (!trial) return null;
  const series: Partial<Record<TimingSeriesKey, TimingSeries>> = { ...trial.controls };
  if (trial.raw && trial.statistics) series.workload = { raw: trial.raw, statistics: trial.statistics };
  const choices = (Object.keys(timingSeriesLabels) as TimingSeriesKey[]).filter(key => series[key]?.raw.length);
  const active = choices.includes(seriesKey) ? seriesKey : choices[0];
  const selected = series[active];
  if (!selected) return null;
  return <Panel title="Timing distribution" subtitle="Inspect the recorded input classes for one repetition and measurement series.">
    <div className="crypto-toolbar">
      <label>Timing repetition<select value={trial.repetition} onChange={event => setRepetition(Number(event.target.value))}>
        {measured.map(item => <option key={item.repetition} value={item.repetition}>{item.repetition}</option>)}
      </select></label>
      <label>Measurement series<select value={active} onChange={event => setSeriesKey(event.target.value as TimingSeriesKey)}>
        {choices.map(key => <option key={key} value={key}>{timingSeriesLabels[key]}</option>)}
      </select></label>
    </div>
    <TimingDistribution series={selected} workload={active === 'workload'}/>
  </Panel>;
}

export const securityResultSections = ['Overview', 'Security', 'Environment', 'Raw Data'] as const;

export function SecurityResults({ result, section = 'Overview' }: { result: Result; section?: typeof securityResultSections[number] }) {
  const findings = result.securityEvaluation?.findings ?? [];
  const implementations = new Map(result.implementations.map(item => [item.id, item]));
  const targets = [...new Set([...result.configuration.implementationIds, ...implementations.keys(), ...findings.map(f => f.implementationId)])]
    .map(id => ({ id, name: implementations.get(id)?.name ?? id }));
  return <div className="crypto-stack">
    {section === 'Environment' && <ExecutionEnvironment result={result}/>}
    {section === 'Raw Data' && result.profiling && result.profiling.configuration.mode !== 'standard' && <Notice>Per-operation times in this run are diagnostic and include instrumentation effects.</Notice>}
    {(section === 'Overview' || section === 'Security') && <Notice>Results describe the recorded workloads and environment. There is no combined security score.</Notice>}
    {targets.length ? <ResultGroups targets={targets}>{id => {
      const implementation = implementations.get(id);
      const targetFindings = findings.filter(f => f.implementationId === id);
      if (section === 'Environment') return <Panel title="Implementation provenance">{implementation ? <JsonView value={implementation}/> : <Empty title="No implementation metadata provided"/>}</Panel>;
      if (section === 'Raw Data') return <Panel title="Raw evaluator evidence"><RawJson title="View implementation findings and trials" value={targetFindings}/></Panel>;
      return <EvaluatorFindings findings={targetFindings}/>;
    }}</ResultGroups> : <Empty title="No retained evaluator findings"/>}
    {section === 'Raw Data' && <Panel title="Raw result JSON"><RawJson title="View complete run JSON" value={result}/></Panel>}
  </div>;
}

function EvaluatorFindings({ findings }: { findings: EvaluationFinding[] }) {
  const [filter, setFilter] = useState('');
  if (!findings.length) return <Empty title="No retained evaluator findings"/>;
  const statuses = [...new Set(findings.map(item => item.status))];
  const active = statuses.some(status => status === filter) ? filter : '';
  return <>
    <Panel title="Evaluation summary"><div className="crypto-actions" role="group" aria-label="Filter evaluator findings">
      <button type="button" className="crypto-button" aria-pressed={!active} onClick={() => setFilter('')}>All findings · {findings.length}</button>
      {statuses.map(status => <button type="button" className="crypto-button" aria-pressed={active === status} onClick={() => setFilter(status)} key={status}>
        <StatusBadge value={status}/> {findings.filter(item => item.status === status).length}
      </button>)}
    </div></Panel>
    {findings.filter(f => !active || f.status === active).map(f => <Panel key={`${f.implementationId}-${f.evaluator}-${f.check ?? ''}`} title={f.check ? 'Native zeroization' : f.methodology}
      subtitle={`${f.implementationId} · implementation ${f.implementationVersion} · evaluator ${f.version}`}>
      <StatusBadge value={f.status}/><p>{f.observed}</p><p className="crypto-muted">{f.limitations}</p>
      {f.evaluator === 'timing' && <TimingExplorer trials={f.trials}/>}
      <details><summary>Methodology & evidence</summary><p>{f.expected}</p><p className="crypto-mono">{f.reference}</p>
        {f.trials.map(trial => <div key={trial.repetition} className="crypto-stack">
          <h4>Repetition {trial.repetition} · {trial.outcome}</h4>
          {trial.checks && <Findings findings={trial.checks}/>}
          {trial.cases && <><p>{trial.cases.filter(row => row.outcome === 'expected-rejection').length} / {trial.cases.length} expected responses</p><JsonView value={trial.cases} label="Robustness case evidence"/></>}
          {trial.raw && trial.statistics && <><p>{trial.operation}. {trial.classes}</p><p>Welch t = {stat(trial.statistics.t)} · Cohen d = {stat(trial.statistics.cohenD)} · mean difference {stat(trial.statistics.differenceNs)} ns · 95% interval {trial.statistics.confidenceInterval95Ns?.map(stat).join(' to ') ?? 'Unavailable'} ns</p>
            {trial.controls && <p>Controls · positive t {stat(trial.controls.positive.statistics.t)} · negative t {stat(trial.controls.negative.statistics.t)}</p>}</>}
        </div>)}
      </details>
    </Panel>)}
  </>;
}
