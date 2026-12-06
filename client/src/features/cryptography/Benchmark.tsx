import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Play } from 'lucide-react';
import { api } from './api';
import { useResource } from './hooks';
import type { Capabilities, Category, Configuration, Experiment, Implementation } from './types';
import { caseCount, categories, commonOperations, errorMessage, hasMessageDimension, parseSizes, validateConfiguration } from './utils';
import { Empty, ExperimentStep, Notice, PageTitle, ResourceState } from './components';
import { MeasurementConfiguration } from './Profiling';

export function Benchmark({ security = false }: { security?: boolean }) {
  const [params] = useSearchParams();
  const sourceId = params.get('duplicate');
  const resource = useResource(`configuration-${sourceId ?? ''}`, async signal => {
    const [catalog, capabilities, source] = await Promise.all([api.implementations(signal), api.capabilities(signal), sourceId ? api.experiment(sourceId, signal) : Promise.resolve(undefined)]);
    return { catalog: catalog.items, capabilities, source };
  });
  return <><PageTitle eyebrow={security ? 'Bounded implementation checks' : 'Sequential · binding-level measurements'} title={security ? 'Security evaluation' : 'Benchmark lab'} description={security ? 'Evaluate supported correctness and robustness checks with explicit evidence and limitations.' : 'Configure comparable operations, controlled synthetic inputs, and a reproducible measurement plan.'}/><ResourceState {...resource} hasData={!!resource.data}/>{security && <Notice>Evaluations do not prove cryptographic security. Side-channel analysis, formal verification, full cryptanalysis, and compliance certification are outside this MVP. No aggregate security score is calculated. Supported PQC adapters also run pinned official sample vectors outside the timed measurements.</Notice>}{resource.data && <ConfigurationForm key={`${sourceId ?? ''}-${security}`} {...resource.data} security={security} initialImplementation={params.get('implementation') ?? undefined} initialBaseline={params.get('baseline') ?? undefined}/>}</>;
}
function ConfigurationForm({ catalog, capabilities, source, initialImplementation, initialBaseline, security }: { catalog: Implementation[]; capabilities: Capabilities; source?: Experiment; initialImplementation?: string; initialBaseline?: string; security: boolean }) {
  const navigate = useNavigate();
  const initial = catalog.find(item => item.id === (initialImplementation ?? source?.configuration.implementationIds[0]));
  const baseline = catalog.find(item => item.id === initialBaseline && item.id !== initial?.id && item.category === initial?.category && item.available);
  const firstSelection = initial && baseline ? [initial, baseline] : initial ? [initial] : [];
  const [category, setCategory] = useState<Category>(initial?.category ?? 'kem');
  const [name, setName] = useState(source ? `${source.name} (copy)` : ''); const [description, setDescription] = useState(source?.description ?? '');
  const [config, setConfig] = useState<Configuration>(() => source?.configuration ?? {
    implementationIds: firstSelection.map(item => item.id), baselineImplementationId: baseline?.id, operations: commonOperations(firstSelection).slice(0, 1),
    iterations: Math.min(100, capabilities.limits.maxIterations), warmup: Math.min(10, capabilities.limits.maxIterations), repetitions: Math.min(3, capabilities.limits.maxRepetitions),
    messageSizes: hasMessageDimension(initial?.category) ? [64, 1024] : [], randomizeOrder: false, inputSeed: 42, timeoutSeconds: capabilities.limits.timeoutSeconds,
  });
  const [sizes, setSizes] = useState(config.messageSizes.join(', '));
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [created, setCreated] = useState<Experiment>();
  const selected = catalog.filter(item => config.implementationIds.includes(item.id));
  const operations = commonOperations(selected);
  const draft = useMemo(() => ({ ...config, messageSizes: hasMessageDimension(category) ? parseSizes(sizes) : [] }), [config, category, sizes]);
  const errors = validateConfiguration(draft, catalog, capabilities);
  const cases = caseCount(draft, category);
  function toggleImplementation(id: string) {
    const ids = config.implementationIds.includes(id) ? config.implementationIds.filter(value => value !== id) : [...config.implementationIds, id];
    const supported = commonOperations(catalog.filter(item => ids.includes(item.id)));
    setConfig({ ...config, implementationIds: ids, operations: config.operations.filter(op => supported.includes(op)), baselineImplementationId: ids.includes(config.baselineImplementationId ?? '') ? config.baselineImplementationId : undefined });
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (errors.length || !name.trim()) return;
    setBusy(true); setError('');
    let experiment = created;
    try {
      if (!experiment) { experiment = await api.create({ name: name.trim(), description: description.trim(), experimentType: security ? 'security' : 'benchmark', configuration: draft }); setCreated(experiment); }
      const job = await api.run(experiment.id);
      navigate(`/cryptography/experiments/${encodeURIComponent(experiment.id)}?job=${encodeURIComponent(job.id)}`);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <form className="crypto-stack" onSubmit={submit}>
      <fieldset disabled={busy || !!created} className="crypto-configuration-fieldset crypto-stack">
        <ExperimentStep step={1} subtitle="Choose implementations in the same category.">
          <label className="crypto-field">Category<select value={category} onChange={e => { const next = e.target.value as Category; setCategory(next); setSizes(hasMessageDimension(next) ? '64, 1024' : ''); setConfig({ ...config, implementationIds: [], operations: [], baselineImplementationId: undefined }); }}>{categories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
          <div className="crypto-implementation-list">{catalog.filter(item => item.category === category).map(item => <label className="crypto-implementation" key={item.id}><input type="checkbox" disabled={!item.available} checked={config.implementationIds.includes(item.id)} onChange={() => toggleImplementation(item.id)}/><span><strong>{item.name}</strong><small>{item.parameterSet} · {item.library} {item.libraryVersion}</small>{!item.available && <small>{item.unavailableReason || 'Unavailable'}</small>}</span></label>)}</div>
          {!catalog.some(item => item.category === category) && <Empty title="No installed implementations in this category"/>}
          <label className="crypto-field">Baseline implementation<select value={config.baselineImplementationId ?? ''} onChange={e => setConfig({ ...config, baselineImplementationId: e.target.value || undefined })}><option value="">No baseline</option>{selected.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        </ExperimentStep>
        <ExperimentStep step={2} subtitle="Choose shared operations and measurement settings.">
          <fieldset><legend>Supported operation intersection</legend>{operations.length ? operations.map(op => <label className="crypto-check" key={op}><input type="checkbox" checked={config.operations.includes(op)} onChange={e => setConfig({ ...config, operations: e.target.checked ? [...config.operations, op] : config.operations.filter(value => value !== op) })}/>{op}</label>) : <p className="crypto-muted">Select implementations with a shared operation.</p>}</fieldset>
          <div className="crypto-form-grid">
            {([
              ['iterations', 'Iterations / case', 1, capabilities.limits.maxIterations],
              ['warmup', 'Warmup / case', 0, Math.min(1000, capabilities.limits.maxIterations)],
              ['repetitions', 'Repetitions', 1, capabilities.limits.maxRepetitions],
              ['timeoutSeconds', 'Timeout (seconds)', 1, capabilities.limits.timeoutSeconds],
              ['inputSeed', 'Synthetic input seed', 0, 2147483647],
            ] as const).map(([key, label, min, max]) => (
              <label className="crypto-field" key={key}>
                {label}
                <input type="number" required min={min} max={max} step={1}
                  value={Number.isNaN(config[key]) ? '' : config[key]}
                  onChange={e => setConfig({ ...config, [key]: e.target.value === '' ? NaN : Number(e.target.value) })}/>
                <small>{min}–{max.toLocaleString()}</small>
              </label>
            ))}
          </div>
          {hasMessageDimension(category) ? <label className="crypto-field">Message sizes (bytes, comma-separated)<input required value={sizes} onChange={e => setSizes(e.target.value)} placeholder="64, 1024"/><small>0–1,048,576 bytes each; signature sizes apply to sign and verify.</small></label> : <p className="crypto-muted">This category has no message-size dimension.</p>}
          <label className="crypto-check"><input type="checkbox" checked={config.randomizeOrder} onChange={e => setConfig({ ...config, randomizeOrder: e.target.checked })}/>Randomize execution order</label>
          <p className="crypto-muted">The seed controls synthetic inputs and ordering only. It never seeds cryptographic randomness.</p>
          <MeasurementConfiguration capabilities={capabilities} value={config.profiling} onChange={profiling => setConfig({ ...config, profiling })}/>
          <details className="crypto-capabilities"><summary>Engine measurement capabilities</summary><div className="crypto-table-wrap"><table><caption>Capabilities reported by this engine</caption><thead><tr><th>Metric</th><th>Support</th><th>Unit / limitation</th></tr></thead><tbody>{capabilities.metrics.map(metric => <tr key={metric.id}><td>{metric.id}</td><td>{metric.supported ? 'Supported' : 'Not measured'}</td><td>{metric.reason || metric.unit || 'See environment metadata'}</td></tr>)}</tbody></table></div></details>
        </ExperimentStep>
      </fieldset>
      <ExperimentStep step={3}>
        <div className="crypto-grid-two">
          <label className="crypto-field">Experiment name<input disabled={busy || !!created} required maxLength={160} value={name} onChange={e => setName(e.target.value)} placeholder={security ? 'Implementation robustness evaluation' : 'Signature latency study'}/></label>
          <label className="crypto-field">Research notes<textarea disabled={busy || !!created} maxLength={4000} value={description} onChange={e => setDescription(e.target.value)} placeholder="Hypothesis, configuration rationale, or expected limitations"/></label>
        </div>
        <dl className="crypto-metadata"><div><dt>Engine</dt><dd>{capabilities.engineVersion}</dd></div><div><dt>Available workers</dt><dd>{capabilities.workers.available} / {capabilities.workers.total}</dd></div><div><dt>Cases / server limit</dt><dd>{cases} / {capabilities.limits.maxCases}</dd></div><div><dt>Measured samples requested</dt><dd>{Number.isFinite(cases * config.iterations) ? (cases * config.iterations).toLocaleString() : 'Invalid configuration'}</dd></div><div><dt>Scope</dt><dd>Sequential, binding level</dd></div></dl>
        {errors.length > 0 && <div className="crypto-validation"><strong>Configuration needs attention</strong><ul>{errors.map(message => <li key={message}>{message}</li>)}</ul></div>}
        <p className="crypto-muted">Each case and repetition uses a fresh process and separate warmup. Choose at least 10 repetitions for an interval estimate when variation is observed. Baselines compare matching operations and inputs within this run.</p>
        {error && <Notice error>{error}</Notice>}
        {created && <Notice>Experiment saved as “{created.name}”. If starting failed, retry the saved draft or open it to check its current job. <Link to={`/cryptography/experiments/${encodeURIComponent(created.id)}`}>Open saved experiment</Link></Notice>}
        <div className="crypto-submit"><span className="crypto-muted">No measurements are generated in the browser.</span><button type="submit" className="crypto-button crypto-primary" disabled={busy || errors.length > 0 || !name.trim()}><Play size={15}/>{busy ? 'Starting…' : created ? 'Retry starting saved experiment' : security ? 'Create & evaluate' : 'Create & run benchmark'}</button></div>
      </ExperimentStep>
    </form>
  );
}
