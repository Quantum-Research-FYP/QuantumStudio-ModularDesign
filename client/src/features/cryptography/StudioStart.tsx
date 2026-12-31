import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, BookOpen, Code2, FolderOpen, Library, Upload } from 'lucide-react';
import { Empty, Notice, PageTitle, Panel, ResourceState } from './components';
import { useResource } from './hooks';
import { manifestJson, projectPage, readManifest, studioApi, studioPath, type Draft, type Origin } from './studio-api';
import { blankTemplate, ed25519Template, importDraft, starter, studioCategories, studioOperations, templates, type StudioCategory } from './studio-templates';
import { templateCode } from './studio-template-code';
import { date, errorMessage } from './utils';

const paths = '/cryptography/registry';
const choices = [
  { mode: 'scratch', label: 'Develop from Scratch', description: 'Create a private project with the SDK interface for your primitive.', Icon: Code2 },
  { mode: 'templates', label: 'Start from Template', description: 'Browse starter projects and the reviewed SDK example.', Icon: Library },
  { mode: 'import', label: 'Import Project', description: 'Open existing source files, a manifest, or an SDK JSON package.', Icon: Upload },
  { mode: 'mine', label: 'My Research', description: 'Resume private drafts or open a submitted version.', Icon: FolderOpen },
] as const;

export function StudioActions() {
  return <nav className="crypto-studio-actions" aria-label="Research workflows">{choices.map(({ mode, label, description, Icon }) =>
    <Link key={mode} to={mode === 'mine' ? `${paths}?view=mine` : `${studioPath}?mode=${mode}`}>
      <span className="crypto-studio-action-icon"><Icon size={18} aria-hidden="true"/></span>
      <strong>{label}</strong><ArrowRight className="crypto-studio-action-arrow" size={15} aria-hidden="true"/>
      <span className="crypto-studio-action-description">{description}</span>
    </Link>)}</nav>;
}

export function StudioProjectsList() {
  const resource = useResource('studio-projects', studioApi.projects);
  return <Panel title="Private research projects" className="crypto-studio-projects">
    <ResourceState {...resource} hasData={!!resource.data}/>
    {resource.data && (resource.data.items.length ? <div className="crypto-table-wrap"><table>
      <caption>Editable projects</caption><thead><tr><th>Project</th><th>Updated</th><th>Actions</th></tr></thead>
      <tbody>{resource.data.items.map(item => {
        const manifest = readManifest(item.manifestText);
        return <tr key={item.id}><th scope="row"><Link to={projectPage(item.id)}>{String(manifest?.name || 'Untitled research project')}</Link>
          <small>{String(manifest?.implementationId ?? 'Draft manifest')}{item.origin ? ' · derived project' : ''}</small></th>
          <td>{date(item.updatedAt)}</td><td><div className="crypto-actions">
            <Link to={projectPage(item.id)}>Open</Link><Link to={`${studioPath}?mode=duplicate&project=${item.id}`}>Duplicate</Link>
            <Link to={`${studioPath}?mode=fork&project=${item.id}`}>Fork</Link>
          </div></td></tr>;
      })}</tbody>
    </table></div> : <Empty title="No research projects yet"><Link to={`${studioPath}?mode=scratch`}>Start a project</Link></Empty>)}
  </Panel>;
}

