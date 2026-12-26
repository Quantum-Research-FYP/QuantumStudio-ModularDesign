import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowRight, Braces, ClipboardCheck, Code2, Download, FileCode, Library, Package, Send } from 'lucide-react';
import { request } from './api';
import { Empty, JsonView, Notice, PageTitle, Panel, ResourceState } from './components';
import { RegistryActionLink, RegistryDialog, registryActionPaths } from './RegistryDialog';
import { studioPath } from './studio-api';
import { useResource } from './hooks';
import { date, downloadText as download, errorMessage } from './utils';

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

function SdkDownloads({ sdk }: { sdk: Sdk }) {
  const files = [
    { name: 'interfaces.py', label: 'Adapter interfaces', content: sdk.interfaces, Icon: Code2 },
    { name: 'manifest.json', label: 'Example manifest', content: json(sdk.manifest), Icon: Braces },
    { name: 'source.json', label: 'Example source package', content: json(sdk.artifact), Icon: Package },
    { name: 'sdk_example.py', label: 'Example Python adapter', content: sdk.artifact.files[0]?.content, Icon: FileCode },
  ];
  return <ul className="crypto-sdk-files">{files.map(({ name, label, content, Icon }) => content !== undefined && (
    <li key={name}><button type="button" onClick={() => download(name, content)}>
      <Icon size={17} aria-hidden="true"/><span><strong>{label}</strong><code>{name}</code></span>
      <Download size={16} aria-hidden="true"/>
    </button></li>
  ))}</ul>;
}
export function ResearchSdk() {
  const resource = useResource('research-sdk', signal => request<Sdk>(root + '/sdk', 'GET', undefined, signal));
  return <RegistryDialog title="Researcher SDK" description="Build and submit an implementation from the Crypto IDE.">
    <div className="crypto-sdk-layout">
      <section className="crypto-sdk-start" aria-labelledby="crypto-sdk-start-title">
        <span className="crypto-sdk-icon"><Library size={21} aria-hidden="true"/></span>
        <div><h3 id="crypto-sdk-start-title">Start with editable source</h3>
          <p>Templates include the algorithm source, an SDK adapter, and a README that walks through the implementation.</p></div>
        <div className="crypto-sdk-start-actions">
          <Link className="crypto-button crypto-primary" to={`${studioPath}?mode=templates`}>Browse templates <ArrowRight size={15} aria-hidden="true"/></Link>
          <Link to={`${studioPath}?mode=scratch`}>Develop from scratch</Link>
        </div>
      </section>
      <div className="crypto-sdk-columns">
        <section className="crypto-sdk-workflow" aria-labelledby="crypto-sdk-workflow-title">
          <h3 id="crypto-sdk-workflow-title">From draft to review</h3>
          <ol role="list">
            <li><Code2 size={18} aria-hidden="true"/><div><strong>Edit the source</strong><p>Open the algorithm files from Explorer and update <code>manifest.json</code> with your metadata and dependencies.</p></div></li>
            <li><ClipboardCheck size={18} aria-hidden="true"/><div><strong>Save and validate</strong><p>Check SDK methods, syntax, and package structure in the Problems panel. Validation is static.</p></div></li>
            <li><Send size={18} aria-hidden="true"/><div><strong>Submit for review</strong><p>Submit a saved version after validation passes. Benchmarking requires approval and worker installation.</p></div></li>
          </ol>
        </section>
        <section className="crypto-sdk-reference" aria-labelledby="crypto-sdk-reference-title">
          <h3 id="crypto-sdk-reference-title">SDK reference files</h3>
          <p>Adapter contract v1 and the reviewed PyCA Ed25519 example.</p>
          <ResourceState {...resource} hasData={!!resource.data}/>
          {resource.data && <SdkDownloads sdk={resource.data}/>}
        </section>
      </div>
      <div className="crypto-sdk-footer">
        <details><summary>Package requirements and local validation</summary>
          <p>The execution contract supports key encapsulation, signatures, and key agreement. Pin dependencies and record build and target details in the manifest.</p>
          <p>Use a flat JSON source package with up to eight files and 128 KiB of framed UTF-8 content. To check the example package, run this from the worker repository.</p>
          <pre className="crypto-code" tabIndex={0}><code>python -m app.algorithms.sdk manifest.json source.json</code></pre>
        </details>
        <RegistryActionLink to={registryActionPaths.registerMetadata}>Register reviewed metadata</RegistryActionLink>
      </div>
    </div>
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
        <Link className="crypto-button" to="/cryptography/compare">Compare saved results</Link></div>}
      {!detail.executionAvailable && <p className="crypto-muted">A matching worker installation and passing isolated checks are required before this version can run.</p>}
    </Panel>
    <div className="crypto-grid-two"><Panel title="Static validation"><Checks items={detail.version.staticChecks}/></Panel><Panel title="Execution validation"><Checks items={detail.version.validation?.checks}/></Panel></div>
    <Panel title="Manifest and artifact"><JsonView value={detail.version.manifest}/><div className="crypto-actions">
      <button className="crypto-button" onClick={() => download('manifest.json', json(detail.version.manifest))}>Download version manifest</button>
      <button className="crypto-button" onClick={() => void request<Artifact>(url(versionId) + '/artifact').then(data => download('research-source.json', json(data))).catch(e => setError(errorMessage(e)))}>Download source package</button>
      {detail.isOwner && <><Link className="crypto-button" to={`${studioPath}?mode=revise&version=${encodeURIComponent(versionId)}`}>Edit as new version</Link>
        <Link className="crypto-button" to={`${studioPath}?mode=fork&version=${encodeURIComponent(versionId)}`}>Fork version</Link></>}
    </div></Panel>
    <div className="crypto-grid-two"><Panel title="Version history"><ul>{detail.history.map(v => <li key={v.id}><Link to={page(v.id)}>{v.version}</Link> · {stateLabel(v.state)}</li>)}</ul></Panel>
      <Panel title="Benchmark history">{!detail.benchmarkHistory.length ? <Empty title="No benchmark runs recorded"/> : <ul>{detail.benchmarkHistory.map(e => <li key={e.id}>{detail.isOwner ? <Link to={`/cryptography/experiments/${e.id}?from=registry`}>{e.name}</Link> : e.name} · {e.status}</li>)}</ul>}</Panel></div>
    <Panel title="Review audit trail"><ol>{detail.version.events.map((e, i) => <li key={i}>{e.action} · {date(e.at)}{e.note && <p>{e.note}</p>}</li>)}</ol></Panel>
  </>}</>;
}
