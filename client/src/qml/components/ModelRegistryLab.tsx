import React, { useState, useEffect, useRef } from 'react';
import { api } from '../services/api';
import {
  DatasetResponse,
  ExecutionJobRecord,
  ExperimentEntity,
  InferenceLogRecord,
  QuantumBackendInfo,
  RegisteredModelVersion,
  TabType,
} from '../types';
import {
  Package, Play, Download, RefreshCw, ArrowUpCircle, Cpu, Clock, HelpCircle, Info, AlertTriangle,
  CheckCircle, Lightbulb, X as CloseIcon, ArrowRight, Copy,
} from 'lucide-react';
import { useToast } from '../context/ToastContext';

interface ModelRegistryLabProps {
  /** Optional: lets the page offer sample rows from the current dataset for inference. */
  dataset?: DatasetResponse | null;
  onNavigateTab?: (tab: TabType) => void;
  /** Optional: called with a run id before navigating to Runs & Compare. */
  onOpenRun?: (runId: string) => void;
  advanced?: boolean;
}

/* ───────────────────────────── Content ───────────────────────────── */

const PRIMARY = 'var(--primary, var(--color-primary))';
const MUTED = 'var(--text-muted, var(--color-text-muted))';
const GREEN = 'var(--emerald, var(--color-green-text))';
const RED = 'var(--coral, var(--color-red-text))';
const MAX_ROWS = 500;

type Stage = 'staging' | 'production' | 'archived';

const STAGE_INFO: Record<Stage, { label: string; help: string }> = {
  staging: { label: 'Staging', help: 'Being tested. Not yet the version you rely on.' },
  production: { label: 'Production', help: 'Marked as the production version. Prediction requests still select a specific version.' },
  archived: { label: 'Archived', help: 'Retired. Kept for the record but not for use.' },
};

const DEFAULT_INPUT = '[[0.52, 1.45], [2.41, 0.35], [1.10, 0.90]]';

const FALLBACK_BACKENDS = [
  { provider: 'local_simulator', backend_name: 'aer_simulator', label: 'Local Aer Simulator' },
  { provider: 'ibm_quantum', backend_name: 'ibm_brisbane', label: 'IBM Brisbane (real hardware)' },
  { provider: 'ibm_quantum', backend_name: 'ibm_fez', label: 'IBM Fez (real hardware)' },
];

const TIPS: Record<string, string> = {
  mode: 'Beginner shows the essentials and keeps predictions on your server. Advanced adds stage choices, an option to queue a separate circuit alongside server-side predictions, and the technical endpoint.',
  registry: 'The registry is a list of saved models. Each time you register a run you get a new numbered version you can look up, promote or export later.',
  sourceRun: 'A finished run to turn into a registered model. Only completed runs are listed.',
  modelName: 'The name the model is saved under. Registering again with the same name creates the next numbered version.',
  stage: 'Where a model version is in its life: Staging (testing), Production (in use) or Archived (retired).',
  promote: 'Marks this version as the one in use. Older versions stay available.',
  bundle: 'A JSON file with the model, its settings and its lineage, so it can be moved or backed up.',
  inputs: 'The samples to predict, one per line. Each line holds the feature values separated by commas. A JSON list of lists also works.',
  scaling: 'Use values scaled the same way as the training data. A model trained on values in [0, π] will give poor answers for unscaled numbers.',
  execMode: 'Both modes calculate predictions with the saved model on your server. Quantum queue also submits a circuit for the first sample; that job runs separately and its measurements do not change the predictions.',
  backend: 'Where the separate circuit job runs. Real hardware may wait in a queue and needs your IBM account.',
  shots: 'How many measurements to take for the separate queued circuit, not shots per model prediction.',
  latency: 'How long a prediction took from request to answer.',
  logs: 'Every prediction call is recorded here with its size, time and model prediction. Queued circuit measurements are shown separately when available.',
  status: 'Predictions are calculated on the server. Queued means the separate circuit job is still waiting or running.',
  endpoint: 'The address your own software can call to get predictions from this model.',
};

/* ───────────────────────────── Helpers ───────────────────────────── */

const num = (v: any, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? String(+v.toFixed(d)) : '—');
const shortId = (id?: string | null) => (id && id.length > 16 ? `…${id.slice(-10)}` : id || '');
const fmtTime = (v: any) => {
  if (v === null || v === undefined || v === '') return null;
  const timestamp = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : v;
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString();
};
const stageColor = (s?: string | null) => (s === 'production' ? GREEN : s === 'archived' ? MUTED : PRIMARY);

const parseInputs = (text: string): { rows: number[][] | null; error: string | null } => {
  const t = text.trim();
  if (!t) return { rows: null, error: 'Enter at least one sample.' };
  let rows: any[];
  try {
    if (t.startsWith('[')) {
      rows = JSON.parse(t);
      if (!Array.isArray(rows) || rows.length === 0 || !rows.every((r) => Array.isArray(r))) return { rows: null, error: 'Expected a list of lists, like [[0.5, 1.2], [2.1, 0.3]].' };
    } else {
      rows = t.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l.split(/[,;\s]+/).filter(Boolean).map(Number));
    }
  } catch {
    return { rows: null, error: 'Could not read this as JSON. Check brackets and commas, or put one sample per line.' };
  }
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].length === 0 || !rows[i].every((v: any) => typeof v === 'number' && Number.isFinite(v))) return { rows: null, error: `Sample ${i + 1} has a value that is not a number.` };
  }
  if (rows.some((r) => r.length !== rows[0].length)) return { rows: null, error: 'Every sample needs the same number of values.' };
  if (rows.length > MAX_ROWS) return { rows: null, error: `Please use at most ${MAX_ROWS} samples at a time.` };
  return { rows: rows as number[][], error: null };
};