export function StudioStart() {
  const [params] = useSearchParams();
  const mode = params.get('mode');
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<StudioCategory>('kem');
  const [filter, setFilter] = useState('all');
  const [type, setType] = useState('all');
  const [selection, setSelection] = useState<File[]>([]);
  const version = params.get('version');
  const project = params.get('project');

  async function create(load: () => Draft | Promise<Draft>, origin?: Origin) {
    setError(''); setBusy(true);
    try { const draft = await load(); const saved = await studioApi.create(draft, origin); navigate(projectPage(saved.id), { replace: true }); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }
  async function copy() {
    const origin = version ? { type: 'version' as const, id: version } : project ? { type: 'project' as const, id: project } : undefined;
    if (!origin) return;
    await create(async () => {
      const source = origin.type === 'project' ? await studioApi.project(origin.id) : undefined;
      let manifest = source ? readManifest(source.manifestText) : undefined;
      let files = source?.files;
      if (origin.type === 'version') {
        const [detail, artifact] = await Promise.all([studioApi.version(origin.id), studioApi.artifact(origin.id)]);
        if (!detail.isOwner) throw new Error('Only the owner can use this version as a project source.');
        manifest = detail.version.manifest;
        files = artifact.files;
      }
      if (!files || !manifest) throw new Error('Fix the source manifest JSON before copying this project.');
      const suffix = crypto.randomUUID().slice(0, 8);
      if (mode === 'revise') return { files, manifestText: manifestJson({ ...manifest, version: String(manifest.version ?? '0.1.0').replace(/\d+$/, part => String(Number(part) + 1)) }) };
      return { files, manifestText: manifestJson({ ...manifest, name: `${String(manifest.name ?? 'Research')} (${mode === 'fork' ? 'fork' : 'copy'})`.slice(0, 150),
        implementationId: `${String(manifest.implementationId ?? 'research-adapter').slice(0, 51)}-${suffix}`, version: '0.1.0' }) };
    }, origin);
  }

  const title = choices.find(choice => choice.mode === mode)?.label ?? (mode === 'revise' ? 'Create a new version' : mode === 'fork' ? 'Fork research project' : mode === 'duplicate' ? 'Duplicate project' : 'Create implementation');
  const matches = (name: string, family: string, description: string) => `${name} ${family} ${description}`.toLowerCase().includes(query.trim().toLowerCase());
  const visible = templates.filter(item => (type === 'all' || type === (item.id === 'blank' ? 'skeleton' : 'working'))
    && (filter === 'all' || filter === item.category) && matches(item.name, item.family, item.description));
  const showExample = (type === 'all' || type === 'reviewed') && (filter === 'all' || filter === 'signature') && matches('Reviewed Ed25519 SDK example', 'Elliptic curves', 'PyCA signature RFC 8032');
  return <div className="crypto-lab-workflow crypto-stack crypto-studio-start">
    <PageTitle title={title} actions={<Link className="crypto-button" to={paths}>Back to registry</Link>}/>
    {error && <Notice error>{error}</Notice>}
    {mode === 'scratch' && <Panel title="Choose the SDK interface">
      <label className="crypto-field">Primitive<select value={category} onChange={event => setCategory(event.target.value as StudioCategory)}>
        {Object.entries(studioCategories).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
      </select></label><button className="crypto-button crypto-primary" disabled={busy} onClick={() => void create(() => starter(blankTemplate, category))}>Create project</button>
    </Panel>}
    {mode === 'import' && <Panel title="Import source or an SDK package">
      <p>Choose flat UTF-8 files or an SDK JSON source package. You can include a separate manifest.json.</p>
      <label className="crypto-field">Project files<input type="file" multiple accept=".py,.c,.cpp,.h,.hpp,.md,.txt,.json"
        onChange={event => setSelection(Array.from(event.target.files ?? []))}/></label>
      <button className="crypto-button crypto-primary" disabled={!selection.length || busy} onClick={() => void create(() => importDraft(selection))}>Import to Studio</button>
    </Panel>}
    {mode === 'templates' && <>
      <div className="crypto-toolbar crypto-studio-template-filters" role="search" aria-label="Filter templates">
        <label>Search<input type="search" value={query} onChange={event => setQuery(event.target.value)}/></label>
        <label>Primitive<select value={filter} onChange={event => setFilter(event.target.value)}><option value="all">Any</option>
          {Object.entries(studioCategories).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
        <label>Template type<select value={type} onChange={event => setType(event.target.value)}><option value="all">Any</option>
          <option value="working">Editable algorithm</option><option value="skeleton">Blank adapter</option><option value="reviewed">Reviewed example</option></select></label>
      </div>
      {!visible.length && !showExample && <Empty title="No matching templates"/>}
      <div className="crypto-studio-market">
        {visible.map(item => {
          const example = item.id === 'blank' ? undefined : templateCode[item.id];
          return <Panel title={item.name} subtitle={`${studioCategories[item.category]} · ${item.family}`} key={item.id}>
            <p>{item.description}</p>
            {example ? <details><summary>Preview adapter.py</summary>
              {example.dependencies.length > 0 && <p>Dependencies: {example.dependencies.map(dependency => `${dependency.name} ${dependency.version}`).join(', ')}.</p>}
              <p><a href={example.sourceReference} target="_blank" rel="noreferrer">Source or specification</a></p>
              <pre className="crypto-studio-template-preview"><code>{example.code}</code></pre>
            </details> : <p className="crypto-muted">Includes placeholder methods and no declared dependencies.</p>}
            {example && <p>Editable source: {example.sourceFiles.map(file => file.path).join(', ')}.</p>}
            <button className="crypto-button" disabled={busy} onClick={() => void create(() => starter(item))}>Use template</button>
          </Panel>;
        })}
        {showExample && <Panel title="Ed25519 SDK example" subtitle="Digital signature · Elliptic curves">
          <p>Reviewed example of a standardized algorithm</p><p>PyCA adapter with published public test-vector evidence.</p>
          <p>keygen · sign · verify</p><details><summary>Files and dependencies</summary><p>Worker-provided adapter and manifest with an exact PyCA cryptography version.</p></details>
          <button className="crypto-button" disabled={busy} onClick={() => void create(async () => {
            const sdk = await studioApi.sdk(); return { manifestText: manifestJson(sdk.manifest), files: sdk.artifact.files };
          })}>Open reviewed example</button>
          <button className="crypto-button" disabled={busy} onClick={() => void create(() => starter(ed25519Template))}>Open editable Ed25519 reference</button>
        </Panel>}
      </div>
      <Link to="/cryptography/sdk"><BookOpen size={14} aria-hidden="true"/> Researcher SDK documentation</Link>
    </>}
    {['revise', 'duplicate', 'fork'].includes(mode ?? '') && <Panel title="Source project">
      <p>{version ? 'Use the saved version as the starting point for an editable project.' : 'Copy the current saved project files and manifest.'}</p>
      <button className="crypto-button crypto-primary" disabled={busy || !(version || project)} onClick={() => void copy()}>{title}</button>
    </Panel>}
    {!mode && <StudioActions/>}
    {busy && <p role="status">Preparing your workspace…</p>}
  </div>;
}
