import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from './api';
import { Empty, ExperimentStep, Findings, JsonView, Notice, PageTitle, Panel, ResourceState, StatusBadge } from './components';
import { useResource } from './hooks';
import type { Capabilities, Configuration, EvaluationID, Implementation, Result, TimingSeries } from './types';
import { errorMessage } from './utils';

export function SecurityEvaluation() {
  const [params] = useSearchParams();
  const sourceId = params.get('duplicate');
  const resource = useResource(`security-config-${sourceId ?? ''}`, async signal => {
    const [catalog, capabilities, source] = await Promise.all([
      api.implementations(signal), api.capabilities(signal), sourceId ? api.experiment(sourceId, signal) : undefined,
    ]);
    return { catalog: catalog.items, capabilities, source: source?.configuration };
  });
  return <><PageTitle title="Security Evaluation" description="Run controlled tests on authorized, reviewed implementations using synthetic inputs."/>
    <ResourceState {...resource} hasData={!!resource.data}/>
    {resource.data && <EvaluationForm key={sourceId ?? ''} {...resource.data} initial={params.get('implementation')}/>}</>;
}

function EvaluationForm({ catalog, capabilities, source, initial }: {
  catalog: Implementation[]; capabilities: Capabilities; source?: Configuration; initial: string | null;
}) {
  const navigate = useNavigate();
  const evaluators = capabilities.securityEvaluators ?? [];
  const [name, setName] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [implementations, setImplementations] = useState(source?.implementationIds ?? (initial ? [initial] : []));
  const [tests, setTests] = useState<EvaluationID[]>(source?.evaluation?.tests ?? ['conformance', 'timing', 'robustness']);
  const [samples, setSamples] = useState(source?.evaluation?.samplesPerClass ?? 256);
  const [cases, setCases] = useState(source?.evaluation?.robustnessCases ?? 24);
  const [repetitions, setRepetitions] = useState(source?.evaluation ? source.repetitions : 2);
  const [warmup, setWarmup] = useState(source?.evaluation ? source.warmup : 64);
  const [seed, setSeed] = useState(source?.inputSeed ?? 42);
  const selected = catalog.filter(item => implementations.includes(item.id));
  const timeout = Math.min(120, capabilities.limits.timeoutSeconds, ...selected.flatMap(item => item.manifest ? [item.manifest.resources.timeoutSeconds] : []));
  const timing = tests.includes('timing'), robust = tests.includes('robustness');
  const workload = implementations.length * repetitions * ((timing ? samples * 6 + warmup * 3 : 0) + (robust ? cases : 0));
  const trials = implementations.length * tests.reduce((total, id) => total + (id === 'timing' || id === 'robustness' ? repetitions : 1), 0);
  const sampleBudget = Math.min(60000, capabilities.limits.maxSamples ?? 60000);
  const overBudget = workload > sampleBudget || trials > capabilities.limits.maxCases;
  const invalidSelection = selected.length !== implementations.length || selected.some(item => !item.available);
  async function run() {
    setBusy(true); setError('');
    try {
      const config: Configuration = {
        implementationIds: implementations, operations: ['keygen'], messageSizes: [], warmup, iterations: 1, repetitions,
        inputSeed: seed, randomizeOrder: true, timeoutSeconds: timeout,
        evaluation: { tests, samplesPerClass: samples, robustnessCases: cases, environment: 'local-reviewed-worker' },
      };
      const id = saved || (await api.create({ name: name.trim(), experimentType: 'security', configuration: config })).id;
      setSaved(id);
      const job = await api.run(id);
      navigate(`/cryptography/experiments/${encodeURIComponent(id)}?job=${encodeURIComponent(job.id)}`);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  if (!evaluators.length) return <Notice>The connected worker does not advertise dedicated security evaluators.</Notice>;
  return <form className="crypto-stack" onSubmit={event => { event.preventDefault(); void run(); }}>
    <fieldset className="crypto-configuration-fieldset crypto-stack" disabled={busy || !!saved}>
      <ExperimentStep step={1} subtitle="Select up to eight built-in or approved private versions.">
        <div className="crypto-comparison-picks">{catalog.filter(item => item.available && ['kem', 'signature', 'key-agreement'].includes(item.category)).map(item =>
          <label className="crypto-check" key={item.id}><input type="checkbox" checked={implementations.includes(item.id)}
            disabled={!implementations.includes(item.id) && implementations.length >= 8}
            onChange={event => setImplementations(event.target.checked ? [...implementations, item.id] : implementations.filter(id => id !== item.id))}/>
            <span>{item.name}<small>{item.id} · {item.manifest?.version ?? item.libraryVersion}</small></span></label>)}</div>
        {invalidSelection && <Notice error>A saved selection is unavailable. <button type="button" className="crypto-button" onClick={() => setImplementations([])}>Clear selections</button></Notice>}
      </ExperimentStep>
      <ExperimentStep step={2}>
        <h3>Evaluators</h3>
        <p className="crypto-muted">Unavailable evaluators can be included to record the worker’s capability state.</p>
        <div className="crypto-grid-two">{evaluators.map(ev => <label className="crypto-check" key={ev.id}>
          <input type="checkbox" checked={tests.includes(ev.id)} onChange={event => setTests(event.target.checked ? [...tests, ev.id] : tests.filter(id => id !== ev.id))}/>
          <span>{ev.title} <StatusBadge value={ev.supported ? 'available' : 'NOT SUPPORTED'}/><small>{ev.requirement}</small></span>
        </label>)}</div>
        <h3>Methodology and workload</h3>
        <div className="crypto-grid-two">
          <label className="crypto-field">Execution environment<select value="local-reviewed-worker" onChange={() => undefined}><option value="local-reviewed-worker">Local reviewed worker</option></select></label>
          <label className="crypto-field">Timing samples per class<input type="number" min={64} max={2000} required value={samples} onChange={e => setSamples(e.target.valueAsNumber)}/></label>
          <label className="crypto-field">Robustness cases per repetition<input type="number" min={8} max={128} required value={cases} onChange={e => setCases(e.target.valueAsNumber)}/></label>
          <label className="crypto-field">Independent repetitions<input type="number" min={timing ? 2 : 1} max={Math.min(5, capabilities.limits.maxRepetitions)} required value={repetitions} onChange={e => setRepetitions(e.target.valueAsNumber)}/></label>
          <label className="crypto-field">Warmup calls per timing series<input type="number" min={0} max={1000} required value={warmup} onChange={e => setWarmup(e.target.valueAsNumber)}/></label>
          <label className="crypto-field">Synthetic input seed<input type="number" min={0} max={2147483647} required value={seed} onChange={e => setSeed(e.target.valueAsNumber)}/></label>
        </div>
        <p>{trials} evaluation cases · up to {workload.toLocaleString()} timing and robustness calls · {timeout} s run deadline</p>
        {overBudget && <Notice error>Reduce the selection, samples, or repetitions to fit the worker’s budget.</Notice>}
        <Notice>Timing classes use public synthetic inputs. A screening result cannot establish constant-time behavior or certify security.</Notice>
      </ExperimentStep>
    </fieldset>
    <ExperimentStep step={3}>
      <label className="crypto-field">Experiment name<input required maxLength={200} value={name} disabled={busy || !!saved} onChange={e => setName(e.target.value)}/></label>
      {error && <Notice error>{error}</Notice>}
      <div className="crypto-actions">
        {saved && <Link to={`/cryptography/experiments/${encodeURIComponent(saved)}`}>Open the saved evaluation</Link>}
        <button type="submit" className="crypto-button crypto-primary" disabled={busy || !name.trim() || !tests.length || !implementations.length || invalidSelection || overBudget}>{busy ? 'Starting…' : saved ? 'Retry starting evaluation' : 'Create & run evaluation'}</button>
      </div>
    </ExperimentStep>
  </form>;
}

const stat = (value: number | null) => value === null ? 'Unavailable' : value.toLocaleString(undefined, { maximumFractionDigits: 3 });

function Distribution({ series }: { series: TimingSeries }) {
  const byClass = [series.raw.filter(([label]) => label === 0), series.raw.filter(([label]) => label === 1)];
  const values = series.raw.map(([, elapsed]) => elapsed);
  const min = Math.min(...values), max = Math.max(...values);
  const width = Math.max(1, Math.ceil((max - min + 1) / 10));
  const bins = Array.from({ length: 10 }, (_, index) => byClass.map(group =>
    group.filter(([, elapsed]) => Math.floor((elapsed - min) / width) === index).length));
  const highest = Math.max(1, ...bins.flat());
  return <table className="crypto-distribution"><caption>Timing distribution in nanoseconds. Bars show counts in a shared bin.</caption>
    <thead><tr><th scope="col">Range (ns)</th><th scope="col">Fixed public input</th><th scope="col">Random corpus input</th></tr></thead>
    <tbody>{bins.map((bin, index) => <tr key={index}><th scope="row">{min + index * width}–{min + (index + 1) * width - 1}</th>
      {bin.map((count, label) => <td key={label}><meter aria-label={label === 0 ? 'Fixed input count' : 'Random input count'} min={0} max={highest} value={count}/>{count}</td>)}
    </tr>)}</tbody></table>;
}

export function SecurityResults({ result }: { result: Result }) {
  const findings = result.securityEvaluation?.findings ?? [];
  if (!findings.length) return <Empty title="No retained evaluator findings"/>;
  return <div className="crypto-stack"><Notice>Results describe the recorded workloads and environment. There is no combined security score.</Notice>
    <Panel title="Evaluation summary"><div className="crypto-actions">{[...new Set(findings.map(item => item.status))].map(status =>
      <span key={status}><StatusBadge value={status}/> {findings.filter(item => item.status === status).length}</span>)}</div></Panel>
    {findings.map(f => <Panel key={`${f.implementationId}-${f.evaluator}-${f.check ?? ''}`} title={f.check ? 'Native zeroization' : f.methodology}
      subtitle={`${f.implementationId} · implementation ${f.implementationVersion} · evaluator ${f.version}`}>
      <StatusBadge value={f.status}/><p>{f.observed}</p><p className="crypto-muted">{f.limitations}</p>
      <details><summary>Methodology & evidence</summary><p>{f.expected}</p><p className="crypto-mono">{f.reference}</p>
        {f.trials.map(trial => <div key={trial.repetition} className="crypto-stack">
          <h4>Repetition {trial.repetition} · {trial.outcome}</h4>
          {trial.checks && <Findings findings={trial.checks}/>}
          {trial.cases && <><p>{trial.cases.filter(row => row.outcome === 'expected-rejection').length} / {trial.cases.length} expected responses</p><JsonView value={trial.cases} label="Robustness case evidence"/></>}
          {trial.raw && trial.statistics && <><p>{trial.operation}. {trial.classes}</p><p>Welch t = {stat(trial.statistics.t)} · Cohen d = {stat(trial.statistics.cohenD)} · mean difference {stat(trial.statistics.differenceNs)} ns · 95% interval {trial.statistics.confidenceInterval95Ns?.map(stat).join(' to ') ?? 'Unavailable'} ns</p>
            {trial.controls && <p>Controls · positive t {stat(trial.controls.positive.statistics.t)} · negative t {stat(trial.controls.negative.statistics.t)}</p>}
            <Distribution series={{ raw: trial.raw, statistics: trial.statistics }}/></>}
        </div>)}
      </details>
    </Panel>)}
  </div>;
}