/* ───────────────────────────── Small UI components ───────────────────────────── */

const InfoTip: React.FC<{ tip: string; label?: string }> = ({ tip, label }) => {
  const [open, setOpen] = useState(false);
  const text = TIPS[tip];
  if (!text) return null;
  return (
    <span style={{ position: 'relative', display: 'inline-flex', marginLeft: '0.35rem', verticalAlign: 'middle' }} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button" aria-label={`Help${label ? `: ${label}` : ''}`} aria-expanded={open}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
        style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'help', display: 'inline-flex', color: MUTED }}
      >
        <HelpCircle size={14} />
      </button>
      {open && (
        <span role="tooltip" style={{ position: 'absolute', top: '135%', left: '50%', transform: 'translateX(-50%)', zIndex: 60, width: 240, maxWidth: '70vw', padding: '0.55rem 0.75rem', borderRadius: 8, textAlign: 'left', background: 'var(--color-surface)', border: '1px solid var(--color-border-strong)', boxShadow: '0 6px 24px var(--color-shadow)', fontSize: '0.78rem', lineHeight: 1.45, color: 'var(--color-text-primary)', fontWeight: 400, textTransform: 'none' }}>
          {text}
        </span>
      )}
    </span>
  );
};

const FieldLabel: React.FC<{ tip?: string; children: React.ReactNode }> = ({ tip, children }) => (
  <div style={{ display: 'flex', alignItems: 'center', marginBottom: '0.4rem' }}>
    <label className="form-label" style={{ margin: 0 }}>{children}</label>
    {tip && <InfoTip tip={tip} label={typeof children === 'string' ? children : undefined} />}
  </div>
);

const Notice: React.FC<{ tone: 'warn' | 'ok' | 'info'; children: React.ReactNode; action?: React.ReactNode }> = ({ tone, children, action }) => {
  const color = tone === 'warn' ? 'var(--color-gold-text)' : tone === 'ok' ? 'var(--color-green-text)' : 'var(--color-primary)';
  const Icon = tone === 'warn' ? AlertTriangle : tone === 'ok' ? CheckCircle : Info;
  return (
    <div role={tone === 'warn' ? 'alert' : 'status'} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', padding: '0.55rem 0.75rem', borderRadius: 8, border: `1px solid ${color}`, background: 'var(--color-surface-soft)', fontSize: '0.8rem' }}>
      <Icon size={16} style={{ color, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 160, color: 'var(--color-text-primary)' }}>{children}</div>
      {action}
    </div>
  );
};

const StageChip: React.FC<{ stage?: string | null }> = ({ stage }) => (
  <span className="tag-chip" style={{ fontSize: '0.75rem', color: stageColor(stage), borderColor: stageColor(stage) }}>{STAGE_INFO[stage as Stage]?.label || stage || '—'}</span>
);

/* ───────────────────────────── Component ───────────────────────────── */

