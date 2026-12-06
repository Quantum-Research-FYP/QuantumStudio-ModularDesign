import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { request, api } from './api';
import { Empty, JsonView, Notice, PageTitle, Panel, ResourceState } from './components';
import { RegistryActionLink, RegistryDialog, registryActionPaths } from './RegistryDialog';
import { useResource } from './hooks';
import { categories, date, errorMessage } from './utils';

type Manifest = Record<string, unknown>;
type Artifact = { files: { path: string; content: string }[] };
type Sdk = { manifest: Manifest; artifact: Artifact; interfaces: string };
type Version = { id: string; key: string; ownerId: string; state: string; manifest: Manifest; updatedAt: string;
  staticChecks?: Check[]; validation?: { id: string; checks?: Check[] };
  events: { action: string; actor: string; at: string; note?: string }[] };
type Check = { name: string; passed: boolean; detail: string };
type Detail = { version: Version; executionAvailable: boolean; canReview: boolean; isOwner: boolean;
  history: { id: string; version: string; state: string }[];
  benchmarkHistory: { id: string; name: string; status: string }[] };
const root = '/research';
const url = (id: string) => `${root}/versions/${encodeURIComponent(id)}`;
const page = (id: string) => `/cryptography/implementations/${encodeURIComponent(id)}`;
const name = (v: Version) => String(v.manifest.name ?? v.key);
const stateLabel = (state: string) => state === 'ready' ? 'Ready for benchmarking' : state.replaceAll('-', ' ');
const json = (data: unknown) => JSON.stringify(data, null, 2);

function download(filename: string, text: string) {
  const object = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = object; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(object), 1000);
}
function SdkDownloads({ sdk }: { sdk: Sdk }) {
  return <div className="crypto-actions">
    <button type="button" className="crypto-button" onClick={() => download('interfaces.py', sdk.interfaces)}>Adapter interfaces</button>
    <button type="button" className="crypto-button" onClick={() => download('manifest.json', json(sdk.manifest))}>Example manifest</button>
    <button type="button" className="crypto-button" onClick={() => download('source.json', json(sdk.artifact))}>Example source package</button>
    <button type="button" className="crypto-button" onClick={() => download('sdk_example.py', sdk.artifact.files[0].content)}>Python adapter source</button>
  </div>;
}
export function ResearchSdk() {
  const resource = useResource('research-sdk', signal => request<Sdk>(root + '/sdk', 'GET', undefined, signal));
  return <RegistryDialog title="Researcher SDK" description="Adapter contract v1, submission format, and reviewed Ed25519 example.">
    <ResourceState {...resource} hasData={!!resource.data}/>
    {resource.data && <Panel title="Downloads"><SdkDownloads sdk={resource.data}/></Panel>}
    <Panel title="Implement and validate">
      <p>Implement the typed contract for KEM, signatures or key agreement. Keep library calls inside the adapter. Implement cleanup for adapter-owned resources. Hash, AEAD and password-hash interfaces are reserved for future engine support.</p>
      <p>Pin package versions in the manifest and declare the reviewed build and targets. A native dependency can sit behind reviewed Python bindings. Send source as a flat JSON text package, with at most eight files and 48 KiB of framed UTF-8 content.</p>
      <p>From the worker repository, run <code>python -m app.algorithms.sdk manifest.json source.json</code> to validate the official demo files locally. Submit the version for static checks and separate administrator review.</p>
      <p>The demonstration uses PyCA Ed25519. The worker verifies an installed version and runs real functional checks in isolation before it becomes selectable.</p>
    </Panel>
    <div className="crypto-actions"><RegistryActionLink className="crypto-button crypto-primary" to={registryActionPaths.newImplementation}>New Implementation</RegistryActionLink></div>
  </RegistryDialog>;
}

