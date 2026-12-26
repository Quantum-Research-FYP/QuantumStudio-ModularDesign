import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, BookOpen, Braces, Check, ChevronDown, ChevronRight, CircleAlert, ClipboardCheck, Code2, Download, FilePlus, Files, FileText, LockKeyhole, PanelBottom, PanelRight, Pencil, Save, Trash2, X } from 'lucide-react';
import { Notice, ResourceState } from './components';
import { useResource } from './hooks';
import { StudioEditor } from './StudioEditor';
import { manifestJson, projectPage, readManifest, studioApi, versionPage, type Diagnostic, type Draft, type Project } from './studio-api';
import { studioCategories, studioOperations, type StudioCategory } from './studio-templates';
import { downloadText, errorMessage } from './utils';

const manifestPath = 'manifest.json';
const sdkPath = 'interfaces.py · SDK';
const registry = '/cryptography/registry?view=mine';
const projectDraft = ({ manifestText, files }: Project): Draft => ({ manifestText, files });
const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]*\.(py|c|cpp|h|hpp|md|txt|json)$/;

function FileIcon({ path }: { path: string }) {
  const Icon = path === sdkPath ? BookOpen : path.endsWith('.json') ? Braces : /\.(md|txt)$/.test(path) ? FileText : Code2;
  return <Icon size={14} className={path.endsWith('.json') ? 'crypto-studio-json' : undefined} aria-hidden="true"/>;
}

export function StudioWorkspace() {
  const { projectId = '' } = useParams();
  const resource = useResource(`studio-project-${projectId}`, signal => studioApi.project(projectId, signal));
  return resource.data ? <Workbench key={projectId} initial={resource.data}/>
    : <div className="crypto-stack"><Link to={registry}>Back to My Research</Link><ResourceState {...resource}/></div>;
}