export const ModelRegistryLab: React.FC<ModelRegistryLabProps> = ({ dataset, onNavigateTab, onOpenRun, advanced = false }) => {
  const { showToast } = useToast();
  const [showGuide, setShowGuide] = useState<boolean>(true);
  const [models, setModels] = useState<RegisteredModelVersion[]>([]);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [runs, setRuns] = useState<ExperimentEntity[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [modelNameInput, setModelNameInput] = useState<string>('');
  const [registerStage, setRegisterStage] = useState<'staging' | 'production'>('staging');
  const [registering, setRegistering] = useState<boolean>(false);
  const [confirmRegister, setConfirmRegister] = useState<boolean>(false);
  const [pendingStage, setPendingStage] = useState<{ id: string; stage: Stage } | null>(null);
  const [stageFilter, setStageFilter] = useState<'all' | Stage>('all');

  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Inference console
  const [batchInputText, setBatchInputText] = useState<string>(DEFAULT_INPUT);
  const [execMode, setExecMode] = useState<'sync_local' | 'async_quantum'>('sync_local');
  const [provider, setProvider] = useState<string>('local_simulator');
  const [backendName, setBackendName] = useState<string>('aer_simulator');
  const [shots, setShots] = useState<number>(512);
  const [backends, setBackends] = useState<QuantumBackendInfo[]>([]);
  const [ibmConfigured, setIbmConfigured] = useState<boolean>(false);
  const [inferLogs, setInferLogs] = useState<InferenceLogRecord[]>([]);
  const [quantumJobs, setQuantumJobs] = useState<Record<string, ExecutionJobRecord>>({});
  const [inferring, setInferring] = useState<boolean>(false);
  const [confirmQpu, setConfirmQpu] = useState<boolean>(false);
  const [lastInference, setLastInference] = useState<{ res: any; rows: number[][]; model: string; mode: string } | null>(null);
  const [logScope, setLogScope] = useState<'model' | 'all'>('model');

  const inferLogsRef = useRef<InferenceLogRecord[]>([]);
  inferLogsRef.current = inferLogs;
  const runIdRef = useRef<string>('');
  runIdRef.current = selectedRunId;

  /* ── Loading ── */
  const loadData = async (keepModelId?: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [mList, rList, logs] = await Promise.all([api.listRegisteredModels(), api.listExperiments(), api.listInferenceLogs()]);
      setModels(mList);
      const completed = rList.filter((r) => r.status === 'COMPLETED');
      setRuns(completed);
      setInferLogs(logs);
      setSelectedModelId((prev) => keepModelId || (prev && mList.some((m) => m.model_version_id === prev) ? prev : mList[0]?.model_version_id || null));
      const prevRun = runIdRef.current;
      if (!(prevRun && completed.some((r) => r.id === prevRun))) {
        const first = completed[0];
        setSelectedRunId(first?.id || '');
        if (first) setModelNameInput((n) => n || first.model_name || first.model_type || 'QML Classifier');
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load the registry. Check that the backend is running.');
    } finally {
      setLoading(false);
    }
  };

  const loadBackends = async () => {
    try {
      const [bRes, cRes] = await Promise.all([api.listExecutionBackends(), api.getCredentialsStatus('ibm_quantum')]);
      setBackends(bRes.backends || []);
      setIbmConfigured(!!cRes.configured);
    } catch {
      // fall back to the default list
    }
  };

  useEffect(() => { loadData(); loadBackends(); }, []);

  // Refresh queued quantum predictions
  const hasPending = inferLogs.some((l) => l.status === 'QUEUED_QUANTUM');
  useEffect(() => {
    if (!hasPending) return;
    const t = setInterval(async () => {
      const pending = inferLogsRef.current.filter((l) => l.status === 'QUEUED_QUANTUM');
      const refreshed = await Promise.all(pending.map((p) => api.refreshAsyncInference(p.inference_id).catch(() => null)));
      setQuantumJobs((previous) => {
        const next = { ...previous };
        for (const log of refreshed) {
          if (log?.quantum_job) next[log.inference_id] = log.quantum_job;
        }
        return next;
      });
      try { setInferLogs(await api.listInferenceLogs()); } catch { /* retry on next tick */ }
    }, 1500);
    return () => clearInterval(t);
  }, [hasPending]);

  /* ── Derived ── */
  const selectedModel = models.find((m) => m.model_version_id === selectedModelId) || null;
  const sourceRun = selectedModel ? runs.find((r) => r.id === selectedModel.run_id) : null;
  const runConfig = sourceRun?.config || {};
  const featureCountCandidates = [
    selectedModel?.input_schema?.n_features,
    runConfig.n_features,
    runConfig.n_qubits,
    sourceRun?.n_qubits,
  ];
  const expectedFeatures = featureCountCandidates.find(
    (count): count is number => Number.isInteger(count) && Number(count) > 0,
  ) || 2;
  const availableSampleRows = dataset?.test_X?.length ? dataset.test_X : dataset?.X || [];
  const compatibleSampleRows = availableSampleRows.filter((row) => row.length === expectedFeatures);
  const registeredRunIds = new Set(models.map((m) => m.run_id));
  const selectedRun = runs.find((r) => r.id === selectedRunId) || null;
  const existingVersions = models.filter((m) => m.run_id === selectedRunId);
  const effMode = advanced ? execMode : 'sync_local';
  const parsed = parseInputs(batchInputText);
  const featureMismatch = !!parsed.rows && parsed.rows.some((r) => r.length !== expectedFeatures);
  const needsIbm = effMode === 'async_quantum' && provider === 'ibm_quantum';
  const canInfer = !!selectedModel && !!parsed.rows && !featureMismatch && !inferring && !(needsIbm && !ibmConfigured);

  const counts = {
    production: models.filter((m) => m.stage === 'production').length,
    staging: models.filter((m) => m.stage === 'staging').length,
    archived: models.filter((m) => m.stage === 'archived').length,
  };
  const visibleModels = models.filter((m) => stageFilter === 'all' || m.stage === stageFilter);
  const latencies = inferLogs.map((l) => Number(l.latency_ms)).filter((v) => Number.isFinite(v) && v > 0);
  const avgLatency = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : null;
  const pendingCount = inferLogs.filter((l) => l.status === 'QUEUED_QUANTUM').length;
  const visibleLogs = logScope === 'all' || !selectedModel ? inferLogs : inferLogs.filter((l) => l.model_name === selectedModel.model_name && l.version === selectedModel.version);
  const latestQuantumJob = lastInference
    ? quantumJobs[lastInference.res.inference_id] || lastInference.res.quantum_job || null
    : null;

  const backendOptions = backends.length > 0
    ? backends.map((b) => ({ provider: b.provider as string, backend_name: b.backend_name, label: `${b.display_name}${b.provider === 'ibm_quantum' ? ' (real hardware)' : ''}` }))
    : FALLBACK_BACKENDS;

  const mutedSm: React.CSSProperties = { fontSize: '0.78rem', color: MUTED };

  /* ── Actions ── */
  const doRegister = async () => {
    if (!selectedRunId) return;
    setConfirmRegister(false);
    setRegistering(true);
    try {
      const mv = await api.registerModelFromRun({ run_id: selectedRunId, model_name: modelNameInput.trim() || undefined, stage: registerStage });
      await loadData(mv.model_version_id);
      showToast(`Registered ${mv.model_name} v${mv.version} (${registerStage}).`, 'success', 'Model version created');
    } catch (err: any) {
      showToast(err.message || 'Registration failed.', 'error', 'Error');
    } finally {
      setRegistering(false);
    }
  };

  const handleRegisterClick = () => {
    if (registerStage === 'production') setConfirmRegister(true);
    else doRegister();
  };

  const doStageChange = async (mvId: string, stage: Stage) => {
    setPendingStage(null);
    try {
      const updated = await api.updateModelStage(mvId, stage);
      await loadData(updated.model_version_id);
      showToast(`${updated.model_name} v${updated.version} is now ${stage}.`, 'success', 'Stage updated');
    } catch (err: any) {
      showToast(err.message || 'The stage update failed.', 'error', 'Error');
    }
  };

  const requestStage = (mvId: string, stage: Stage) => {
    if (stage === 'staging') doStageChange(mvId, stage);
    else setPendingStage({ id: mvId, stage });
  };

  const handleExportBundle = async (mvId: string) => {
    try {
      const bundle = await api.exportModelBundle(mvId);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `model-bundle-${mvId}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 500);
      showToast('The model bundle was downloaded.', 'success', 'Exported');
    } catch (err: any) {
      showToast(err.message || 'Export failed.', 'error', 'Error');
    }
  };

  const runInference = async () => {
    if (!selectedModel || !parsed.rows) return;
    setConfirmQpu(false);
    setInferring(true);
    try {
      const res: any = await api.predictWithModel(selectedModel.model_version_id, {
        inputs: parsed.rows,
        execution_mode: effMode,
        provider: provider as any,
        backend_name: backendName,
        shots,
      });
      if (res.inference_id && res.quantum_job) {
        setQuantumJobs((previous) => ({ ...previous, [res.inference_id]: res.quantum_job }));
      }
      setLastInference({ res, rows: parsed.rows, model: `${selectedModel.model_name} v${selectedModel.version}`, mode: effMode });
      await loadData(selectedModel.model_version_id);
      showToast(
        effMode === 'async_quantum' ? `Queued as job ${res.execution_job_id}.` : `Predicted ${parsed.rows.length} sample${parsed.rows.length === 1 ? '' : 's'} in ${res.latency_ms} ms.`,
        'success',
        effMode === 'async_quantum' ? 'Queued' : 'Predictions ready',
      );
    } catch (err: any) {
      showToast(err.message || 'The prediction failed.', 'error', 'Inference error');
    } finally {
      setInferring(false);
    }
  };

  const handleRunInferenceClick = () => {
    if (needsIbm) setConfirmQpu(true);
    else runInference();
  };

  const loadSampleRows = () => {
    const pool = compatibleSampleRows;
    if (!pool.length) return;
    const indices = Array.from({ length: pool.length }, (_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    const rows = indices.slice(0, 3).map((idx) => pool[idx].slice(0, expectedFeatures).map((v) => Number(v.toFixed(4))));
    setBatchInputText(JSON.stringify(rows));
  };

  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast('Copied to the clipboard.', 'success', 'Copied'); }
    catch { showToast('Could not copy. Select the text and copy it manually.', 'info', 'Copy failed'); }
  };

  const openRun = (runId?: string | null) => { if (!runId) return; onOpenRun?.(runId); onNavigateTab?.('experiments'); };

  const renderPredictions = (p: any) => {
    if (!Array.isArray(p)) return <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>{p === undefined || p === null ? '—' : JSON.stringify(p)}</span>;
    return (
      <span style={{ display: 'inline-flex', gap: '0.25rem', flexWrap: 'wrap' }}>
        {p.slice(0, 8).map((v, i) => <span key={i} className="tag-chip" style={{ fontSize: '0.75rem' }}>{String(v)}</span>)}
        {p.length > 8 && <span style={mutedSm}>+{p.length - 8} more</span>}
      </span>
    );
  };

  /* ───────────────────────────── Render ───────────────────────────── */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Header */}
      <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ fontSize: '1.2rem', margin: 0 }}>Model Registry & Predictions</h2>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
            Save your best runs as numbered model versions, mark which one is in use, and ask a model for predictions on new data.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>

          <button className="btn btn-secondary btn-sm" onClick={() => loadData(selectedModelId || undefined)} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /><span>Refresh</span>
          </button>
        </div>
      </div>

      {showGuide && (
        <div className="glass-panel" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Lightbulb size={18} style={{ color: 'var(--color-gold-text)', flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1, fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-text-primary)' }}>How this works:</strong> (1) pick a finished run and press <strong>Register model</strong> to save it as a version. (2) Select a version in the list. (3) Paste some samples and press <strong>Get predictions</strong>. (4) Read the answers below and check the log. Hover any <HelpCircle size={12} style={{ verticalAlign: 'middle' }} /> icon for a plain-language explanation.
          </div>
          <button className="btn btn-secondary btn-sm" aria-label="Dismiss guide" style={{ padding: '0.2rem' }} onClick={() => setShowGuide(false)}><CloseIcon size={14} /></button>
        </div>
      )}

      {loadError && <Notice tone="warn" action={<button className="btn btn-secondary btn-sm" onClick={() => loadData()} disabled={loading}>Try again</button>}>{loadError}</Notice>}

      {/* Summary cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
        <div className="metric-card" style={{ borderLeft: `3px solid ${PRIMARY}` }}>
          <span className="metric-card-label">Model versions<InfoTip tip="registry" label="Registry" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.4rem' }}>{models.length}</div>
          <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginTop: '0.4rem' }}>
            <span className="tag-chip" style={{ fontSize: '0.75rem', color: GREEN }}>Production: {counts.production}</span>
            <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Staging: {counts.staging}</span>
            {counts.archived > 0 && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Archived: {counts.archived}</span>}
          </div>
        </div>
        <div className="metric-card" style={{ borderLeft: '3px solid var(--color-purple-fill)' }}>
          <span className="metric-card-label">Prediction calls<InfoTip tip="logs" label="Prediction calls" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.4rem' }}>{inferLogs.length}</div>
          <div style={{ ...mutedSm, marginTop: '0.35rem' }}>{pendingCount > 0 ? `${pendingCount} still queued on quantum` : 'None waiting'}</div>
        </div>
        <div className="metric-card" style={{ borderLeft: `3px solid ${GREEN}` }}>
          <span className="metric-card-label">Average latency<InfoTip tip="latency" label="Latency" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.4rem' }}>{avgLatency !== null ? `${num(avgLatency, 0)} ms` : '—'}</div>
          <div style={{ ...mutedSm, marginTop: '0.35rem' }}>{avgLatency !== null ? `Across ${latencies.length} finished calls.` : 'Appears after your first prediction.'}</div>
        </div>
      </div>

      {/* Register */}
      <div className="glass-panel">
        <div className="panel-header">
          <div className="panel-title"><Package size={18} style={{ color: PRIMARY }} /><span>Register a model from a finished run</span></div>
        </div>

        {runs.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '1.25rem', ...mutedSm, lineHeight: 1.5 }}>
            No finished runs yet. Train a model first, then come back to register it.
            {onNavigateTab && <div style={{ marginTop: '0.6rem' }}><button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('modellab')}><Cpu size={14} /><span>Go to Model Lab</span><ArrowRight size={14} /></button></div>}
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'flex-end' }}>
              <div style={{ flex: '1.5 1 260px', minWidth: 0 }}>
                <FieldLabel tip="sourceRun">Source run</FieldLabel>
                <select className="form-select" value={selectedRunId} onChange={(e) => { setSelectedRunId(e.target.value); const r = runs.find((x) => x.id === e.target.value); if (r) setModelNameInput(r.model_name || r.model_type || 'QML Model'); }}>
                  {Array.from(new Map(runs.map((r) => [r.id, r])).values()).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({shortId(r.id)}) · {r.dataset_name || 'default'} · {num(Number(r.metrics?.test_accuracy))}% test{registeredRunIds.has(r.id) ? ' · already registered' : ''}
                    </option>
                  ))}
                </select>
                {selectedRun && <div style={{ ...mutedSm, marginTop: '0.3rem' }}>Run created: {fmtTime(selectedRun.created_at) || '—'}</div>}
              </div>
              <div style={{ flex: '1.2 1 200px', minWidth: 0 }}>
                <FieldLabel tip="modelName">Model name</FieldLabel>
                <input className="form-control" value={modelNameInput} onChange={(e) => setModelNameInput(e.target.value)} placeholder="Moons VQC Classifier" />
              </div>
              {advanced && (
                <div style={{ flex: '0.8 1 140px', minWidth: 0 }}>
                  <FieldLabel tip="stage">Start as</FieldLabel>
                  <select className="form-select" value={registerStage} onChange={(e) => { setRegisterStage(e.target.value as any); setConfirmRegister(false); }}>
                    <option value="staging">Staging</option>
                    <option value="production">Production</option>
                  </select>
                </div>
              )}
              <button className="btn btn-primary btn-sm" onClick={handleRegisterClick} disabled={!selectedRunId || registering}>
                <ArrowUpCircle size={14} /><span>{registering ? 'Registering…' : 'Register model'}</span>
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.75rem' }}>
              {existingVersions.length > 0 && (
                <Notice tone="info">This run is already registered as {existingVersions.map((m) => `${m.model_name} v${m.version}`).join(', ')}. Registering again creates a new version.</Notice>
              )}
              {confirmRegister && (
                <Notice tone="info" action={<span style={{ display: 'inline-flex', gap: '0.4rem' }}><button className="btn btn-primary btn-sm" onClick={doRegister}>Register as production</button><button className="btn btn-secondary btn-sm" onClick={() => setConfirmRegister(false)}>Cancel</button></span>}>
                  This registers the model directly as the version in use (Production), skipping the testing stage.
                </Notice>
              )}
            </div>
          </>
        )}
      </div>

      <div className="grid-sidebar">
        {/* Left: models */}
        <div className="glass-panel" style={{ minWidth: 0 }}>
          <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
            <div className="panel-title"><Cpu size={18} style={{ color: PRIMARY }} /><span>Model versions ({visibleModels.length})</span></div>
            <select className="form-select" style={{ width: 'auto', padding: '0.25rem 0.5rem' }} aria-label="Filter by stage" value={stageFilter} onChange={(e) => setStageFilter(e.target.value as any)}>
              <option value="all">All stages</option>
              <option value="production">Production</option>
              <option value="staging">Staging</option>
              <option value="archived">Archived</option>
            </select>
          </div>

          <div role="listbox" aria-label="Model versions" style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', maxHeight: 420, overflowY: 'auto' }}>
            {visibleModels.map((m) => {
              const isSel = selectedModelId === m.model_version_id;
              return (
                <div
                  key={m.model_version_id} role="option" aria-selected={isSel} tabIndex={0}
                  onClick={() => setSelectedModelId(m.model_version_id)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedModelId(m.model_version_id); } }}
                  style={{ padding: '0.75rem', borderRadius: 8, border: `1px solid ${isSel ? PRIMARY : 'var(--color-border)'}`, background: isSel ? 'var(--color-primary-soft)' : 'var(--color-surface-soft)', cursor: 'pointer' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <strong style={{ overflowWrap: 'anywhere' }}>{m.model_name} <span className="tag-chip primary" style={{ fontSize: '0.72rem' }}>v{m.version}</span></strong>
                    <StageChip stage={m.stage} />
                  </div>
                  <div style={{ ...mutedSm, marginTop: '0.35rem' }}>
                    Test accuracy: <strong style={{ color: PRIMARY }}>{num(Number(m.metrics?.test_accuracy))}%</strong>
                    {advanced && <span style={{ fontFamily: 'var(--font-mono)' }}> · run {shortId(m.run_id)}</span>}
                  </div>
                </div>
              );
            })}
            {visibleModels.length === 0 && (
              <div style={{ textAlign: 'center', color: MUTED, padding: '1.5rem', fontSize: '0.85rem', lineHeight: 1.5 }}>
                {models.length === 0 ? <>No models yet. Pick a finished run above and press <strong>Register model</strong>.</> : 'No versions at this stage.'}
              </div>
            )}
          </div>

          {selectedModel && (
            <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid var(--color-border)' }}>
              <div style={{ fontSize: '0.88rem', fontWeight: 600, marginBottom: '0.5rem', overflowWrap: 'anywhere' }}>{selectedModel.model_name} v{selectedModel.version}</div>
              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
                <StageChip stage={selectedModel.stage} /><InfoTip tip="stage" label="Stage" />
                <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{selectedModel.framework}</span>
                {(selectedModel.metrics as any)?.train_accuracy !== undefined && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Train {num(Number((selectedModel.metrics as any).train_accuracy))}%</span>}
                {(selectedModel.metrics as any)?.f1_score !== undefined && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>F1 {num(Number((selectedModel.metrics as any).f1_score))}</span>}
              </div>
              <div style={{ ...mutedSm, lineHeight: 1.5, marginBottom: '0.5rem' }}>{STAGE_INFO[selectedModel.stage as Stage]?.help}</div>
              <div style={{ padding: '0.5rem 0.65rem', borderRadius: 8, background: 'var(--color-surface-soft)', border: '1px solid var(--color-border)', fontSize: '0.78rem', marginBottom: '0.6rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                <span><strong>Architecture:</strong> {selectedModel.framework}</span>
                <span><strong>Features:</strong> {expectedFeatures}</span>
                <span><strong>Input format:</strong> [{Array.from({ length: expectedFeatures }, (_, i) => `f${i + 1}`).join(', ')}]</span>
                <span><strong>Preprocessing:</strong> minmax</span>
              </div>
              {advanced && <div style={{ ...mutedSm, fontFamily: 'var(--font-mono)', marginBottom: '0.6rem', overflowWrap: 'anywhere' }}>run {selectedModel.run_id} → dataset {selectedModel.dataset_version_id || 'default'}</div>}

              {pendingStage && pendingStage.id === selectedModel.model_version_id ? (
                <Notice tone="info" action={<span style={{ display: 'inline-flex', gap: '0.4rem' }}><button className="btn btn-primary btn-sm" onClick={() => doStageChange(pendingStage.id, pendingStage.stage)}>Confirm</button><button className="btn btn-secondary btn-sm" onClick={() => setPendingStage(null)}>Cancel</button></span>}>
                  {pendingStage.stage === 'production' ? 'Mark this version as the one in use (Production)?' : 'Archive this version? It stays in the list but is marked as retired.'}
                </Notice>
              ) : (
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  {selectedModel.stage !== 'production' && <button className="btn btn-secondary btn-sm" onClick={() => requestStage(selectedModel.model_version_id, 'production')}><span>Promote to production</span><InfoTip tip="promote" label="Promote" /></button>}
                  {selectedModel.stage !== 'staging' && <button className="btn btn-secondary btn-sm" onClick={() => requestStage(selectedModel.model_version_id, 'staging')}>Move to staging</button>}
                  {selectedModel.stage !== 'archived' && <button className="btn btn-secondary btn-sm" onClick={() => requestStage(selectedModel.model_version_id, 'archived')}>Archive</button>}
                </div>
              )}

              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.6rem' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => handleExportBundle(selectedModel.model_version_id)}><Download size={13} /><span>Export bundle</span></button>
                  <InfoTip tip="bundle" label="Model bundle" />
                </span>
                {(onNavigateTab || onOpenRun) && <button className="btn btn-secondary btn-sm" onClick={() => openRun(selectedModel.run_id)}>Open source run</button>}
              </div>
            </div>
          )}
        </div>

        {/* Right: inference + logs */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', minWidth: 0 }}>
          <div className="glass-panel">
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <div className="panel-title" style={{ minWidth: 0 }}>
                <Play size={18} style={{ color: PRIMARY }} />
                <span style={{ overflowWrap: 'anywhere' }}>Get predictions{selectedModel ? `: ${selectedModel.model_name} v${selectedModel.version}` : ''}</span>
              </div>
            </div>

            {selectedModel ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                {selectedModel.stage === 'archived' && <Notice tone="warn">This version is archived. You can still run it, but it is marked as retired.</Notice>}

                <div>
                  <FieldLabel tip="inputs">Samples to predict (one per line)</FieldLabel>
                  <textarea rows={4} className="form-control" aria-label="Samples to predict" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }} placeholder={'0.52, 1.45\n2.41, 0.35'} value={batchInputText} onChange={(e) => setBatchInputText(e.target.value)} spellCheck={false} />
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.4rem' }}>
                    <span style={{ ...mutedSm, color: parsed.error ? 'var(--color-gold-text)' : MUTED }}>
                      {parsed.error ? parsed.error : `${parsed.rows!.length} sample${parsed.rows!.length === 1 ? '' : 's'} × ${parsed.rows![0].length} feature${parsed.rows![0].length === 1 ? '' : 's'}`}
                    </span>
                    {availableSampleRows.length > 0 && (
                      compatibleSampleRows.length > 0
                        ? <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem' }} onClick={loadSampleRows}>Use 3 samples from my data</button>
                        : <span style={mutedSm}>Current data has {availableSampleRows[0].length} features; this model expects {expectedFeatures}.</span>
                    )}
                  </div>
                  {featureMismatch && (
                    <div role="alert" style={{ ...mutedSm, color: 'var(--color-gold-text)', marginTop: '0.4rem' }}>
                      This model expects {expectedFeatures} features per sample. Update the input rows before predicting.
                    </div>
                  )}
                  <div style={{ ...mutedSm, marginTop: '0.4rem', lineHeight: 1.45, display: 'flex', alignItems: 'center' }}>Values must be scaled like the training data.<InfoTip tip="scaling" label="Scaling" /></div>
                </div>

                {advanced && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'flex-end' }}>
                    <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                      <FieldLabel tip="execMode">How to run</FieldLabel>
                      <select className="form-select" value={execMode} onChange={(e) => { setExecMode(e.target.value as any); setConfirmQpu(false); }}>
                        <option value="sync_local">Right away on my server</option>
                        <option value="async_quantum">Quantum queue (simulator or hardware)</option>
                      </select>
                      <div style={{ ...mutedSm, marginTop: '0.35rem', lineHeight: 1.4 }}>
                        {effMode === 'sync_local'
                          ? 'Runs immediately on your local server and returns predictions right away.'
                          : 'Returns predictions from your server and also queues a quantum circuit job on the selected simulator or IBM hardware.'}
                      </div>
                    </div>
                    {execMode === 'async_quantum' && (
                      <>
                        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                          <FieldLabel tip="backend">Backend</FieldLabel>
                          <select className="form-select" value={`${provider}:${backendName}`} onChange={(e) => { const [p, ...rest] = e.target.value.split(':'); setProvider(p); setBackendName(rest.join(':')); setConfirmQpu(false); }}>
                            {backendOptions.map((b) => <option key={`${b.provider}:${b.backend_name}`} value={`${b.provider}:${b.backend_name}`}>{b.label}</option>)}
                          </select>
                        </div>
                        <div style={{ width: 110 }}>
                          <FieldLabel tip="shots">Shots</FieldLabel>
                          <input type="number" min={64} max={8192} step={64} className="form-control" value={shots} onChange={(e) => setShots(Math.min(8192, Math.max(64, Number(e.target.value) || 512)))} />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {needsIbm && !ibmConfigured && <Notice tone="warn">Real IBM hardware needs your IBM account. Connect it in the Quantum Execution page, or choose the local simulator.</Notice>}
                {confirmQpu && (
                  <Notice tone="info" action={<span style={{ display: 'inline-flex', gap: '0.4rem' }}><button className="btn btn-primary btn-sm" onClick={runInference}>Send to IBM</button><button className="btn btn-secondary btn-sm" onClick={() => setConfirmQpu(false)}>Cancel</button></span>}>
                    This sends your samples to real IBM hardware under your account. It may wait in IBM's queue, and usage can count against your plan.
                  </Notice>
                )}

                <button className="btn btn-primary" onClick={handleRunInferenceClick} disabled={!canInfer}>
                  {inferring ? <RefreshCw size={15} className="animate-spin" /> : <Play size={15} />}
                  <span>{inferring ? 'Working…' : 'Get predictions'}</span>
                </button>

                {advanced && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', ...mutedSm }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center' }}>Endpoint<InfoTip tip="endpoint" label="Endpoint" />:</span>
                    <code style={{ fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>POST /api/qml/registry/models/{selectedModel.model_version_id}/predict</code>
                    <button className="btn btn-secondary btn-sm" style={{ padding: '0.15rem 0.4rem' }} aria-label="Copy endpoint" onClick={() => copyText(`/api/qml/registry/models/${selectedModel.model_version_id}/predict`)}><Copy size={12} /></button>
                  </div>
                )}

                {lastInference && (
                  <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.85rem' }}>
                    <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.5rem' }}>Latest result: {lastInference.model}</div>
                    {lastInference.mode === 'async_quantum' && (
                      <Notice tone={lastInference.res.status === 'FAILED' ? 'warn' : 'info'}>
                        {lastInference.res.status === 'FAILED'
                          ? <>Circuit job {lastInference.res.execution_job_id ? <strong>{lastInference.res.execution_job_id}</strong> : ''} failed: {lastInference.res.error_message || 'The job could not be queued.'}</>
                          : <>Circuit job <strong>{lastInference.res.execution_job_id}</strong> is separate from the model prediction. Predictions below are calculated by the saved model on the server; the circuit job's measurements do not affect them. {latestQuantumJob && `Job status: ${latestQuantumJob.status}.`}</>}
                      </Notice>
                    )}
                    {latestQuantumJob?.status === 'COMPLETED' && latestQuantumJob.result?.counts && (
                      <div style={{ ...mutedSm, marginTop: '0.5rem' }}>
                        Queued circuit measurements: {Object.entries(latestQuantumJob.result.counts).map(([outcome, count]) => `${outcome}: ${count}`).join(' · ')}
                      </div>
                    )}
                    {Array.isArray(lastInference.res.predictions) && lastInference.res.predictions.length > 0 ? (
                      <div style={{ overflowX: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
                        <table>
                          <thead><tr><th>#</th><th>Sample</th><th>Predicted class</th>{Array.isArray(lastInference.res.probabilities) && <th>Confidence</th>}</tr></thead>
                          <tbody>
                            {lastInference.res.predictions.slice(0, 20).map((p: any, i: number) => {
                              const pr = Array.isArray(lastInference.res.probabilities) ? lastInference.res.probabilities[i] : undefined;
                              const conf = Array.isArray(pr) ? Math.max(...pr.map(Number)) : typeof pr === 'number' ? pr : undefined;
                              return (
                                <tr key={i}>
                                  <td style={{ fontFamily: 'var(--font-mono)' }}>{i + 1}</td>
                                  <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>{(lastInference.rows[i] || []).map((v) => num(v, 3)).join(', ')}</td>
                                  <td><span className="tag-chip primary" style={{ fontSize: '0.78rem' }}>Class {String(p)}</span></td>
                                  {Array.isArray(lastInference.res.probabilities) && <td>{conf !== undefined && Number.isFinite(conf) ? `${num(conf <= 1 ? conf * 100 : conf, 1)}%` : '—'}</td>}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <Notice tone={lastInference.res.status === 'FAILED' ? 'warn' : 'ok'}>
                        {lastInference.res.status === 'FAILED'
                          ? lastInference.res.error_message || 'The prediction could not be completed.'
                          : `The prediction finished in ${lastInference.res.latency_ms} ms. See the log below for the answers.`}
                      </Notice>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ padding: '1.5rem', textAlign: 'center', color: MUTED, lineHeight: 1.5 }}>Register a model, or select a version on the left, to get predictions.</div>
            )}
          </div>

          {/* Logs */}
          <div className="glass-panel">
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <div className="panel-title"><Clock size={18} style={{ color: PRIMARY }} /><span>Prediction log ({visibleLogs.length})</span><InfoTip tip="logs" label="Prediction log" /></div>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                {hasPending && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Updating automatically</span>}
                <select className="form-select" style={{ width: 'auto', padding: '0.25rem 0.5rem' }} aria-label="Log scope" value={logScope} onChange={(e) => setLogScope(e.target.value as any)}>
                  <option value="model">Selected model</option>
                  <option value="all">All models</option>
                </select>
              </div>
            </div>

            <div style={{ maxHeight: 280, overflow: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
              <table>
                <thead>
                  <tr><th>Model</th><th>Mode</th><th>Samples</th><th>Latency<InfoTip tip="latency" label="Latency" /></th><th>Model predictions</th><th>Circuit job</th><th>Status<InfoTip tip="status" label="Status" /></th></tr>
                </thead>
                <tbody>
                  {visibleLogs.map((lg) => {
                    const when = fmtTime((lg as any).created_at || (lg as any).timestamp);
                    const quantumJob = quantumJobs[lg.inference_id] || lg.quantum_job;
                    return (
                      <tr key={lg.inference_id}>
                        <td>
                          <div style={{ fontWeight: 600 }}>{lg.model_name} v{lg.version}</div>
                          <div style={{ fontSize: '0.75rem', fontFamily: 'var(--font-mono)', color: MUTED }} title={lg.inference_id}>{when || shortId(lg.inference_id)}</div>
                        </td>
                        <td><span className="tag-chip" style={{ fontSize: '0.75rem' }}>{lg.execution_mode === 'async_quantum' ? 'Quantum queue' : 'On server'}</span></td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{lg.batch_size}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{lg.latency_ms ? `${lg.latency_ms} ms` : '—'}</td>
                        <td>{renderPredictions(lg.predictions)}</td>
                        <td style={{ fontSize: '0.78rem' }}>
                          {quantumJob ? (
                            <>
                              <div>{quantumJob.status}</div>
                              {quantumJob.status === 'COMPLETED' && quantumJob.result?.counts && (
                                <div style={{ ...mutedSm, marginTop: '0.2rem' }}>
                                  {Object.entries(quantumJob.result.counts).map(([outcome, count]) => `${outcome}: ${count}`).join(' · ')}
                                </div>
                              )}
                              {quantumJob.status === 'FAILED' && quantumJob.error_message && (
                                <div style={{ color: RED, marginTop: '0.2rem' }}>{quantumJob.error_message}</div>
                              )}
                            </>
                          ) : '—'}
                        </td>
                        <td><span className="tag-chip" style={{ fontSize: '0.75rem', color: lg.status === 'COMPLETED' ? GREEN : lg.status === 'FAILED' ? RED : PRIMARY, borderColor: lg.status === 'COMPLETED' ? GREEN : lg.status === 'FAILED' ? RED : PRIMARY }}>{lg.status === 'QUEUED_QUANTUM' ? 'Queued' : lg.status === 'COMPLETED' ? 'Completed' : lg.status}</span></td>
                      </tr>
                    );
                  })}
                  {visibleLogs.length === 0 && (
                    <tr><td colSpan={7} style={{ textAlign: 'center', color: MUTED, padding: '1.25rem' }}>{inferLogs.length === 0 ? 'No predictions yet. Get predictions above to see them here.' : 'No predictions for this model yet.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {onNavigateTab && (
        <div className="workflow-next-steps-card glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', padding: '1rem 1.25rem' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 600 }}>What next?</h4>
            <p style={{ margin: '0.2rem 0 0', ...mutedSm }}>Compare more runs to find a better model, or train a new one and register it.</p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('experiments')}>Runs & Compare</button>
            <button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('modellab')}><Cpu size={14} /><span>Train a model</span><ArrowRight size={14} /></button>
          </div>
        </div>
      )}
    </div>
  );
};