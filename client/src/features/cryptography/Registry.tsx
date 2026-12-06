import { useState, type FormEvent } from 'react';
import { Link, Outlet, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChevronDown, Plus, Search } from 'lucide-react';
import { api } from './api';
import { useResource } from './hooks';
import { ResearchList } from './Research';
import { RegistryActionLink, RegistryDialog, registryActionPaths, registryPath } from './RegistryDialog';
import type { Implementation, Registration, Validation } from './types';
import { bytes, categories, errorMessage, filterImplementations } from './utils';
import { Empty, JsonView, Notice, PageTitle, Panel, ResourceState, StatusBadge } from './components';

const registryViews = [
  { id: 'all', label: 'All Implementations', shortLabel: 'All', to: registryPath },
  { id: 'built-in', label: 'Built-in Implementations', shortLabel: 'Built-in', to: `${registryPath}?view=built-in` },
  { id: 'mine', label: 'My Implementations', shortLabel: 'Mine', to: `${registryPath}?view=mine` },
] as const;

const operationLabels: Record<string, string> = {
  keygen: 'Key Generation',
  sign: 'Signing',
  verify: 'Signature Verification',
  encapsulate: 'Encapsulation',
  decapsulate: 'Decapsulation',
  derive: 'Shared Secret Derivation',
  encrypt: 'Encryption',
  decrypt: 'Decryption',
  hash: 'Hashing',
};

function operationLabel(operation: string) {
  return operationLabels[operation] ?? operation.replace(/[-_]/g, ' ').replace(/^./, letter => letter.toUpperCase());
}

function registrySummary(items: Implementation[]) {
  let classical = 0;
  let postQuantum = 0;
  let custom = 0;
  for (const item of items) {
    if (item.custom) custom++;
    // The catalog has no explicit quantum classification for arbitrary submissions.
    if (/^FIPS (203|204|205)$/i.test(item.standardization) ||
        /^(ML-KEM|ML-DSA|SLH-DSA)(?:-|$)/i.test(item.algorithmId)) {
      postQuantum++;
    } else if (/classical/i.test(item.standardization) || /^Ed25519$/i.test(item.algorithmId)) {
      classical++;
    }
  }
  return [['Total', items.length], ['Classical', classical], ['Post-quantum', postQuantum], ['Custom', custom]] as const;
}

export function Registry() {
  const resource = useResource('registry', api.implementations);
  const [params] = useSearchParams();
  const view = registryViews.find(entry => entry.id === params.get('view'))?.id ?? 'all';
  return (
    <div className="crypto-registry">
      <PageTitle title="Algorithm Registry" actions={
        <>
          <RegistryActionLink className="crypto-button crypto-primary" to={registryActionPaths.newImplementation}><Plus size={15} aria-hidden="true"/>New Implementation</RegistryActionLink>
          <RegistryActionLink className="crypto-button" to={registryActionPaths.sdk}>Researcher SDK</RegistryActionLink>
          <details className="crypto-registry-advanced">
            <summary className="crypto-button">Advanced Actions <ChevronDown size={14} aria-hidden="true"/></summary>
            <div><RegistryActionLink to={registryActionPaths.registerMetadata} onClick={event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              const menu = event.currentTarget.closest('details');
              if (menu) {
                menu.open = false;
                menu.querySelector('summary')?.focus();
              }
            }}>Register reviewed metadata</RegistryActionLink></div>
          </details>
        </>
      }/>
      {resource.data && (
        <dl className="crypto-metrics crypto-registry-summary" aria-label="Registry totals">
          {registrySummary(resource.data.items).map(([label, count]) => (
            <div className="crypto-metric" key={label}><dt>{label}</dt><dd>{count.toLocaleString()}</dd></div>
          ))}
        </dl>
      )}
      <nav className="crypto-tabs crypto-registry-views" aria-label="Registry views">
        {registryViews.map(entry => (
          <Link key={entry.id} to={entry.to} aria-label={entry.label} aria-current={view === entry.id ? 'page' : undefined}>
            <span className="crypto-registry-view-full">{entry.label}</span>
            <span className="crypto-registry-view-short">{entry.shortLabel}</span>
          </Link>
        ))}
      </nav>
      {view === 'mine' ? <ResearchList embedded/> : <RegistryCatalog resource={resource} builtIn={view === 'built-in'}/>}
      <Outlet/>
    </div>
  );
}

