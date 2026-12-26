import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { BookOpen, Play, Search } from 'lucide-react';
import { api } from './api';
import { useResource, useRunAvailability } from './hooks';
import type { Capabilities, Category, Configuration, Experiment, Implementation } from './types';
import { caseCount, categories, errorMessage, filterImplementations, hasMessageDimension, number, parseSizes, validateConfiguration } from './utils';
import { ActiveRunNotice, Notice, PageTitle, Panel, ResourceState } from './components';
import { TargetSource } from './TargetSource';
import { MeasurementConfiguration } from './Profiling';
import { quantumClass } from './quantumClass';
import { implementationTarget, LabTargetTable } from './LabSetup';

const operationNames: Record<string, string> = {
  keygen: 'Generate keys', encapsulate: 'Encapsulate', decapsulate: 'Decapsulate',
  derive: 'Derive shared secret', sign: 'Sign', verify: 'Verify', encrypt: 'Encrypt',
  decrypt: 'Decrypt', hash: 'Hash', digest: 'Digest',
};

export function Benchmark({ security = false }: { security?: boolean }) {
  const [params] = useSearchParams();
  const sourceId = params.get('duplicate');
  const resource = useResource(`configuration-${sourceId ?? ''}`, async signal => {
    const [catalog, capabilities, source] = await Promise.all([api.implementations(signal), api.capabilities(signal), sourceId ? api.experiment(sourceId, signal) : Promise.resolve(undefined)]);
    return { catalog: catalog.items, capabilities, source };
  });
  return <div className="crypto-lab-workflow">
    <PageTitle title={security ? 'Security Evaluation' : 'Benchmark Lab'}
      description={security ? 'Evaluate implementation correctness and robustness.' : 'Measure one cryptographic implementation per run.'}
      actions={<Link className="crypto-button" to="/cryptography/registry"><BookOpen size={15} aria-hidden="true"/>Algorithm Registry</Link>}/>
    <ResourceState {...resource} hasData={!!resource.data}/>
    {security && <Notice>Evaluations do not prove cryptographic security. Side-channel analysis, formal verification, full cryptanalysis, and compliance certification are outside this MVP. No aggregate security score is calculated. Supported PQC adapters also run pinned official sample vectors outside the timed measurements.</Notice>}
    {resource.data && <ConfigurationForm key={`${sourceId ?? ''}-${security}`} {...resource.data} security={security}
      initialImplementation={params.get('implementation') ?? undefined}/>}
  </div>;
}
function ConfigurationForm({ catalog, capabilities, source, initialImplementation, security }: { catalog: Implementation[]; capabilities: Capabilities; source?: Experiment; initialImplementation?: string; security: boolean }) {
  const navigate = useNavigate();
  const runAvailability = useRunAvailability();
  const initial = catalog.find(item => item.id === (initialImplementation ?? source?.configuration.implementationIds[0]));
  const [category, setCategory] = useState<Category>(initial?.category ?? 'kem');
  const [query, setQuery] = useState('');
  const [classification, setClassification] = useState('all');
  const [name, setName] = useState(source ? `${source.name} (copy)` : ''); const [description, setDescription] = useState(source?.description ?? '');
  const [config, setConfig] = useState<Configuration>(() => source ? {
    ...source.configuration,
    implementationIds: source.configuration.implementationIds.slice(0, 1),
    baselineImplementationId: undefined,
  } : {
    implementationIds: initial ? [initial.id] : [], operations: initial?.operations.slice(0, 1) ?? [],
    iterations: Math.min(100, capabilities.limits.maxIterations), warmup: Math.min(10, capabilities.limits.maxIterations), repetitions: Math.min(3, capabilities.limits.maxRepetitions),
    messageSizes: hasMessageDimension(initial?.category) ? [64, 1024] : [], randomizeOrder: false, inputSeed: 42, timeoutSeconds: capabilities.limits.timeoutSeconds,
  });
  const [sizes, setSizes] = useState(config.messageSizes.join(', '));
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [created, setCreated] = useState<Experiment>();
  const selected = catalog.find(item => item.id === config.implementationIds[0]);
  const operations = selected?.operations ?? [];
  const draft = useMemo(() => ({ ...config, messageSizes: hasMessageDimension(category) ? parseSizes(sizes) : [] }), [config, category, sizes]);
  const errors = validateConfiguration(draft, catalog, capabilities);
  const cases = caseCount(draft, category);
  const locked = busy || !!created;
  const categoryName = categories.find(item => item.id === category)?.label ?? 'Cryptography';
  const suggestedName = `${selected?.name ?? categoryName} ${security ? 'evaluation' : 'benchmark'}`.slice(0, 160);
  const categoryItems = catalog.filter(item => item.category === category);
  const visibleItems = filterImplementations(categoryItems, query)
    .filter(item => classification === 'all' || quantumClass(item) === classification);
  const validationMessages = errors.filter(message =>
    (config.implementationIds.length > 0 || message !== 'Select at least one installed implementation.') &&
    (config.operations.length > 0 || message !== 'Select operations supported by every implementation.'));

  function changeCategory(next: Category) {
    setCategory(next);
    setSizes(hasMessageDimension(next) ? '64, 1024' : '');
    setConfig(previous => ({ ...previous, implementationIds: [], operations: [] }));
  }
  function chooseImplementation(id: string) {
    const supported = catalog.find(item => item.id === id)?.operations ?? [];
    setConfig(previous => ({ ...previous, implementationIds: [id], operations: previous.operations.filter(op => supported.includes(op)) }));
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || runAvailability.blocked || errors.length) return;
    setBusy(true); setError('');
    let experiment = created;
    try {
      if (!experiment) {
        experiment = await api.create({ name: name.trim() || suggestedName, description: description.trim(),
          experimentType: security ? 'security' : 'benchmark', configuration: draft });
        setCreated(experiment);
      }
      const job = await api.run(experiment.id);
      navigate(`/cryptography/experiments/${encodeURIComponent(experiment.id)}?job=${encodeURIComponent(job.id)}&from=${security ? 'security/legacy' : 'benchmark'}`);
    } catch (e) { setError(errorMessage(e)); runAvailability.refresh(); } finally { setBusy(false); }
  }
  const numberField = (key: 'iterations' | 'warmup' | 'repetitions' | 'timeoutSeconds' | 'inputSeed',
    label: string, min: number, max: number) => (
    <label className="crypto-field">
      {label}
      <input type="number" required min={min} max={max} step={1} value={Number.isNaN(config[key]) ? '' : config[key]}
        onChange={event => setConfig(previous => ({ ...previous, [key]: event.target.valueAsNumber }))}/>
      <small>{min}–{max.toLocaleString()}</small>
    </label>
  );

  return (
    <form className="crypto-benchmark" onSubmit={submit}>
      {runAvailability.activeRun && <ActiveRunNotice run={runAvailability.activeRun}/>}
      <fieldset disabled={locked} className="crypto-configuration-fieldset crypto-stack">
        <Panel title="Choose an implementation" subtitle="Select one implementation for this run." className="crypto-registry-catalog">
          <TargetSource disabled={locked}>
            <div className="crypto-toolbar crypto-registry-toolbar crypto-benchmark-toolbar" role="search" aria-label="Filter benchmark targets">
              <label>Search
                <span className="crypto-search">
                  <Search size={15} aria-hidden="true"/>
                  <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Name, library, or parameter set"/>
                </span>
              </label>
              <label>Category
                <select value={category} onChange={event => changeCategory(event.target.value as Category)}>
                  {categories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>
              <label>Quantum classification
                <select value={classification} onChange={event => setClassification(event.target.value)}>
                  <option value="all">Any</option>
                  <option>Classical</option>
                  <option>Post-quantum</option>
                  <option>Unclassified</option>
                </select>
              </label>
              {(query || classification !== 'all') && <button type="button" className="crypto-button"
                onClick={() => { setQuery(''); setClassification('all'); }}>Clear filters</button>}
            </div>
            <div className="crypto-benchmark-selection">
              <p className="crypto-muted" role="status">{visibleItems.length} of {categoryItems.length} listed · {config.implementationIds.length} selected</p>
              {config.implementationIds.length > 0 && <button type="button" className="crypto-button" onClick={() => setConfig(previous => ({
                ...previous, implementationIds: [], operations: [],
              }))}>Clear selection</button>}
            </div>
            <LabTargetTable targets={visibleItems.map(implementationTarget)} selected={config.implementationIds[0]}
              onChange={chooseImplementation} emptyTitle={categoryItems.length ? 'No matching implementations' : 'No implementations in this category'}
              emptyText={categoryItems.length ? 'Clear the filters or try another search.' : 'Choose another category or register an implementation.'}/>
          </TargetSource>
        </Panel>

        <Panel title={security ? 'Configure evaluation' : 'Configure benchmark'} subtitle="Choose what to measure and how often to repeat it.">
          <fieldset className="crypto-benchmark-operations">
            <legend>Operations</legend>
            {operations.length ? <div className="crypto-benchmark-operation-list">{operations.map(operation => (
              <label className="crypto-benchmark-operation" key={operation}>
                <input type="checkbox" checked={config.operations.includes(operation)} onChange={event => setConfig({
                  ...config, operations: event.target.checked ? [...config.operations, operation] : config.operations.filter(value => value !== operation),
                })}/>
                {operationNames[operation] ?? operation}
              </label>
            ))}</div> : <p className="crypto-muted">{selected ? 'This implementation has no available operations.' : 'Choose an implementation to see its available operations.'}</p>}
          </fieldset>
          <div className="crypto-form-grid">
            {numberField('iterations', 'Measured calls per case', 1, capabilities.limits.maxIterations)}
            {numberField('repetitions', 'Independent repetitions', 1, capabilities.limits.maxRepetitions)}
            {hasMessageDimension(category) && <label className="crypto-field">Message sizes (bytes)
              <input required value={sizes} onChange={event => setSizes(event.target.value)} placeholder="64, 1024"/>
              <small>Separate sizes with commas. Up to 1,048,576 bytes each.</small>
            </label>}
          </div>
          <details className="crypto-benchmark-advanced">
            <summary>Advanced measurement settings</summary>
            <div className="crypto-form-grid">
              {numberField('warmup', 'Warmup calls per case', 0, Math.min(1000, capabilities.limits.maxIterations))}
              {numberField('timeoutSeconds', 'Timeout (seconds)', 1, capabilities.limits.timeoutSeconds)}
              {numberField('inputSeed', 'Synthetic input seed', 0, 2147483647)}
              <label className="crypto-check"><input type="checkbox" checked={config.randomizeOrder}
                onChange={event => setConfig({ ...config, randomizeOrder: event.target.checked })}/>Randomize execution order</label>
            </div>
            <p className="crypto-muted">The seed controls synthetic inputs and execution order.</p>
            <MeasurementConfiguration capabilities={capabilities} value={config.profiling} onChange={profiling => setConfig({ ...config, profiling })}/>
          </details>
        </Panel>
      </fieldset>

      <aside className="crypto-benchmark-review" aria-label={security ? 'Evaluation run' : 'Benchmark run'}>
        <Panel title={security ? 'Review evaluation' : 'Review benchmark'}>
          <dl className="crypto-benchmark-counts">
            <div><dt>Targets</dt><dd>{config.implementationIds.length}</dd></div>
            <div><dt>Operations</dt><dd>{config.operations.length}</dd></div>
            <div><dt>Cases</dt><dd>{number(cases, 0)}</dd></div>
          </dl>
          <p className="crypto-benchmark-samples">{Number.isFinite(cases * config.iterations)
            ? `${number(cases * config.iterations, 0)} measured calls` : 'Check measurement settings to calculate the workload.'}</p>
          {selected && <ul className="crypto-benchmark-targets" aria-label="Selected implementation"><li>{selected.name}</li></ul>}
          <label className="crypto-field">Experiment name <small>Optional</small>
            <input disabled={locked} maxLength={160} value={name} onChange={event => setName(event.target.value)} placeholder={suggestedName}/>
          </label>
          <details className="crypto-benchmark-notes" open={!!source?.description || undefined}>
            <summary>Research notes</summary>
            <label className="crypto-field"><span>Notes (optional)</span>
              <textarea disabled={locked} maxLength={4000} value={description}
                onChange={event => setDescription(event.target.value)} placeholder="Add context for this run"/>
            </label>
          </details>
          {validationMessages.length > 0 && <div className="crypto-validation"><strong>Configuration needs attention</strong>
            <ul>{validationMessages.map(message => <li key={message}>{message}</li>)}</ul>
          </div>}
          {error && <Notice error>{error}</Notice>}
          {created && <Notice>Experiment saved as “{created.name}”. <Link to={`/cryptography/experiments/${encodeURIComponent(created.id)}?from=${security ? 'security/legacy' : 'benchmark'}`}>Open saved experiment</Link></Notice>}
          <button type="submit" className="crypto-button crypto-primary crypto-benchmark-run" disabled={busy || runAvailability.blocked || errors.length > 0}>
            <Play size={15} aria-hidden="true"/>{busy ? 'Starting…' : created ? 'Retry starting experiment' : security ? 'Run evaluation' : 'Run benchmark'}
          </button>
          {!config.implementationIds.length && <p className="crypto-muted crypto-benchmark-hint">Choose an implementation to continue.</p>}
          {config.implementationIds.length > 0 && operations.length > 0 && !config.operations.length &&
            <p className="crypto-muted crypto-benchmark-hint">Choose at least one operation to run.</p>}
        </Panel>
      </aside>
    </form>
  );
}