export function ResearchList({ review = false, embedded = false }: { review?: boolean; embedded?: boolean }) {
  const resource = useResource(`research-list-${review}`, signal => request<{ items: Version[]; canReview?: boolean }>(
    root + (review ? '/review' : ''), 'GET', undefined, signal));
  const reviewLink = !review && resource.data?.canReview && <Link className="crypto-button" to="/cryptography/review">Review workspace</Link>;
  return <>{embedded ? null : <PageTitle title={review ? 'Implementation review' : 'My Implementations'} description={review ? 'Review and authorize separately owned submissions.' : 'Track private, versioned submissions and their benchmark readiness.'}
    actions={<><Link className="crypto-button" to="/cryptography/sdk">Researcher SDK</Link>{!review && <Link className="crypto-button crypto-primary" to="/cryptography/algorithms/new">New Implementation</Link>}{reviewLink}</>}/>}
    {embedded && reviewLink && <div className="crypto-actions crypto-registry-review">{reviewLink}</div>}
    <ResourceState {...resource} hasData={!!resource.data}/>
    {resource.data && <Panel title="Implementation versions">{!resource.data.items.length ? <Empty title="No implementation versions yet"/> :
      <div className="crypto-table-wrap"><table><caption>Private submissions and review status</caption><thead><tr><th>Implementation</th><th>Owner</th><th>Classification</th><th>State</th><th>Updated</th></tr></thead><tbody>
        {resource.data.items.map(v => <tr key={v.id}><th scope="row"><Link to={page(v.id)}>{name(v)}</Link><small>{v.key}</small></th><td>{review ? v.ownerId : 'Your account'}</td><td>{String(v.manifest.classification)}</td><td>{stateLabel(v.state)}</td><td>{date(v.updatedAt)}</td></tr>)}
      </tbody></table></div>}</Panel>}</>;
}

const initial: Manifest = { schemaVersion: 1, contractVersion: 1, category: 'signature', language: 'Python',
  classification: 'experimental', operations: ['keygen', 'sign', 'verify'], dependencies: [],
  targetOS: ['darwin', 'linux'], targetArch: ['arm64', 'x86_64'],
  resources: { memoryMiB: 128, timeoutSeconds: 120 }, references: [], securityClaims: '' };
const lines = (value: string) => value.split(',').map(x => x.trim()).filter(Boolean);