function RegistryCatalog({ resource, builtIn }: {
  resource: ReturnType<typeof useResource<Awaited<ReturnType<typeof api.implementations>>>>;
  builtIn: boolean;
}) {
  const capabilities = useResource('registry-capabilities', api.capabilities);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [availability, setAvailability] = useState('all');
  const [kind, setKind] = useState('all');
  const [classification, setClassification] = useState('all');
  const scope = (resource.data?.items ?? []).filter(item => !builtIn || !item.custom);
  const items = filterImplementations(scope, query, category, availability).filter(item =>
    (builtIn || kind === 'all' || (kind === 'custom') === item.custom) &&
    (classification === 'all' || (item.manifest?.classification ?? (item.standardization ? 'standardized' : 'experimental')) === classification));
  const canEvaluate = capabilities.data?.securityEvaluators?.some(evaluator => evaluator.supported) ?? false;
  const filtered = Boolean(query.trim() || category !== 'all' || availability !== 'all' ||
    (!builtIn && kind !== 'all') || classification !== 'all');

  function clearFilters() {
    setQuery('');
    setCategory('all');
    setAvailability('all');
    setKind('all');
    setClassification('all');
  }

  return (
    <>
      <ResourceState {...resource} hasData={!!resource.data}/>
      {resource.data?.connected === false && <Notice>Execution service disconnected. Showing cached registry metadata.</Notice>}
      {resource.data && (
        <Panel title="Implementation catalog" className="crypto-registry-catalog">
          <div className="crypto-toolbar crypto-registry-toolbar" role="search" aria-label="Filter implementations">
            <label>
              Search
              <span className="crypto-search">
                <Search size={15} aria-hidden="true"/>
                <input type="search" placeholder="Name, library, or parameter set" value={query} onChange={e => setQuery(e.target.value)}/>
              </span>
            </label>
            <label>Category
              <select value={category} onChange={e => setCategory(e.target.value)}>
                <option value="all">Any</option>
                {categories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            <label>Availability
              <select value={availability} onChange={e => setAvailability(e.target.value)}>
                <option value="all">Any status</option><option value="available">Available</option><option value="unavailable">Unavailable</option>
              </select>
            </label>
            {!builtIn && <label>Ownership
              <select value={kind} onChange={e => setKind(e.target.value)}>
                <option value="all">Any owner</option><option value="built-in">Built-in</option><option value="custom">Custom</option>
              </select>
            </label>}
            <label>Classification
              <select value={classification} onChange={e => setClassification(e.target.value)}>
                <option value="all">Any class</option><option value="standardized">Standardized</option><option value="experimental">Experimental</option>
              </select>
            </label>
            {filtered && <button type="button" className="crypto-button" onClick={clearFilters}>Clear filters</button>}
          </div>
          <p className="crypto-muted crypto-registry-count" role="status">{items.length} of {scope.length} implementations</p>
          {items.length > 0 ? <RegistryTable items={items} canEvaluate={canEvaluate}/> :
            <Empty title={filtered ? 'No matching implementations' : builtIn ? 'No built-in implementations' : 'Registry is empty'}>
              {filtered ? 'Clear or adjust your filters to see more results.' : 'Installed, allowlisted implementations will appear here.'}
            </Empty>}
        </Panel>
      )}
    </>
  );
}

function RegistryTable({ items, canEvaluate }: { items: Implementation[]; canEvaluate: boolean }) {
  return (
    <div className="crypto-table-wrap crypto-registry-table">
      <table aria-label="Implementation catalog" role="table">
        <thead role="rowgroup"><tr role="row">
          {['Implementation', 'Category', 'Library', 'Operations', 'Availability', 'Actions'].map(label => <th key={label} scope="col" role="columnheader">{label}</th>)}
        </tr></thead>
        <tbody role="rowgroup">{items.map(item => {
          const id = encodeURIComponent(item.id);
          const detail = `${registryPath}/${id}`;
          const supportsEvaluation = canEvaluate && item.operations.includes('keygen') &&
            ['kem', 'signature', 'key-agreement'].includes(item.category);
          return (
            <tr key={item.id} role="row">
              <th scope="row" role="rowheader">
                <Link to={detail}>{item.name}</Link>
                <small className="crypto-mono">{item.id}</small>
                {(item.parameterSet || item.custom) && <small>{[item.parameterSet, item.managed ? 'Private custom' : item.custom ? 'Custom' : ''].filter(Boolean).join(' · ')}</small>}
              </th>
              <td role="cell"><span className="crypto-registry-cell-label" aria-hidden="true">Category</span>
                {categories.find(category => category.id === item.category)?.label ?? item.category}<small>{item.family}</small>
              </td>
              <td role="cell"><span className="crypto-registry-cell-label" aria-hidden="true">Library</span>
                {item.library}<small>{item.libraryVersion} · {item.language}</small>
              </td>
              <td role="cell"><span className="crypto-registry-cell-label" aria-hidden="true">Operations</span>
                <ul className="crypto-registry-operations">{item.operations.map(operation => <li key={operation}>{operationLabel(operation)}</li>)}</ul>
                {!item.operations.length && <span className="crypto-muted">None reported</span>}
              </td>
              <td role="cell"><span className="crypto-registry-cell-label" aria-hidden="true">Availability</span>
                <StatusBadge value={item.available ? 'available' : 'unavailable'}/>
                {item.unavailableReason && <small>{item.unavailableReason}</small>}
              </td>
              <td role="cell" className="crypto-registry-row-action-cell"><div className="crypto-registry-row-actions">
                <Link to={detail} aria-label={`View details for ${item.name}`}>View Details</Link>
                {item.available && item.operations.length > 0 && <Link to={`/cryptography/benchmark?implementation=${id}`} aria-label={`Benchmark ${item.name}`}>Benchmark</Link>}
                {item.available && supportsEvaluation && <Link to={`/cryptography/security?implementation=${id}`} aria-label={`Security evaluation for ${item.name}`}>Security Evaluation</Link>}
              </div></td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}

export function ImplementationDetail() {
  const { implementationId = '' } = useParams();
  const resource = useResource('registry', api.implementations);
  const item = resource.data?.items.find(entry => entry.id === implementationId);
  const [validation, setValidation] = useState<Validation>(); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  async function validate() { setBusy(true); setError(''); try { setValidation(await api.validate(implementationId)); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } }
  return <><PageTitle eyebrow="Algorithm registry" title={item?.name ?? 'Implementation detail'} actions={<Link className="crypto-button" to="/cryptography/registry">Back to registry</Link>}/><ResourceState {...resource} hasData={!!resource.data}/>{item ? <><div className="crypto-grid-two"><Panel title="Metadata & provenance"><dl className="crypto-metadata">{(['id', 'algorithmId', 'category', 'family', 'parameterSet', 'standardization', 'securityClaim', 'library', 'libraryVersion', 'language', 'sourceReference', 'sourceRevision', 'optimization', 'contractVersion'] as const).map(key => <div key={key}><dt>{key}</dt><dd>{item[key] || 'Not provided'}</dd></div>)}</dl></Panel><div className="crypto-stack"><Panel title="Execution availability"><StatusBadge value={item.available ? 'available' : 'unavailable'}/><p>{item.unavailableReason || 'Availability is reported by the installed engine.'}</p><p>Supported operations: {item.operations.join(', ') || 'None reported'}.</p><p>{item.managed ? 'Approved private research implementation.' : item.custom ? 'Reviewed catalog example.' : 'Built-in catalog implementation.'}</p><div className="crypto-actions"><button className="crypto-button" onClick={() => void validate()} disabled={busy}>{busy ? 'Validating…' : 'Validate installed adapter'}</button>{item.available && <Link className="crypto-button crypto-primary" to={`/cryptography/benchmark?implementation=${encodeURIComponent(item.id)}`}>Configure benchmark</Link>}</div>{error && <Notice error>{error}</Notice>}{validation && <ValidationResult validation={validation}/>}</Panel>{item.manifest && <Panel title="Research provenance"><JsonView value={item.manifest}/><Link to="/cryptography/my-implementations">Open your version history</Link></Panel>}<Panel title="Declared artifact sizes"><dl className="crypto-metadata">{Object.entries(item.artifactSizes).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{bytes(value)}</dd></div>)}</dl>{!Object.keys(item.artifactSizes).length && <p>Not measured or declared.</p>}</Panel></div></div><Notice>Security claims and standardization metadata describe the algorithm or library. They do not certify this deployment or establish resistance to implementation attacks.</Notice></> : !resource.loading && resource.data && <Empty title="Implementation not found">The catalog may have changed.</Empty>}</>;
}
function ValidationResult({ validation }: { validation: Validation }) {
  return <div className="crypto-validation"><p><strong>{validation.valid ? 'Metadata valid' : 'Validation failed'}</strong> · {validation.executable ? 'Installed adapter executable' : 'Not executable'}</p><ul>{validation.checks.map((check, i) => <li key={i}><StatusBadge value={check.passed ? 'PASS' : 'FAIL'}/> <strong>{check.name}</strong> — {check.message}</li>)}</ul></div>;
}
export function RegisterImplementation() {
  const resource = useResource('registration-catalog', api.implementations);
  const navigate = useNavigate();
  const [step, setStep] = useState(0); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [validation, setValidation] = useState<Validation>(); const [saved, setSaved] = useState(false);
  const [form, setForm] = useState<Registration>({ implementationId: '', name: '', version: '', description: '', researcher: '', sourceReference: '', license: '', language: '', contractVersion: 1, operations: [], sourceRevision: '' });
  const item = resource.data?.items.find(entry => entry.id === form.implementationId);
  function select(entry?: Implementation) {
    setForm(previous => ({ ...previous, implementationId: entry?.id ?? '', name: entry?.name ?? '', version: entry?.libraryVersion ?? '', language: entry?.language ?? '', sourceReference: entry?.sourceReference ?? '', sourceRevision: entry?.sourceRevision ?? '', operations: entry?.operations ?? [] }));
    setValidation(undefined); setSaved(false);
  }
  async function submit(e: FormEvent) {
    e.preventDefault(); setError('');
    if (step === 0) { if (!item?.available) { setError('Select an available installed implementation.'); return; } setStep(1); return; }
    if (step === 1) { setStep(2); return; }
    setBusy(true);
    try {
      if (!saved) { await api.register(form); setSaved(true); }
      setValidation(await api.validate(form.implementationId));
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return <RegistryDialog title="Register reviewed metadata" description="Attach researcher metadata to an installed allowlisted adapter. Registration never uploads, imports, or executes code." busy={busy}><ResourceState {...resource} hasData={!!resource.data}/><ol className="crypto-steps">{['Installed adapter', 'Research metadata', 'Review & validate'].map((title, index) => <li key={title} aria-current={step === index ? 'step' : undefined}>{index + 1}. {title}</li>)}</ol><form onSubmit={submit} className="crypto-form"><Panel title={['Choose installed adapter', 'Describe your research registration', 'Review exact metadata'][step]}>
    {step === 0 && <><label className="crypto-field">Allowlisted implementation<select required value={form.implementationId} onChange={e => select(resource.data?.items.find(entry => entry.id === e.target.value))}><option value="">Select an installed implementation</option>{resource.data?.items.map(entry => <option key={entry.id} value={entry.id} disabled={!entry.available}>{entry.name} · {entry.library} {entry.libraryVersion}{!entry.available ? ' (unavailable)' : ''}</option>)}</select></label><Notice>New algorithm code requires administrator review and an installed adapter before it can appear here. Dynamic plugins, source uploads, and arbitrary package installation are not supported.</Notice></>}
    {step === 1 && <div className="crypto-form-grid">{(['name', 'version', 'researcher', 'license', 'language', 'sourceReference', 'sourceRevision'] as const).map(key => <label className="crypto-field" key={key}>{({ name: 'Display name', version: 'Version', researcher: 'Researcher / team', license: 'License', language: 'Language', sourceReference: 'Source reference', sourceRevision: 'Source revision' })[key]}<input value={form[key]} required maxLength={key === 'sourceReference' ? 2000 : 200} onChange={e => setForm({ ...form, [key]: e.target.value })}/></label>)}<label className="crypto-field crypto-span-two">Description<textarea required maxLength={4000} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })}/></label><fieldset className="crypto-span-two"><legend>Declared supported operations</legend>{item?.operations.map(operation => <label className="crypto-check" key={operation}><input type="checkbox" checked={form.operations.includes(operation)} onChange={e => setForm({ ...form, operations: e.target.checked ? [...form.operations, operation] : form.operations.filter(value => value !== operation) })}/>{operation}</label>)}</fieldset></div>}
    {step === 2 && <><JsonView value={form}/>{saved && <Notice>Metadata saved. Validation can be retried without registering again.</Notice>}{validation && <ValidationResult validation={validation}/>}</>}
    {error && <Notice error>{error}</Notice>}<div className="crypto-actions crypto-form-actions">{step > 0 && !saved && <button type="button" className="crypto-button" disabled={busy} onClick={() => setStep(step - 1)}>Back</button>}{!validation?.valid && <button className="crypto-button crypto-primary" disabled={busy || (step === 0 && !item) || (step === 1 && !form.operations.length)}>{busy ? 'Saving & validating…' : step < 2 ? 'Continue' : saved ? 'Retry validation' : 'Register & validate'}</button>}{validation && <button className="crypto-button" type="button" onClick={() => navigate(`/cryptography/registry/${encodeURIComponent(form.implementationId)}`)}>View implementation</button>}</div>
  </Panel></form></RegistryDialog>;
}