function Workbench({ initial }: { initial: Project }) {
  const navigate = useNavigate();
  const [draft, setDraft] = useState(() => projectDraft(initial));
  const [savedDraft, setSavedDraft] = useState(draft);
  const [saved, setSaved] = useState(initial);
  const latest = useRef(draft), lastSaved = useRef(savedDraft), remote = useRef(initial);
  const pending = useRef<Promise<Project | undefined>>();
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [tabs, setTabs] = useState(() => [initial.files.find(file => file.path === 'adapter.py')?.path ?? initial.files[0]?.path ?? manifestPath]);
  const [active, setActive] = useState(tabs[0]);
  const [jump, setJump] = useState<{ path: string; line: number }>();
  const [fileName, setFileName] = useState('');
  const [fileAction, setFileAction] = useState<'add' | 'rename' | 'delete'>();
  const [explorer, setExplorer] = useState(true), [inspector, setInspector] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(true);
  const [left, setLeft] = useState(210), [right, setRight] = useState(280), [bottom, setBottom] = useState(156);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [panelView, setPanelView] = useState<'problems' | 'checks'>('problems');
  const [plain, setPlain] = useState(false);
  const [compare, setCompare] = useState('');
  const [sdkOpen, setSdkOpen] = useState(false);
  const manifest = useMemo(() => readManifest(draft.manifestText), [draft.manifestText]);
  const versions = useResource(`studio-versions-${initial.id}`, studioApi.versions);
  const related = (versions.data?.items ?? []).filter(version => initial.origin?.type === 'version' && version.id === initial.origin.id
    || version.manifest.implementationId === manifest?.implementationId);
  const matchingVersion = related.find(version => version.manifest.implementationId === manifest?.implementationId && version.manifest.version === manifest?.version);
  const versionStatus = useResource(`studio-eligibility-${matchingVersion?.id ?? ''}`, signal => matchingVersion ? studioApi.version(matchingVersion.id, signal) : Promise.resolve(undefined));
  const sdk = useResource(`studio-sdk-${sdkOpen}`, signal => sdkOpen ? studioApi.sdk(signal) : Promise.resolve(undefined));
  const diffVersion = useResource(`studio-diff-${compare}`, async signal => {
    if (!compare) return undefined;
    const [version, artifact] = await Promise.all([studioApi.version(compare, signal), studioApi.artifact(compare, signal)]);
    return { ...artifact, manifestText: manifestJson(version.version.manifest) };
  });
  const dirty = draft !== savedDraft;
  const projectName = String(manifest?.name || 'Untitled research project');
  const validation = saved.validation;
  const readOnly = active === sdkPath || Boolean(compare) || submitting;
  const paths = [...new Set([...draft.files, ...(compare ? diffVersion.data?.files ?? [] : [])].map(file => file.path))];
  const code = active === sdkPath ? sdk.data?.interfaces ?? '' : active === manifestPath ? draft.manifestText : draft.files.find(file => file.path === active)?.content ?? '';
  const original = !compare || active === sdkPath ? undefined
    : active === manifestPath ? diffVersion.data?.manifestText : diffVersion.data?.files.find(file => file.path === active)?.content ?? (diffVersion.data ? '' : undefined);

  const update = useCallback((value: Draft) => { latest.current = value; setDraft(value); setError(''); }, []);
  const save = useCallback(async (): Promise<Project | undefined> => {
    if (pending.current) return pending.current;
    if (latest.current === lastSaved.current) return remote.current;
    const snapshot = latest.current;
    setBusy(true); setError('');
    const work = studioApi.save(initial.id, remote.current.revision, snapshot).then(project => {
      remote.current = project; lastSaved.current = snapshot;
      setSaved(project); setSavedDraft(snapshot);
      return project;
    }).catch(failure => { setError(errorMessage(failure)); return undefined; })
      .finally(() => { pending.current = undefined; setBusy(false); });
    pending.current = work;
    return work;
  }, [initial.id]);

  useEffect(() => {
    if (!dirty || busy || error || submitting) return;
    const timer = setTimeout(() => void save(), 2600);
    return () => clearTimeout(timer);
  }, [draft, dirty, busy, error, save, submitting]);

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); }
    }
    function unload(event: BeforeUnloadEvent) {
      if (latest.current !== lastSaved.current) { event.preventDefault(); event.returnValue = ''; }
    }
    window.addEventListener('keydown', keyboard, true); window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('keydown', keyboard, true); window.removeEventListener('beforeunload', unload); };
  }, [save]);

  async function flush() {
    let project = await save();
    while (project && latest.current !== lastSaved.current) project = await save();
    return project;
  }
  async function validate() {
    setPanelView('problems');
    setDiagnosticsOpen(true);
    if (latest.current !== lastSaved.current) { await flush(); return; }
    setBusy(true); setError('');
    try {
      const checked = await studioApi.project(initial.id);
      if (checked.revision !== remote.current.revision) throw new Error('This draft changed in another session. Reopen it before saving again.');
      setSaved(checked);
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }
  async function submit() {
    setSubmitting(true); setError('');
    try {
      const project = await flush();
      if (!project?.validation.valid) return;
      const version = await studioApi.submit(project.id, project.revision);
      navigate(versionPage(version.id));
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setSubmitting(false); }
  }
  function openFile(path: string) {
    setTabs(previous => previous.includes(path) ? previous : [...previous, path]);
    setActive(path); setJump(undefined);
  }
  function closeTab(path: string) {
    const next = tabs.filter(tab => tab !== path);
    setTabs(next.length ? next : [manifestPath]);
    if (active === path) setActive(next.at(-1) ?? manifestPath);
  }
  function locate(item: Pick<Diagnostic, 'path' | 'line'>) {
    setCompare(''); openFile(item.path); setJump({ path: item.path, line: item.line ?? 1 });
  }
  function changeComparison(id: string) {
    const current = latest.current;
    const exists = (path: string) => path === manifestPath || path === sdkPath || current.files.some(file => file.path === path);
    setTabs(previous => previous.filter(exists).length ? previous.filter(exists) : [manifestPath]);
    if (!exists(active)) setActive(manifestPath);
    setCompare(id);
  }
  const change = useCallback((text: string) => {
    const current = latest.current;
    update(active === manifestPath ? { ...current, manifestText: text }
      : { ...current, files: current.files.map(file => file.path === active ? { ...file, content: text } : file) });
  }, [active, update]);

  function metadata(key: string, value: string) {
    if (submitting) return;
    const current = readManifest(latest.current.manifestText);
    if (!current) return;
    update({ ...latest.current, manifestText: manifestJson({ ...current, [key]: value,
      ...(key === 'category' ? { operations: studioOperations[value as StudioCategory] } : {}) }) });
  }
  function modifyFiles() {
    if (submitting || compare) return;
    const path = fileName.trim();
    if (fileAction === 'delete') {
      update({ ...draft, files: draft.files.filter(file => file.path !== active) });
      closeTab(active); setFileAction(undefined); return;
    }
    if (!namePattern.test(path) || path.length > 80 || path.toLowerCase() === manifestPath || draft.files.some(file => file.path.toLowerCase() === path.toLowerCase() && (fileAction !== 'rename' || file.path !== active))) {
      setError('Use a unique, flat filename with a supported source or documentation extension.'); return;
    }
    if (fileAction === 'add' && draft.files.length >= 8) { setError('A source package can contain up to eight files.'); return; }
    const files = fileAction === 'rename' ? draft.files.map(file => file.path === active ? { ...file, path } : file)
      : [...draft.files, { path, content: '' }];
    update({ ...draft, files });
    if (fileAction === 'rename') closeTab(active);
    openFile(path); setFileAction(undefined);
  }

  return <div className="crypto-studio-workbench" style={{ '--studio-left': explorer ? `${left}px` : '0px', '--studio-right': inspector ? `${right}px` : '0px',
    '--studio-bottom': `${bottom}px` } as CSSProperties}>
    <header className="crypto-studio-toolbar">
      <button className="crypto-button" onClick={() => void flush().then(project => { if (project) navigate(registry); })}><ArrowLeft size={15}/>My Research</button>
      <h1 title={projectName}>{projectName}</h1>
      <div className="crypto-actions">
        <button className="crypto-button" title="Ctrl or Command + S" disabled={busy || submitting} onClick={() => void save()}><Save size={14}/>Save Draft</button>
        <button className="crypto-button" disabled={busy || submitting} onClick={() => void validate()}><ClipboardCheck size={14}/>Validate</button>
        <button className="crypto-button crypto-primary" disabled={busy || submitting || dirty || !validation.valid} onClick={() => void submit()}>Submit for Review</button>
        {versionStatus.data?.executionAvailable && matchingVersion && <button className="crypto-button" onClick={() => void flush().then(project => {
          if (project) navigate(`/cryptography/benchmark?implementation=${encodeURIComponent(matchingVersion.key)}`);
        })}>Benchmark approved version</button>}
      </div>
    </header>
    {error && <Notice error>{error}</Notice>}
    <div className="crypto-studio-panes">
      <div className="crypto-studio-activity" role="group" aria-label="Workspace panels">
        <button className="crypto-studio-icon" title="Explorer" aria-label="Toggle file explorer" aria-pressed={explorer} onClick={() => setExplorer(!explorer)}><Files size={20}/></button>
        <button className="crypto-studio-icon" title="Algorithm inspector" aria-label="Toggle inspector" aria-pressed={inspector} onClick={() => setInspector(!inspector)}><PanelRight size={20}/></button>
        <button className="crypto-studio-icon" title="Problems and package checks" aria-label="Toggle diagnostics panel" aria-pressed={diagnosticsOpen} onClick={() => setDiagnosticsOpen(!diagnosticsOpen)}><PanelBottom size={20}/></button>
      </div>
      {explorer && <aside className="crypto-studio-explorer" aria-label="File explorer">
        <header><h2>Explorer</h2><div className="crypto-studio-file-actions">
          <button className="crypto-studio-icon" aria-label="New file" title="New file" disabled={!!compare || submitting} onClick={() => { setSourcesOpen(true); setFileName(''); setFileAction('add'); }}><FilePlus size={15}/></button>
          {!compare && !submitting && draft.files.some(file => file.path === active) && <>
            <button className="crypto-studio-icon" title="Rename selected file" aria-label="Rename selected file" onClick={() => { setFileName(active); setFileAction('rename'); }}><Pencil size={14}/></button>
            <button className="crypto-studio-icon" title="Delete selected file" aria-label="Delete selected file" onClick={() => setFileAction('delete')}><Trash2 size={14}/></button>
          </>}
        </div></header>
        <button className="crypto-studio-file crypto-studio-source-group" aria-expanded={sourcesOpen} onClick={() => setSourcesOpen(!sourcesOpen)}>{sourcesOpen ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}Project files</button>
        {sourcesOpen && [manifestPath, ...paths].map(path => <button className="crypto-studio-file crypto-studio-source" aria-current={active === path ? 'true' : undefined} key={path} onClick={() => openFile(path)}><FileIcon path={path}/><span>{path}</span></button>)}
        <button className="crypto-studio-file crypto-studio-sdk" aria-current={active === sdkPath ? 'true' : undefined} onClick={() => { setSdkOpen(true); openFile(sdkPath); }}><BookOpen size={14}/>SDK interfaces</button>
        {fileAction && <form className="crypto-studio-file-form" onSubmit={event => { event.preventDefault(); modifyFiles(); }}>
          {fileAction === 'delete' ? <p>Remove {active} from this draft?</p> : <label className="crypto-field">Filename<input value={fileName} onChange={event => setFileName(event.target.value)}/></label>}
          <div className="crypto-actions"><button className="crypto-button" type="submit">{fileAction === 'delete' ? 'Remove file' : 'Apply'}</button>
            <button className="crypto-button" type="button" onClick={() => setFileAction(undefined)}>Cancel</button></div>
        </form>}
        <Resize label="File explorer width" value={left} min={150} max={350} set={setLeft}/>
      </aside>}
      <section className="crypto-studio-editor" aria-label="Code editor">
        <div className="crypto-studio-tabs" aria-label="Open files">{tabs.map(path => <div key={path} className={path === active ? 'is-selected' : ''}>
          <button aria-current={path === active ? 'true' : undefined} onClick={() => openFile(path)}><FileIcon path={path}/>{path}</button>
          <button className="crypto-studio-icon" title={`Close ${path}`} aria-label={`Close ${path}`} onClick={() => closeTab(path)}><X size={13}/></button>
        </div>)}</div>
        <div className="crypto-studio-breadcrumb">
          <span>{active === sdkPath ? 'SDK' : 'Project files'}</span><ChevronRight size={13} aria-hidden="true"/><FileIcon path={active}/><strong>{active.split(' · ')[0]}</strong>
          <button className="crypto-studio-text-button" aria-pressed={plain} onClick={() => setPlain(!plain)}>Plain text</button>
          <button className="crypto-studio-icon" title="Download current file" aria-label="Download current file"
            disabled={Boolean(compare) || (active === sdkPath && !sdk.data)}
            onClick={() => downloadText(active.split(' · ')[0], code)}><Download size={14}/></button>
        </div>
        {compare && <p className="crypto-studio-diff-label" role="status">Saved version → working draft <button className="crypto-button" onClick={() => changeComparison('')}>Close diff</button></p>}
        {active === sdkPath && <ResourceState {...sdk} hasData={!!sdk.data}/>}
        {compare && <ResourceState {...diffVersion} hasData={!!diffVersion.data}/>}
        <div className="crypto-studio-editor-body">
          <StudioEditor id={initial.id} path={active} value={code} change={readOnly ? undefined : change} original={original} plain={plain}
            location={jump} diagnostics={dirty ? [] : validation.diagnostics} methods={validation.methods}/>
        </div>
        {diagnosticsOpen && <section className="crypto-studio-diagnostics" aria-label="Diagnostics">
          <Resize label="Diagnostics height" value={bottom} min={115} max={360} set={setBottom} vertical reverse/>
          <header className="crypto-studio-panel-header">
            <button className="crypto-studio-text-button" aria-pressed={panelView === 'problems'} onClick={() => setPanelView('problems')}>Problems <span>{dirty ? 'Pending' : validation.diagnostics.length}</span></button>
            <button className="crypto-studio-text-button" aria-pressed={panelView === 'checks'} onClick={() => setPanelView('checks')}>Package checks</button>
            <button className="crypto-studio-icon" aria-label="Close diagnostics panel" title="Close diagnostics panel" onClick={() => setDiagnosticsOpen(false)}><X size={15}/></button>
          </header>
          <div className="crypto-studio-diagnostic-list">
            {dirty ? <p>Diagnostics refresh on autosave.</p> : panelView === 'problems' ? <>
              {validation.valid && <p>Static checks passed. Review and worker installation are required for execution.</p>}
              <ul>{validation.diagnostics.map((item, index) => <li key={`${item.path}-${item.line}-${index}`}>
                <button className="crypto-studio-file" onClick={() => locate(item)}><CircleAlert size={14} aria-hidden="true"/><span><code>{item.path}{item.line ? `:${item.line}` : ''}</code> {item.message}</span></button>
              </li>)}</ul>
            </> : <>
              <p className="crypto-mono">SHA-256 {validation.digest}</p>
              <ul>{validation.checks.map(check => <li key={check.name}>{check.passed ? 'Pass' : 'Issue'} · {check.name} · {check.detail}</li>)}</ul>
            </>}
          </div>
        </section>}
      </section>
      {inspector && <aside className="crypto-studio-inspector" aria-label="Algorithm inspector">
        <Resize label="Inspector width" value={right} min={200} max={430} set={setRight} reverse/>
        <h2>Algorithm Inspector</h2>
        {!manifest ? <p>Fix manifest JSON to edit fields here.</p> : <>
          {([['name', 'Implementation name'], ['algorithmName', 'Algorithm name'], ['algorithmId', 'Algorithm ID'], ['implementationId', 'Implementation ID'],
            ['family', 'Mathematical family'], ['parameterSet', 'Parameter set'], ['version', 'Version'], ['author', 'Author'], ['license', 'License'],
            ['sourceReference', 'Source reference'], ['sourceRevision', 'Source revision']] as const).map(([key, label]) =>
            <label className="crypto-field" key={key}>{label}<input value={String(manifest[key] ?? '')} onChange={event => metadata(key, event.target.value)}/></label>)}
          <label className="crypto-field">Category<select value={String(manifest.category ?? '')} onChange={event => metadata('category', event.target.value)}>
            {!Object.hasOwn(studioCategories, String(manifest.category)) && <option value={String(manifest.category ?? '')}>Choose a supported primitive</option>}
            {Object.entries(studioCategories).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
          <label className="crypto-field">Classification<select value={String(manifest.classification ?? '')} onChange={event => metadata('classification', event.target.value)}>
            <option value="">Select classification</option><option value="experimental">Experimental</option><option value="standardized">Standardized</option></select></label>
        </>}
        <h2>Interface Inspector</h2><p className="crypto-muted">{dirty ? 'Waiting to validate changes…' : 'SDK v1 · static source analysis'}</p>
        <ul className="crypto-studio-methods">{validation.methods.map(method => <li key={method.name}>
          <button className="crypto-studio-file" disabled={!method.path || dirty} onClick={() => method.path && locate({ path: method.path, line: method.line })}><code>{method.signature}</code></button>
          <span>{method.status}</span>
        </li>)}</ul>
        <h2>Version history</h2>
        {initial.origin?.type === 'project' && <p><Link to={projectPage(initial.origin.id)}>Source project</Link></p>}
        {versions.error && <p role="alert">{versions.error}</p>}
        <label className="crypto-field">Compare source<select value={compare} onChange={event => changeComparison(event.target.value)}><option value="">Working draft</option>
          {related.map(version => <option value={version.id} key={version.id}>{version.key} · {version.state}</option>)}</select></label>
        {related.map(version => <p key={version.id}><Link to={versionPage(version.id)}>{version.key}</Link> · {version.state}</p>)}
      </aside>}
    </div>
    <footer className="crypto-studio-status">
      <button className="crypto-studio-text-button" aria-expanded={diagnosticsOpen} onClick={() => {
        setDiagnosticsOpen(!diagnosticsOpen || panelView !== 'problems'); setPanelView('problems');
      }}><CircleAlert size={13} aria-hidden="true"/>Problems {dirty ? '· Pending' : validation.diagnostics.length}</button>
      <span role="status">{!busy && !submitting && !dirty && <Check size={13} aria-hidden="true"/>}{submitting ? 'Submitting…' : busy ? 'Saving and validating…' : dirty ? 'Unsaved changes' : `Saved · revision ${saved.revision}`}</span>
      <span className="crypto-studio-mode">{readOnly && <LockKeyhole size={12} aria-hidden="true"/>}{readOnly ? 'Read only' : plain ? 'Plain text' : 'UTF-8'}</span>
    </footer>
  </div>;
}

function Resize({ label, value, min, max, set, vertical = false, reverse = false }: {
  label: string; value: number; min: number; max: number; set: (value: number) => void; vertical?: boolean; reverse?: boolean;
}) {
  const start = useRef<{ point: number; size: number }>();
  const direction = reverse ? -1 : 1;
  const clamp = (size: number) => set(Math.max(min, Math.min(max, size)));
  return <div className={`crypto-studio-resize${vertical ? ' is-vertical' : reverse ? ' is-reverse' : ''}`} role="separator"
    aria-label={label} aria-orientation={vertical ? 'horizontal' : 'vertical'} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} tabIndex={0}
    onPointerDown={event => { event.preventDefault(); start.current = { point: vertical ? event.clientY : event.clientX, size: value }; event.currentTarget.setPointerCapture(event.pointerId); }}
    onPointerMove={event => { if (start.current) clamp(start.current.size + direction * ((vertical ? event.clientY : event.clientX) - start.current.point)); }}
    onLostPointerCapture={() => { start.current = undefined; }}
    onKeyDown={event => {
      const delta = event.key === (vertical ? 'ArrowDown' : 'ArrowRight') ? 10 : event.key === (vertical ? 'ArrowUp' : 'ArrowLeft') ? -10 : 0;
      if (delta) { event.preventDefault(); clamp(value + direction * delta); }
    }}/>;
}