export function ResearchWizard() {
  const navigate = useNavigate();
  const sdk = useResource('research-sdk', signal => request<Sdk>(root + '/sdk', 'GET', undefined, signal));
  const [step, setStep] = useState(0);
  const [manifest, setManifest] = useState<Manifest>(initial);
  const [artifact, setArtifact] = useState('');
  const [status, setStatus] = useState({ busy: false, error: '' });
  const write = (key: string, value: unknown) => setManifest(old => ({ ...old, [key]: value }));
  const labelInput = (key: string, label: string, required = true) => <label className="crypto-field" key={key}>{label}<input required={required} value={String(manifest[key] ?? '')}
    onChange={e => write(key, e.target.value)}/></label>;
  async function fileText(file: File | undefined, onRead: (value: string) => void) {
    if (!file) return;
    if (file.size > 100 * 1024) { setStatus({ busy: false, error: 'Select a bounded JSON file under 100 KiB.' }); return; }
    try { const value = await file.text(); JSON.parse(value); onRead(value); setStatus({ busy: false, error: '' }); }
    catch { setStatus({ busy: false, error: 'Choose a valid JSON file.' }); }
  }
  async function proceed(event: FormEvent) {
    event.preventDefault();
    if (step < 2) { setStep(step + 1); return; }
    setStatus({ busy: true, error: '' });
    try {
      const v = await request<Version>(root, 'POST', { manifest, artifact: JSON.parse(artifact) });
      navigate(page(v.id), { replace: true });
    } catch (error) { setStatus({ busy: false, error: errorMessage(error) }); }
  }
  const resources = manifest.resources as Record<string, unknown> | undefined;
  return <RegistryDialog title="New Implementation" description="Submit a private source package for static validation and separate review." busy={status.busy}>
    <ol className="crypto-steps">{['Algorithm', 'Implementation', 'Package validation', 'Review', 'Benchmark readiness'].map((item, i) =>
      <li key={item} aria-current={i === step ? 'step' : undefined}>{item}</li>)}</ol>
    <Panel title="Templates">
      <p><Link to={registryActionPaths.sdk} target="_blank" rel="noopener">Researcher SDK (opens in a new tab)</Link></p>
      {sdk.data && <><SdkDownloads sdk={sdk.data}/><button className="crypto-button" onClick={() => {
      setManifest(sdk.data!.manifest); setArtifact(json(sdk.data!.artifact)); setStep(0);
    }}>Use reviewed Ed25519 example</button></>}
      <label className="crypto-field">Load manifest JSON<input type="file" accept=".json,application/json" onChange={e => void fileText(e.target.files?.[0], t => {
        const value = JSON.parse(t);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Manifest must be a JSON object.');
        setManifest(value);
      })}/></label>
    </Panel>
    <form onSubmit={proceed}><fieldset disabled={status.busy} className="crypto-configuration-fieldset">
      <Panel title={['Algorithm information', 'Implementation details', 'Review package'][step]}>
        {step === 0 && <div className="crypto-form-grid">
          {labelInput('algorithmId', 'Algorithm ID')}{labelInput('algorithmName', 'Algorithm name')}
          <label className="crypto-field">Primitive category<select value={String(manifest.category ?? '')} onChange={e => write('category', e.target.value)}>{categories.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
          {labelInput('family', 'Mathematical family')}{labelInput('parameterSet', 'Parameter set')}{labelInput('author', 'Author or organization')}{labelInput('license', 'License')}
          <label className="crypto-field">Classification<select value={String(manifest.classification ?? '')} onChange={e => write('classification', e.target.value)}><option value="experimental">Experimental</option><option value="standardized">Standardized</option></select></label>
          <label className="crypto-field">Description<textarea required value={String(manifest.description ?? '')} onChange={e => write('description', e.target.value)}/></label>
          <label className="crypto-field">Research references (comma-separated HTTPS URLs)<input defaultValue={Array.isArray(manifest.references) ? manifest.references.join(', ') : ''} onChange={e => write('references', lines(e.target.value))}/></label>
          {labelInput('securityClaims', 'Published security claims', false)}
        </div>}
        {step === 1 && <div className="crypto-form-grid">
          {labelInput('implementationId', 'Implementation ID (research-...)')}{labelInput('name', 'Implementation name')}{labelInput('version', 'Version (major.minor.patch)')}
          <label className="crypto-field">Language<select value={String(manifest.language ?? '')} onChange={e => write('language', e.target.value)}><option>Python</option><option>C</option><option>C++</option></select></label>
          {labelInput('sourceReference', 'Source repository reference')}{labelInput('sourceRevision', 'Source revision')}{labelInput('artifactDigest', 'Artifact SHA-256 digest')}{labelInput('build', 'Build configuration')}
          {(['operations', 'targetOS', 'targetArch'] as const).map(key => <label className="crypto-field" key={key}>{({ operations: 'Operations', targetOS: 'Target OS', targetArch: 'Target architecture' })[key]} (comma-separated)
            <input required defaultValue={Array.isArray(manifest[key]) ? manifest[key].join(', ') : ''} onChange={e => write(key, lines(e.target.value))}/></label>)}
          <label className="crypto-field">Dependencies (JSON list)<textarea defaultValue={json(manifest.dependencies ?? [])} onBlur={e => {
            try { write('dependencies', JSON.parse(e.target.value)); setStatus({ busy: false, error: '' }); }
            catch { setStatus({ busy: false, error: 'Dependencies must be a JSON list of name and version objects.' }); }
          }}/></label>
          {(['memoryMiB', 'timeoutSeconds'] as const).map(key => <label className="crypto-field" key={key}>{key === 'memoryMiB' ? 'Memory requirement (MiB)' : 'Timeout (seconds)'}
            <input type="number" min={1} required value={String(resources?.[key] ?? '')} onChange={e => write('resources', { ...resources, [key]: Number(e.target.value) })}/></label>)}
        </div>}
        {step === 2 && <>
          <Notice>A draft validates the manifest, package shape, and digest. A separate administrator must review and match it to an installed version before execution validation.</Notice>
          <label className="crypto-field">Source package JSON<input type="file" accept=".json,application/json" onChange={e => void fileText(e.target.files?.[0], setArtifact)}/></label>
          <label className="crypto-field">Source package<textarea required value={artifact} onChange={e => setArtifact(e.target.value)}/></label>
          <details><summary>Manifest preview</summary><JsonView value={manifest}/></details>
        </>}
        {status.error && <Notice error>{status.error}</Notice>}
        <div className="crypto-actions">{step > 0 && <button type="button" className="crypto-button" onClick={() => setStep(step - 1)}>Back</button>}
          <button type="submit" className="crypto-button crypto-primary">{status.busy ? 'Saving…' : step < 2 ? 'Continue' : 'Save private draft'}</button></div>
      </Panel>
    </fieldset></form></RegistryDialog>;
}

function Checks({ items }: { items?: Check[] }) {
  return items?.length ? <ul>{items.map(check => <li key={check.name}><strong>{check.name}</strong> · {check.passed ? 'Pass' : 'See evidence'}<p>{check.detail}</p></li>)}</ul> : <Empty title="No validation evidence recorded"/>;
}
export function ResearchDetail() {
  const { versionId = '' } = useParams();
  const resource = useResource(`research-detail-${versionId}`, signal => request<Detail>(url(versionId), 'GET', undefined, signal));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const detail = resource.data;
  async function act(action: string) {
    setError(''); setBusy(true);
    try { await request(url(versionId) + '/actions', 'POST', { action, ...(note.trim() ? { note } : {}) }); resource.retry(); setNote(''); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  const button = (action: string, label: string) => <button className="crypto-button" disabled={busy || (['approve', 'reject', 'disable'].includes(action) && !note.trim())} onClick={() => void act(action)}>{label}</button>;
  async function baseline(v: Version) {
    try {
      const { items } = await api.implementations();
      const target = items.find(i => !i.custom && i.category === v.manifest.category
        && i.algorithmId.toLowerCase() === v.manifest.algorithmId);
      if (!target) { setError('No matching built-in baseline is available. Start a benchmark and choose a compatible baseline.'); return; }
      navigate(`/cryptography/benchmark?implementation=${encodeURIComponent(v.key)}&baseline=${encodeURIComponent(target.id)}`);
    } catch (e) { setError(errorMessage(e)); }
  }
  const navigate = useNavigate();
  return <><ResourceState {...resource} hasData={!!detail}/>{detail && <>
    <PageTitle title={name(detail.version)} description={String(detail.version.manifest.description)} actions={<Link className="crypto-button" to={detail.isOwner ? '/cryptography/my-implementations' : '/cryptography/review'}>Back to versions</Link>}/>
    <Panel title={stateLabel(detail.version.state)} subtitle={detail.version.key}>
      {error && <Notice error>{error}</Notice>}
      {detail.isOwner && detail.version.state === 'draft' && button('submit', 'Submit for review')}
      {detail.isOwner && detail.version.state === 'submitted' && button('check', 'Run static validation')}
      {detail.isOwner && ['draft', 'ready', 'disabled', 'rejected', 'validation-failed'].includes(detail.version.state) && button('archive', 'Archive version')}
      {detail.canReview && !detail.isOwner && <div className="crypto-actions">
        {['pending-review', 'approved', 'installed', 'ready'].includes(detail.version.state) && <label className="crypto-field">Review feedback<input value={note} onChange={e => setNote(e.target.value)}/></label>}
        {detail.version.state === 'pending-review' && <>{button('approve', 'Approve version')}{button('reject', 'Reject version')}</>}
        {detail.version.state === 'approved' && button('install', 'Verify worker installation')}
        {detail.version.state === 'installed' && (detail.version.validation ? button('refresh-validation', 'Refresh execution validation') : button('validate', 'Run isolated validation'))}
        {['approved', 'installed', 'ready'].includes(detail.version.state) && button('disable', 'Disable version')}
      </div>}
      {detail.executionAvailable && <div className="crypto-actions"><Link className="crypto-button crypto-primary" to={`/cryptography/benchmark?implementation=${encodeURIComponent(detail.version.key)}`}>Start Benchmark</Link>
        <button className="crypto-button" onClick={() => void baseline(detail.version)}>Compare Against Baseline</button></div>}
      {!detail.executionAvailable && <p className="crypto-muted">A matching worker installation and passing isolated checks are required before this version can run.</p>}
    </Panel>
    <div className="crypto-grid-two"><Panel title="Static validation"><Checks items={detail.version.staticChecks}/></Panel><Panel title="Execution validation"><Checks items={detail.version.validation?.checks}/></Panel></div>
    <Panel title="Manifest and artifact"><JsonView value={detail.version.manifest}/><div className="crypto-actions">
      <button className="crypto-button" onClick={() => download('manifest.json', json(detail.version.manifest))}>Download version manifest</button>
      <button className="crypto-button" onClick={() => void request<Artifact>(url(versionId) + '/artifact').then(data => download('research-source.json', json(data))).catch(e => setError(errorMessage(e)))}>Download source package</button>
      {detail.isOwner && <Link className="crypto-button" to="/cryptography/algorithms/new">Create another version</Link>}
    </div></Panel>
    <div className="crypto-grid-two"><Panel title="Version history"><ul>{detail.history.map(v => <li key={v.id}><Link to={page(v.id)}>{v.version}</Link> · {stateLabel(v.state)}</li>)}</ul></Panel>
      <Panel title="Benchmark history">{!detail.benchmarkHistory.length ? <Empty title="No benchmark runs recorded"/> : <ul>{detail.benchmarkHistory.map(e => <li key={e.id}>{detail.isOwner ? <Link to={`/cryptography/experiments/${e.id}`}>{e.name}</Link> : e.name} · {e.status}</li>)}</ul>}</Panel></div>
    <Panel title="Review audit trail"><ol>{detail.version.events.map((e, i) => <li key={i}>{e.action} · {date(e.at)}{e.note && <p>{e.note}</p>}</li>)}</ol></Panel>
  </>}</>;
}
