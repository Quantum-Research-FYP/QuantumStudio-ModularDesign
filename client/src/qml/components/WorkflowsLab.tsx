import React, { useState, useEffect, useRef } from 'react';
import { api } from '../services/api';
import {
  DatasetResponse,
  RegisteredDatasetVersion,
  WorkflowDef,
  WorkflowRunRecord,
  WorkflowStepDef,
  TabType,
} from '../types';
import {
  GitMerge, Play, Plus, RefreshCw, RotateCcw, CheckCircle2, Zap, Save, HelpCircle, Info, AlertTriangle,
  CheckCircle, Lightbulb, X as CloseIcon, ArrowRight, Trash2, ChevronUp, ChevronDown, Database,
} from 'lucide-react';
import { useToast } from '../context/ToastContext';

interface WorkflowsLabProps {
  dataset: DatasetResponse | null;
  onNavigateTab?: (tab: TabType) => void;
  /** Optional: called with a run id before navigating to Runs & Compare, so the parent can open that run. */
  onOpenRun?: (runId: string) => void;
  advanced?: boolean;
}

/* ───────────────────────────── Content ───────────────────────────── */

const PRIMARY = 'var(--primary, var(--color-primary))';
const MUTED = 'var(--text-muted, var(--color-text-muted))';
const GREEN = 'var(--emerald, var(--color-green-text))';
const RED = 'var(--coral, var(--color-red-text))';

const STEP_TYPES: { id: string; label: string; help: string }[] = [
  { id: 'preprocess', label: 'Prepare data', help: 'Scales the features so models can use them.' },
  { id: 'classical_baseline', label: 'Classical baseline', help: 'Trains a standard machine learning model to compare against.' },
  { id: 'qml_train', label: 'QML training', help: 'Trains a variational quantum classifier or quantum kernel model.' },
  { id: 'hybrid_train', label: 'Hybrid model training', help: 'Trains a neural network with a quantum layer. This is the slowest step.' },
  { id: 'tune', label: 'Quantum-aware tuning', help: 'Searches quantum model settings within a trial and shot budget.' },
  { id: 'evaluate', label: 'Evaluate', help: 'Compares the results of earlier steps and can save the best model.' },
];

const DEFAULT_CONFIG: Record<string, Record<string, any>> = {
  preprocess: { normalization: 'minmax' },
  classical_baseline: { estimator_key: 'random_forest' },
  qml_train: { model_type: 'vqc', feature_map: 'ZZFeatureMap', ansatz: 'RealAmplitudes', reps: 2, max_iter: 20 },
  hybrid_train: { n_qubits: 2, reps: 2, epochs: 14 },
  tune: { max_trials: 4, max_total_shots: 8000 },
  evaluate: { auto_register_best: true },
};

const DEFAULT_NAMES: Record<string, string> = {
  preprocess: 'Prepare data', classical_baseline: 'Classical baseline', qml_train: 'QML model',
  hybrid_train: 'Hybrid model', tune: 'Tune quantum model', evaluate: 'Evaluate results',
};

const NORMALIZATIONS: [string, string][] = [
  ['minmax', 'Min-Max [0, π]'], ['minmax_1', 'Min-Max [0, 1]'], ['minmax_symmetric', 'Min-Max [-1, 1]'],
  ['zscore', 'Z-Score'], ['norm2', 'L2 Unit Norm'], ['none', 'Raw (unscaled)'],
];

const ESTIMATORS: [string, string][] = [
  ['svm_rbf', 'SVM (RBF kernel)'], ['random_forest', 'Random Forest'], ['logistic_regression', 'Logistic Regression'],
  ['gradient_boosting', 'Gradient Boosting'], ['mlp', 'Neural network (MLP)'], ['knn', 'K-Nearest Neighbors'],
];

const QML_MODELS: [string, string][] = [['vqc', 'Variational classifier (VQC)'], ['qke', 'Quantum kernel (QKE)']];
const FEATURE_MAPS: [string, string][] = [['ZZFeatureMap', 'ZZ Feature Map'], ['ZFeatureMap', 'Z Feature Map']];
const ANSATZES: [string, string][] = [['RealAmplitudes', 'Real Amplitudes'], ['EfficientSU2', 'Efficient SU(2)']];

const TEMPLATES: Record<string, { label: string; steps: WorkflowStepDef[] }> = {
  standard: {
    label: 'Standard pipeline',
    steps: [
      { step_id: 'step_prep', name: 'Preprocess (MinMax)', step_type: 'preprocess', depends_on: [], config: { normalization: 'minmax' } },
      { step_id: 'step_rf', name: 'Random Forest Baseline', step_type: 'classical_baseline', depends_on: ['step_prep'], config: { estimator_key: 'random_forest' } },
      { step_id: 'step_hybrid', name: 'PyTorch Hybrid QNN', step_type: 'hybrid_train', depends_on: ['step_prep'], config: { n_qubits: 2, reps: 2, epochs: 14 } },
      { step_id: 'step_eval', name: 'Evaluate & Register Champion', step_type: 'evaluate', depends_on: ['step_rf', 'step_hybrid'], config: { auto_register_best: true } },
    ] as WorkflowStepDef[],
  },
  baseline: {
    label: 'Quick baseline only',
    steps: [
      { step_id: 'step_prep', name: 'Preprocess (MinMax)', step_type: 'preprocess', depends_on: [], config: { normalization: 'minmax' } },
      { step_id: 'step_rf', name: 'Random Forest Baseline', step_type: 'classical_baseline', depends_on: ['step_prep'], config: { estimator_key: 'random_forest' } },
      { step_id: 'step_eval', name: 'Evaluate results', step_type: 'evaluate', depends_on: ['step_rf'], config: { auto_register_best: false } },
    ] as WorkflowStepDef[],
  },
};

const STATUS_LABELS: Record<string, string> = {
  COMPLETED: 'Completed', CACHED: 'Reused', FAILED: 'Failed', RUNNING: 'Running', PENDING: 'Not run yet', SKIPPED: 'Skipped', QUEUED: 'Queued',
};

const TIPS: Record<string, string> = {
  mode: 'Beginner hides technical details such as step IDs and raw outputs. Advanced shows them and lets you edit every step setting.',
  workflow: 'A workflow is a saved recipe: a list of steps, each of which can depend on earlier steps.',
  stage: 'Steps in the same stage do not depend on each other. The backend still executes them sequentially in dependency order, not in parallel.',
  cache: 'If a step\'s inputs have not changed since an earlier run, its saved result is reused instead of recomputing it. Turn this off to force everything to run again.',
  cacheHit: 'This step\'s result was reused from an earlier run because its inputs had not changed.',
  dataset: 'The saved dataset snapshot the workflow will train on. Snapshots are created in Data Lab with Save snapshot.',
  rerun: 'Runs the same workflow again using the dataset selected on the left.',
  register: 'When on, the evaluate step saves the best model it finds as a registered model.',
  depends: 'A step can only start after the steps it needs have finished.',
  status: 'Completed means the step ran. Reused means its saved result was used. Failed means something went wrong.',
  history: 'Every time a workflow runs, a record is saved here with the status of each step.',
  builder: 'Build your own workflow by adding steps and choosing which earlier steps each one needs.',
  normalization: 'How the feature values are rescaled before training.',
  estimator: 'Which classical machine learning algorithm to train.',
  qmlModel: 'The variational quantum classifier trains circuit parameters; the quantum kernel model uses quantum similarity.',
  featureMap: 'How input features are encoded into the quantum circuit.',
  ansatz: 'The trainable circuit structure used by the variational model.',
  iterations: 'How many optimization iterations to use when training the QML model. The builder caps this at 60 to keep simulator runs practical; the backend does not enforce that cap.',
  trials: 'Maximum number of parameter configurations for the tuning step to test.',
  shotBudget: 'Maximum total shot budget for the tuning study.',
  qubits: 'How many qubits the quantum layer uses. The builder caps this at 6 to keep simulator runs practical; the backend does not enforce that cap.',
  reps: 'How many times the circuit pattern repeats. The builder caps this at 4 layers to keep simulator runs practical; the backend does not enforce that cap.',
  epochs: 'How many passes the model makes over the training data. The builder caps this at 60; the backend does not enforce that cap.',
};

/* ───────────────────────────── Helpers ───────────────────────────── */

const stepTypeLabel = (t: string) => STEP_TYPES.find((s) => s.id === t)?.label || String(t).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const statusColor = (s: string) => (s === 'COMPLETED' || s === 'CACHED' ? GREEN : s === 'FAILED' ? RED : s === 'RUNNING' ? PRIMARY : MUTED);
const num = (v: any, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? String(+v.toFixed(d)) : '—');
const shortId = (id?: string | null) => (id && id.length > 16 ? `…${id.slice(-10)}` : id || '');
export const matchesWf = (run: WorkflowRunRecord, wf: WorkflowDef | null) => (
  !!wf && (run.workflow_id ? run.workflow_id === wf.workflow_id : run.workflow_name === wf.name)
);
export const fmtTime = (v: number | string | null | undefined) => {
  if (!v) return null;
  const timestamp = typeof v === 'number' && Math.abs(v) < 1e12 ? v * 1000 : v;
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString();
};

type ViewStep = { step_id: string; name: string; step_type: string; depends_on: string[]; status?: string; cache_hit?: boolean; duration_ms?: number; run_id?: string; output?: any; error?: string };

const layerSteps = (steps: ViewStep[]): ViewStep[][] => {
  const byId: Record<string, ViewStep> = {};
  steps.forEach((s) => { byId[s.step_id] = s; });
  const memo: Record<string, number> = {};
  const level = (id: string, seen: string[] = []): number => {
    if (memo[id] !== undefined) return memo[id];
    if (seen.includes(id)) return 0;
    const deps = (byId[id]?.depends_on || []).filter((d) => byId[d]);
    memo[id] = deps.length === 0 ? 0 : Math.max(...deps.map((d) => level(d, [...seen, id]))) + 1;
    return memo[id];
  };
  const out: ViewStep[][] = [];
  steps.forEach((s) => { const l = level(s.step_id); (out[l] = out[l] || []).push(s); });
  return out.filter(Boolean);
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

const PipelineView: React.FC<{ steps: ViewStep[]; nameOf: Record<string, string>; advanced: boolean; onOpenRun?: (runId: string) => void }> = ({ steps, nameOf, advanced, onOpenRun }) => {
  const stages = layerSteps(steps);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
      {stages.map((stage, si) => (
        <React.Fragment key={si}>
          <div style={{ fontSize: '0.78rem', color: MUTED, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <span style={{ fontWeight: 600 }}>Stage {si + 1}</span>
            {stage.length > 1 && <span>· {stage.length} independent steps</span>}
            {si === 0 && <InfoTip tip="stage" label="Stage" />}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '0.6rem' }}>
            {stage.map((step) => {
              const status = step.status || 'PENDING';
              const out = step.output || {};
              return (
                <div key={step.step_id} style={{ padding: '0.7rem 0.85rem', borderRadius: 8, background: 'var(--color-surface-soft)', border: `1px solid ${status === 'FAILED' ? RED : 'var(--color-border)'}`, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', alignItems: 'flex-start', flexWrap: 'wrap' }}>
                    <div style={{ fontWeight: 700, fontSize: '0.86rem', overflowWrap: 'anywhere' }}>{step.name}</div>
                    <span className="tag-chip" style={{ fontSize: '0.72rem', color: statusColor(status), borderColor: statusColor(status) }}>{STATUS_LABELS[status] || status}</span>
                  </div>
                  <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginTop: '0.35rem' }}>
                    <span className="tag-chip" style={{ fontSize: '0.72rem' }}>{stepTypeLabel(step.step_type)}</span>
                    {step.cache_hit && <span className="tag-chip purple" style={{ fontSize: '0.72rem' }}><Zap size={10} /> Reused<InfoTip tip="cacheHit" label="Reused" /></span>}
                    {!!step.duration_ms && step.duration_ms > 0 && <span className="tag-chip" style={{ fontSize: '0.72rem' }}>{step.duration_ms} ms</span>}
                  </div>
                  {step.depends_on.length > 0 && (
                    <div style={{ fontSize: '0.78rem', color: MUTED, marginTop: '0.4rem' }}>Needs: {step.depends_on.map((d) => nameOf[d] || d).join(', ')}</div>
                  )}
                  {(out.test_accuracy !== undefined || out.registered_model_version_id) && (
                    <div style={{ fontSize: '0.8rem', marginTop: '0.4rem', lineHeight: 1.5 }}>
                      {out.test_accuracy !== undefined && <div>Test accuracy: <strong style={{ color: PRIMARY }}>{num(Number(out.test_accuracy))}%</strong></div>}
                      {out.registered_model_version_id && <div>Saved model: <span style={{ fontFamily: 'var(--font-mono)' }} title={out.registered_model_version_id}>{shortId(out.registered_model_version_id)}</span></div>}
                    </div>
                  )}
                  {step.error && <div role="alert" style={{ fontSize: '0.78rem', color: 'var(--color-red-text)', marginTop: '0.4rem' }}>{step.error}</div>}
                  {step.run_id && (
                    <div style={{ marginTop: '0.4rem', display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                      {advanced && <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: MUTED }} title={step.run_id}>run {shortId(step.run_id)}</span>}
                      {onOpenRun && <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }} onClick={() => onOpenRun(step.run_id!)}>Open run</button>}
                    </div>
                  )}
                  {advanced && step.output && Object.keys(step.output).length > 0 && (
                    <details style={{ marginTop: '0.4rem' }}>
                      <summary style={{ cursor: 'pointer', fontSize: '0.78rem' }}>Raw output</summary>
                      <pre style={{ margin: '0.3rem 0 0', maxHeight: 140, overflow: 'auto', fontSize: '0.75rem', fontFamily: 'var(--font-mono)' }}>{JSON.stringify(step.output, null, 2)}</pre>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
          {si < stages.length - 1 && <div aria-hidden="true" style={{ textAlign: 'center', color: MUTED, lineHeight: 1.2 }}>↓</div>}
        </React.Fragment>
      ))}
      {stages.length === 0 && <div style={{ color: MUTED, fontSize: '0.85rem' }}>This workflow has no steps.</div>}
    </div>
  );
};

/* ───────────────────────────── Component ───────────────────────────── */

export const WorkflowsLab: React.FC<WorkflowsLabProps> = ({ dataset, onNavigateTab, onOpenRun, advanced = false }) => {
  const { showToast } = useToast();
  const [showGuide, setShowGuide] = useState<boolean>(true);
  const [workflows, setWorkflows] = useState<WorkflowDef[]>([]);
  const [selectedWf, setSelectedWf] = useState<WorkflowDef | null>(null);
  const [wfRuns, setWfRuns] = useState<WorkflowRunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<WorkflowRunRecord | null>(null);
  const [viewMode, setViewMode] = useState<'run' | 'blueprint'>('run');
  const [historyScope, setHistoryScope] = useState<'selected' | 'all'>('selected');
  const [datasets, setDatasets] = useState<RegisteredDatasetVersion[]>([]);
  const [targetDatasetId, setTargetDatasetId] = useState<string>('');
  const [useCache, setUseCache] = useState<boolean>(true);
  const [running, setRunning] = useState<boolean>(false);
  const [elapsed, setElapsed] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Builder
  const [showBuilder, setShowBuilder] = useState<boolean>(false);
  const [newWfName, setNewWfName] = useState<string>('My QML pipeline');
  const [newWfDesc, setNewWfDesc] = useState<string>('Reusable QML pipeline with explicit step dependencies and output caching.');
  const [newSteps, setNewSteps] = useState<WorkflowStepDef[]>(TEMPLATES.standard.steps);
  const [addType, setAddType] = useState<string>('classical_baseline');
  const [saving, setSaving] = useState<boolean>(false);

  const tokenRef = useRef<number>(0);
  const idCounter = useRef<number>(1);

  /* ── Loading ── */
  const loadAll = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [wfs, runs, dss] = await Promise.all([
        api.listWorkflows(),
        api.listWorkflowRuns(),
        api.listDatasetVersions().catch(() => [] as RegisteredDatasetVersion[]),
      ]);
      setWorkflows(wfs);
      setWfRuns(runs);
      setDatasets(dss);
      setSelectedWf((prev) => (
        (prev && wfs.find((w) => w.workflow_id === prev.workflow_id))
        || wfs.find((w) => w.workflow_id === runs[0]?.workflow_id)
        || wfs[0]
        || null
      ));
      setTargetDatasetId((prev) => {
        if (prev && dss.some((d) => d.dataset_version_id === prev)) return prev;
        if (dataset?.dataset_version_id && dss.some((d) => d.dataset_version_id === dataset.dataset_version_id)) return dataset.dataset_version_id;
        return dss[0]?.dataset_version_id || '';
      });
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load workflows. Check that the backend is running.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadAll(); }, []);

  // Follow the dataset snapshot chosen in Data Lab when it changes
  useEffect(() => {
    if (dataset?.dataset_version_id && datasets.some((d) => d.dataset_version_id === dataset.dataset_version_id)) {
      setTargetDatasetId(dataset.dataset_version_id);
    }
  }, [dataset?.dataset_version_id, datasets.length]);

  useEffect(() => {
    if (!running) { setElapsed(0); return; }
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [running]);

  /* ── Derived ── */
  const latestRunForWf = wfRuns.find((r) => matchesWf(r, selectedWf)) || null;
  let activeRun: WorkflowRunRecord | null = null;
  if (selectedRunId) {
    activeRun = wfRuns.find((r) => r.wf_run_id === selectedRunId) || (lastResult && lastResult.wf_run_id === selectedRunId ? lastResult : null);
  } else {
    activeRun = latestRunForWf;
  }
  const runWorkflowDef = activeRun ? workflows.find((w) => matchesWf(activeRun, w)) || null : null;
  const showRun = viewMode === 'run' && !!activeRun;

  const targetDs = datasets.find((d) => d.dataset_version_id === targetDatasetId);
  const targetLabel = targetDs ? `${targetDs.name} v${targetDs.version}` : 'the server default';
  const dataLabMatches = !!dataset?.dataset_version_id && dataset.dataset_version_id === targetDatasetId;
  const dataLabUnsaved = !!dataset && !dataset.dataset_version_id;
  const dsName = (id?: string | null) => { const d = datasets.find((x) => x.dataset_version_id === id); return d ? `${d.name} v${d.version}` : id ? shortId(id) : 'default'; };

  const viewSteps: ViewStep[] = showRun && activeRun
    ? Object.values(activeRun.step_states || {}).map((s: any) => {
        const fallbackDeps = runWorkflowDef?.steps.find((x) => x.step_id === s.step_id)?.depends_on;
        return { ...s, depends_on: s.depends_on || fallbackDeps || [], error: s.error || s.error_message };
      })
    : (selectedWf?.steps || []).map((s) => ({ ...s, depends_on: s.depends_on || [], status: 'PENDING' }));
  const nameOf: Record<string, string> = {};
  viewSteps.forEach((s) => { nameOf[s.step_id] = s.name; });

  const outcome = (() => {
    if (!showRun || !activeRun) return null;
    const states: any[] = Object.values(activeRun.step_states || {});
    const scored = states.filter((s) => s.output && s.output.test_accuracy !== undefined);
    const best = scored.reduce<any | null>((b, s) => (!b || Number(s.output.test_accuracy) > Number(b.output.test_accuracy) ? s : b), null);
    const registered = states.find((s) => s.output?.registered_model_version_id);
    const cached = states.filter((s) => s.cache_hit).length;
    const total = states.reduce((sum, s) => sum + (Number(s.duration_ms) || 0), 0);
    return { best, registered, cached, count: states.length, total };
  })();

  const counts = { completed: wfRuns.filter((r) => r.status === 'COMPLETED').length, failed: wfRuns.filter((r) => r.status === 'FAILED').length };
  const historyRuns = historyScope === 'all' ? wfRuns : wfRuns.filter((r) => matchesWf(r, selectedWf));
  const mutedSm: React.CSSProperties = { fontSize: '0.78rem', color: MUTED };

  /* ── Actions ── */
  const selectWorkflow = (wf: WorkflowDef) => { setSelectedWf(wf); setSelectedRunId(null); setViewMode('run'); };
  const selectRun = (wr: WorkflowRunRecord) => {
    setSelectedRunId(wr.wf_run_id);
    setViewMode('run');
    const wf = workflows.find((w) => matchesWf(wr, w));
    if (wf) setSelectedWf(wf);
  };

  const finishRun = (res: WorkflowRunRecord, verb: string) => {
    setLastResult(res);
    setSelectedRunId(res.wf_run_id);
    setViewMode('run');
    const cachedCount = Object.values(res.step_states || {}).filter((s: any) => s.cache_hit).length;
    if (res.status === 'FAILED') {
      const failedStep = Object.values(res.step_states || {}).find((step) => step.status === 'FAILED');
      const detail = failedStep?.error ? `: ${failedStep.error}` : '. Open the pipeline for details.';
      showToast(
        failedStep ? `${verb} failed at ${failedStep.name}${detail}` : `${verb} failed${detail}`,
        'error',
        'Workflow failed'
      );
    } else {
      showToast(`${verb} finished (${cachedCount} step${cachedCount === 1 ? '' : 's'} reused).`, 'success', 'Workflow complete');
    }
  };

  const handleRunWorkflow = async () => {
    if (!selectedWf) return;
    const token = ++tokenRef.current;
    setRunning(true);
    showToast(`Running "${selectedWf.name}". Training steps can take a while.`, 'info', 'Workflow started');
    try {
      const res = await api.runWorkflow(selectedWf.workflow_id, { dataset_version_id: targetDatasetId || undefined, use_cache: useCache });
      if (tokenRef.current !== token) return;
      finishRun(res, 'The workflow');
      await loadAll();
    } catch (err: any) {
      if (tokenRef.current === token) showToast(err.message || 'The workflow failed to run.', 'error', 'Workflow error');
    } finally {
      if (tokenRef.current === token) setRunning(false);
    }
  };

  const handleRerun = async (wfRunId: string) => {
    const token = ++tokenRef.current;
    setRunning(true);
    try {
      const res = await api.rerunWorkflowRun(wfRunId, { dataset_version_id: targetDatasetId || undefined, use_cache: useCache });
      if (tokenRef.current !== token) return;
      finishRun(res, `The rerun on ${targetLabel}`);
      await loadAll();
    } catch (err: any) {
      if (tokenRef.current === token) showToast(err.message || 'The rerun failed.', 'error', 'Rerun error');
    } finally {
      if (tokenRef.current === token) setRunning(false);
    }
  };

  const stopWaiting = () => {
    tokenRef.current += 1;
    setRunning(false);
    showToast('Stopped waiting. The server may still finish the workflow; if it does, it will appear in the history after a refresh.', 'info', 'Stopped');
  };

  const openRunInRuns = (runId: string) => { onOpenRun?.(runId); onNavigateTab?.('experiments'); };

  /* ── Builder ── */
  const nextStepId = (type: string) => `step_${type}_${Date.now().toString(36)}${idCounter.current++}`;
  const sanitize = (steps: WorkflowStepDef[]) => steps.map((s, i) => {
    const earlier = steps.slice(0, i).map((x) => x.step_id);
    return { ...s, depends_on: s.depends_on.filter((d) => earlier.includes(d)) };
  });
  const updateStep = (id: string, patch: Partial<WorkflowStepDef>) => setNewSteps((prev) => prev.map((s) => (s.step_id === id ? { ...s, ...patch } : s)));
  const updateCfg = (id: string, key: string, val: any) => setNewSteps((prev) => prev.map((s) => (s.step_id === id ? { ...s, config: { ...(s.config || {}), [key]: val } } : s)));
  const changeType = (id: string, type: string) => updateStep(id, { step_type: type as any, config: { ...DEFAULT_CONFIG[type] }, name: DEFAULT_NAMES[type] });
  const removeStep = (id: string) => setNewSteps((prev) => prev.filter((s) => s.step_id !== id).map((s) => ({ ...s, depends_on: s.depends_on.filter((d) => d !== id) })));
  const moveStep = (id: string, dir: -1 | 1) => setNewSteps((prev) => {
    const i = prev.findIndex((s) => s.step_id === id); const j = i + dir;
    if (i < 0 || j < 0 || j >= prev.length) return prev;
    const copy = [...prev]; [copy[i], copy[j]] = [copy[j], copy[i]];
    return sanitize(copy);
  });
  const toggleDep = (id: string, dep: string) => setNewSteps((prev) => prev.map((s) => (s.step_id === id ? { ...s, depends_on: s.depends_on.includes(dep) ? s.depends_on.filter((d) => d !== dep) : [...s.depends_on, dep] } : s)));
  const addStep = () => setNewSteps((prev) => {
    const last = prev[prev.length - 1];
    return [...prev, { step_id: nextStepId(addType), name: DEFAULT_NAMES[addType], step_type: addType as any, depends_on: last ? [last.step_id] : [], config: { ...DEFAULT_CONFIG[addType] } } as WorkflowStepDef];
  });

  const builderIssues: string[] = [];
  if (!newWfName.trim()) builderIssues.push('Give the workflow a name.');
  if (newSteps.length === 0) builderIssues.push('Add at least one step.');
  if (newSteps.some((s) => !s.name.trim())) builderIssues.push('Every step needs a name.');
  const builderWarnings: string[] = [];
  newSteps.forEach((s) => { if ((s.step_type as string) === 'evaluate' && s.depends_on.length === 0) builderWarnings.push(`"${s.name}" does not depend on any step, so it has nothing to evaluate.`); });
  if (workflows.some((w) => w.name === newWfName.trim())) builderWarnings.push('A workflow with this name already exists. Saving creates another one with the same name.');

  const handleSaveNewWorkflow = async () => {
    if (builderIssues.length > 0) return;
    setSaving(true);
    try {
      const saved = await api.saveWorkflow({ name: newWfName.trim(), description: newWfDesc.trim() || 'Reusable QML pipeline.', steps: newSteps });
      setShowBuilder(false);
      await loadAll();
      setSelectedWf(saved);
      setSelectedRunId(null);
      setViewMode('blueprint');
      showToast(`Saved workflow "${saved.name}".`, 'success', 'Workflow saved');
    } catch (err: any) {
      showToast(err.message || 'Could not save the workflow.', 'error', 'Error');
    } finally {
      setSaving(false);
    }
  };

  const builderPreview: ViewStep[] = newSteps.map((s) => ({ ...s, depends_on: s.depends_on || [], status: 'PENDING' }));
  const builderNames: Record<string, string> = {};
  newSteps.forEach((s) => { builderNames[s.step_id] = s.name; });

  /* ───────────────────────────── Render ───────────────────────────── */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Header */}
      <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ fontSize: '1.2rem', margin: 0 }}>Workflows</h2>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
            Save a recipe of connected steps (prepare data, train models, evaluate) and run it again on any saved dataset. Unchanged steps are reused to save time.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>

          <span style={{ display: 'inline-flex', alignItems: 'center' }}>
            <button className="btn btn-secondary btn-sm" onClick={() => setShowBuilder((v) => !v)} aria-expanded={showBuilder}><Plus size={14} /><span>{showBuilder ? 'Close builder' : 'New workflow'}</span></button>
            <InfoTip tip="builder" label="Workflow builder" />
          </span>
          <button className="btn btn-secondary btn-sm" onClick={loadAll} disabled={loading}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /><span>Refresh</span></button>
        </div>
      </div>

      {showGuide && (
        <div className="glass-panel" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Lightbulb size={18} style={{ color: 'var(--color-gold-text)', flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1, fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-text-primary)' }}>How this works:</strong> (1) pick a workflow on the left. (2) Choose which saved dataset it should use. (3) Press <strong>Run workflow</strong>. (4) Watch each step's result on the right. Steps whose inputs did not change are reused. Hover any <HelpCircle size={12} style={{ verticalAlign: 'middle' }} /> icon for a plain-language explanation.
          </div>
          <button className="btn btn-secondary btn-sm" aria-label="Dismiss guide" style={{ padding: '0.2rem' }} onClick={() => setShowGuide(false)}><CloseIcon size={14} /></button>
        </div>
      )}

      {loadError && <Notice tone="warn" action={<button className="btn btn-secondary btn-sm" onClick={loadAll} disabled={loading}>Try again</button>}>{loadError}</Notice>}

      {/* Builder */}
      {showBuilder && (
        <div className="glass-panel" style={{ borderLeft: `4px solid ${PRIMARY}` }}>
          <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
            <div className="panel-title"><GitMerge size={18} style={{ color: PRIMARY }} /><span>Build a workflow</span><InfoTip tip="builder" label="Builder" /></div>
            <button className="btn btn-primary btn-sm" onClick={handleSaveNewWorkflow} disabled={saving || builderIssues.length > 0}>
              <Save size={14} /><span>{saving ? 'Saving…' : 'Save workflow'}</span>
            </button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.25rem', alignItems: 'flex-start' }}>
            <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div>
                <FieldLabel>Name</FieldLabel>
                <input className="form-control" value={newWfName} onChange={(e) => setNewWfName(e.target.value)} />
              </div>
              <div>
                <FieldLabel>Description</FieldLabel>
                <textarea className="form-control" rows={2} value={newWfDesc} onChange={(e) => setNewWfDesc(e.target.value)} />
              </div>
              <div>
                <div style={{ ...mutedSm, marginBottom: '0.35rem' }}>Start from a template</div>
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  {Object.entries(TEMPLATES).map(([id, t]) => (
                    <button key={id} className="btn btn-secondary btn-sm" style={{ fontSize: '0.78rem' }} onClick={() => setNewSteps(t.steps.map((s) => ({ ...s, depends_on: [...s.depends_on], config: { ...(s.config || {}) } })))}>{t.label}</button>
                  ))}
                </div>
              </div>
              <div>
                <div style={{ ...mutedSm, marginBottom: '0.35rem' }}>Preview ({newSteps.length} steps)</div>
                <PipelineView steps={builderPreview} nameOf={builderNames} advanced={false} />
              </div>
            </div>

            <div style={{ flex: '2 1 380px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              {newSteps.map((st, idx) => {
                const type = st.step_type as string;
                const cfg: any = st.config || {};
                const earlier = newSteps.slice(0, idx);
                return (
                  <div key={st.step_id} style={{ padding: '0.7rem 0.8rem', borderRadius: 8, border: '1px solid var(--color-border)', background: 'var(--color-surface-soft)' }}>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                      <span style={{ fontWeight: 700 }}>{idx + 1}.</span>
                      <input className="form-control" style={{ flex: '1 1 160px', minWidth: 0, padding: '0.3rem 0.5rem' }} aria-label={`Name of step ${idx + 1}`} value={st.name} onChange={(e) => updateStep(st.step_id, { name: e.target.value })} />
                      <select className="form-select" style={{ width: 'auto', padding: '0.3rem 0.5rem' }} aria-label={`Type of step ${idx + 1}`} value={type} onChange={(e) => changeType(st.step_id, e.target.value)}>
                        {STEP_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                      </select>
                      <button className="btn btn-secondary btn-sm" style={{ padding: '0.2rem 0.4rem' }} aria-label="Move step up" disabled={idx === 0} onClick={() => moveStep(st.step_id, -1)}><ChevronUp size={14} /></button>
                      <button className="btn btn-secondary btn-sm" style={{ padding: '0.2rem 0.4rem' }} aria-label="Move step down" disabled={idx === newSteps.length - 1} onClick={() => moveStep(st.step_id, 1)}><ChevronDown size={14} /></button>
                      <button className="btn btn-secondary btn-sm" style={{ padding: '0.2rem 0.4rem' }} aria-label="Remove step" onClick={() => removeStep(st.step_id)}><Trash2 size={14} /></button>
                    </div>
                    <div style={{ ...mutedSm, marginTop: '0.3rem' }}>{STEP_TYPES.find((t) => t.id === type)?.help}</div>

                    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginTop: '0.5rem', alignItems: 'flex-end' }}>
                      {type === 'preprocess' && (
                        <div><FieldLabel tip="normalization">Scaling</FieldLabel>
                          <select className="form-select" value={cfg.normalization || 'minmax'} onChange={(e) => updateCfg(st.step_id, 'normalization', e.target.value)}>{NORMALIZATIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
                      )}
                      {type === 'classical_baseline' && (
                        <div><FieldLabel tip="estimator">Algorithm</FieldLabel>
                          <select className="form-select" value={cfg.estimator_key || 'random_forest'} onChange={(e) => updateCfg(st.step_id, 'estimator_key', e.target.value)}>{ESTIMATORS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
                      )}
                      {type === 'qml_train' && (
                        <>
                          <div><FieldLabel tip="qmlModel">Model</FieldLabel>
                            <select className="form-select" value={cfg.model_type || 'vqc'} onChange={(e) => updateCfg(st.step_id, 'model_type', e.target.value)}>{QML_MODELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
                          <div><FieldLabel tip="featureMap">Feature map</FieldLabel>
                            <select className="form-select" value={cfg.feature_map || 'ZZFeatureMap'} onChange={(e) => updateCfg(st.step_id, 'feature_map', e.target.value)}>{FEATURE_MAPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
                          <div><FieldLabel tip="ansatz">Ansatz</FieldLabel>
                            <select className="form-select" value={cfg.ansatz || 'RealAmplitudes'} onChange={(e) => updateCfg(st.step_id, 'ansatz', e.target.value)}>{ANSATZES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
                          <div style={{ width: 90 }}><FieldLabel tip="reps">Layers</FieldLabel><input type="number" min={1} max={4} className="form-control" value={cfg.reps ?? 2} onChange={(e) => updateCfg(st.step_id, 'reps', Math.min(4, Math.max(1, Number(e.target.value) || 2)))} /></div>
                          <div style={{ width: 100 }}><FieldLabel tip="iterations">Iterations</FieldLabel><input type="number" min={1} max={60} className="form-control" value={cfg.max_iter ?? 20} onChange={(e) => updateCfg(st.step_id, 'max_iter', Math.min(60, Math.max(1, Number(e.target.value) || 20)))} /></div>
                        </>
                      )}
                      {type === 'hybrid_train' && (
                        <>
                          <div style={{ width: 90 }}><FieldLabel tip="qubits">Qubits</FieldLabel><input type="number" min={1} max={6} className="form-control" value={cfg.n_qubits ?? 2} onChange={(e) => updateCfg(st.step_id, 'n_qubits', Math.min(6, Math.max(1, Number(e.target.value) || 2)))} /></div>
                          <div style={{ width: 90 }}><FieldLabel tip="reps">Layers</FieldLabel><input type="number" min={1} max={4} className="form-control" value={cfg.reps ?? 2} onChange={(e) => updateCfg(st.step_id, 'reps', Math.min(4, Math.max(1, Number(e.target.value) || 2)))} /></div>
                          <div style={{ width: 90 }}><FieldLabel tip="epochs">Epochs</FieldLabel><input type="number" min={1} max={60} className="form-control" value={cfg.epochs ?? 14} onChange={(e) => updateCfg(st.step_id, 'epochs', Math.min(60, Math.max(1, Number(e.target.value) || 14)))} /></div>
                        </>
                      )}
                      {type === 'tune' && (
                        <>
                          <div style={{ width: 110 }}><FieldLabel tip="trials">Maximum trials</FieldLabel><input type="number" min={1} className="form-control" value={cfg.max_trials ?? 4} onChange={(e) => updateCfg(st.step_id, 'max_trials', Math.max(1, Number(e.target.value) || 4))} /></div>
                          <div style={{ width: 140 }}><FieldLabel tip="shotBudget">Shot budget</FieldLabel><input type="number" min={512} step={512} className="form-control" value={cfg.max_total_shots ?? 8000} onChange={(e) => updateCfg(st.step_id, 'max_total_shots', Math.max(512, Number(e.target.value) || 8000))} /></div>
                        </>
                      )}
                      {type === 'evaluate' && (
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.82rem', cursor: 'pointer' }}>
                          <input type="checkbox" checked={!!cfg.auto_register_best} onChange={(e) => updateCfg(st.step_id, 'auto_register_best', e.target.checked)} />
                          <span>Save the best model</span><InfoTip tip="register" label="Save the best model" />
                        </label>
                      )}
                    </div>

                    <div style={{ marginTop: '0.55rem' }}>
                      <div style={{ ...mutedSm, display: 'flex', alignItems: 'center', marginBottom: '0.25rem' }}>Needs these steps first<InfoTip tip="depends" label="Dependencies" /></div>
                      {earlier.length === 0 ? <div style={mutedSm}>This is the first step, so it needs nothing.</div> : (
                        <div style={{ display: 'flex', gap: '0.3rem 0.9rem', flexWrap: 'wrap' }}>
                          {earlier.map((e) => (
                            <label key={e.step_id} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.8rem', cursor: 'pointer' }}>
                              <input type="checkbox" checked={st.depends_on.includes(e.step_id)} onChange={() => toggleDep(st.step_id, e.step_id)} />{e.name || '(unnamed)'}
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                    {advanced && <div style={{ ...mutedSm, marginTop: '0.4rem', fontFamily: 'var(--font-mono)' }}>id: {st.step_id}</div>}
                  </div>
                );
              })}

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <select className="form-select" style={{ width: 'auto' }} aria-label="Type of step to add" value={addType} onChange={(e) => setAddType(e.target.value)}>
                  {STEP_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
                <button className="btn btn-secondary btn-sm" onClick={addStep}><Plus size={14} /><span>Add step</span></button>
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-secondary)', lineHeight: 1.4 }}>
                <strong>Clean DAG &amp; Fair Selection:</strong> Training steps (e.g. Random Forest &amp; Hybrid QNN) should depend only on <em>Prepare data</em> so they run independently, and <em>Evaluate</em> should run last. Models are trained on the training split, compared on validation, and the champion is evaluated once on the untouched test split.
              </div>

              {(builderIssues.length > 0 || builderWarnings.length > 0) && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {builderIssues.map((m, i) => <Notice key={`i${i}`} tone="warn">{m}</Notice>)}
                  {builderWarnings.map((m, i) => <Notice key={`w${i}`} tone="info">{m}</Notice>)}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Data notices */}
      {datasets.length === 0 && !loading && (
        <Notice tone="warn" action={onNavigateTab ? <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('datalab')}>Open Data Lab</button> : undefined}>
          There are no saved datasets yet. Workflows run on a saved snapshot, so create one in Data Lab with Save snapshot first.
        </Notice>
      )}
      {dataLabUnsaved && datasets.length > 0 && (
        <Notice tone="info" action={onNavigateTab ? <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('datalab')}>Open Data Lab</button> : undefined}>
          The data currently in Data Lab is not saved as a snapshot, so workflows cannot use it. Save a snapshot there, or pick one of the saved datasets below.
        </Notice>
      )}

      {/* Summary cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
        <div className="metric-card" style={{ borderLeft: `3px solid ${PRIMARY}` }}>
          <span className="metric-card-label">Saved workflows<InfoTip tip="workflow" label="Workflows" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.4rem' }}>{workflows.length}</div>
        </div>
        <div className="metric-card" style={{ borderLeft: '3px solid var(--color-purple-fill)' }}>
          <span className="metric-card-label">Workflow runs<InfoTip tip="history" label="Runs" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.4rem' }}>{wfRuns.length}</div>
          <div style={{ display: 'flex', gap: '0.3rem', marginTop: '0.4rem' }}>
            <span className="tag-chip" style={{ fontSize: '0.75rem', color: GREEN }}>Completed: {counts.completed}</span>
            <span className="tag-chip" style={{ fontSize: '0.75rem', color: counts.failed ? RED : undefined }}>Failed: {counts.failed}</span>
          </div>
        </div>
        <div className="metric-card" style={{ borderLeft: `3px solid ${dataLabMatches ? GREEN : 'var(--color-gold-text)'}` }}>
          <span className="metric-card-label">Dataset for runs<InfoTip tip="dataset" label="Dataset" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.1rem', overflowWrap: 'anywhere' }}>{targetDs ? targetLabel : 'Not chosen'}</div>
          <div style={{ ...mutedSm, marginTop: '0.35rem' }}>{dataLabMatches ? 'Same as the data in Data Lab ✓' : targetDs ? 'Differs from the data in Data Lab.' : 'The server default will be used.'}</div>
        </div>
      </div>

      <div className="grid-sidebar">
        {/* Left: workflows + controls */}
        <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 }}>
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div className="panel-title"><GitMerge size={18} style={{ color: PRIMARY }} /><span>Saved workflows ({workflows.length})</span></div>
          </div>

          <div role="listbox" aria-label="Saved workflows" style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {workflows.map((wf) => {
              const isSel = selectedWf?.workflow_id === wf.workflow_id;
              return (
                <div
                  key={wf.workflow_id} role="option" aria-selected={isSel} tabIndex={0}
                  onClick={() => selectWorkflow(wf)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectWorkflow(wf); } }}
                  style={{ padding: '0.75rem', borderRadius: 8, border: `1px solid ${isSel ? PRIMARY : 'var(--color-border)'}`, background: isSel ? 'var(--color-primary-soft)' : 'var(--color-surface-soft)', cursor: 'pointer' }}
                >
                  <div style={{ fontWeight: 600, fontSize: '0.88rem', overflowWrap: 'anywhere' }}>{wf.name}</div>
                  <div style={{ ...mutedSm, marginTop: '0.2rem' }}>
                    {wf.steps.length} steps · {advanced ? wf.workflow_id : `…${wf.workflow_id.slice(-6)}`}
                  </div>
                </div>
              );
            })}
            {workflows.length === 0 && !loading && <div style={{ ...mutedSm, padding: '0.5rem 0', lineHeight: 1.5 }}>No workflows yet. Press New workflow to build one.</div>}
          </div>

          <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.9rem' }}>
            <FieldLabel tip="dataset">Dataset to use</FieldLabel>
            <select className="form-select" value={targetDatasetId} onChange={(e) => setTargetDatasetId(e.target.value)} disabled={datasets.length === 0}>
              {datasets.length === 0 && <option value="">No saved datasets</option>}
              {datasets.map((d) => <option key={d.dataset_version_id} value={d.dataset_version_id}>{d.name} v{d.version} (seed {d.split_config?.split_seed ?? 42})</option>)}
            </select>
            {dataset?.dataset_version_id && !dataLabMatches && datasets.some((d) => d.dataset_version_id === dataset.dataset_version_id) && (
              <button className="btn btn-secondary btn-sm" style={{ marginTop: '0.4rem', fontSize: '0.78rem' }} onClick={() => setTargetDatasetId(dataset.dataset_version_id!)}>Use the dataset from Data Lab</button>
            )}
          </div>

          <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', fontSize: '0.82rem', cursor: 'pointer', lineHeight: 1.45 }}>
            <input type="checkbox" style={{ marginTop: 3 }} checked={useCache} onChange={(e) => setUseCache(e.target.checked)} />
            <span>Reuse saved results for steps whose inputs have not changed<InfoTip tip="cache" label="Reuse saved results" /></span>
          </label>

          <button className="btn btn-primary" onClick={handleRunWorkflow} disabled={running || !selectedWf}>
            {running ? <RefreshCw size={15} className="animate-spin" /> : <Play size={15} />}
            <span>{running ? `Running… ${elapsed}s` : 'Run workflow'}</span>
          </button>
          {running && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span style={mutedSm}>Results appear when every step has finished.</span>
              <button className="btn btn-secondary btn-sm" onClick={stopWaiting}>Stop waiting</button>
            </div>
          )}
        </div>

        {/* Right: pipeline + history */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', minWidth: 0 }}>
          <div className="glass-panel">
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <div className="panel-title" style={{ minWidth: 0 }}>
                <CheckCircle2 size={18} style={{ color: PRIMARY }} />
                <span style={{ overflowWrap: 'anywhere' }}>
                  {showRun && activeRun
                    ? `Results: ${activeRun.workflow_name || runWorkflowDef?.name || 'Workflow'}`
                    : `Blueprint: ${selectedWf?.name || ''}`}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                {activeRun && (
                  <div role="group" aria-label="View" style={{ display: 'flex', gap: '0.2rem' }}>
                    <button aria-pressed={viewMode === 'run'} className={`btn btn-sm ${viewMode === 'run' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '0.78rem' }} onClick={() => setViewMode('run')}>Latest results</button>
                    <button aria-pressed={viewMode === 'blueprint'} className={`btn btn-sm ${viewMode === 'blueprint' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '0.78rem' }} onClick={() => setViewMode('blueprint')}>Blueprint</button>
                  </div>
                )}
                {showRun && activeRun && (
                  <>
                    <span className="tag-chip" style={{ fontSize: '0.75rem', color: statusColor(activeRun.status), borderColor: statusColor(activeRun.status) }}>{STATUS_LABELS[activeRun.status] || activeRun.status}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                      <button className="btn btn-secondary btn-sm" onClick={() => handleRerun(activeRun.wf_run_id)} disabled={running}><RotateCcw size={13} /><span>Rerun on {targetLabel}</span></button>
                      <InfoTip tip="rerun" label="Rerun" />
                    </span>
                  </>
                )}
              </div>
            </div>

            {showRun && activeRun && (
              <div style={{ ...mutedSm, marginBottom: '0.75rem' }}>
                Run on <strong>{dsName(activeRun.dataset_version_id)}</strong>{fmtTime((activeRun as any).created_at || (activeRun as any).started_at) ? ` · ${fmtTime((activeRun as any).created_at || (activeRun as any).started_at)}` : ''}{advanced ? ` · ${activeRun.wf_run_id}` : ''}
              </div>
            )}

            {outcome && activeRun && (
              <div style={{ marginBottom: '1rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {activeRun.status === 'FAILED' ? (
                  <Notice tone="warn">
                    {Object.keys(activeRun.step_states || {}).length > 0
                      ? <>This workflow failed. The failed step and its error are shown below.</>
                      : <>This older run did not save step diagnostics. Rerun it to capture the failed step and error.</>}
                  </Notice>
                ) : outcome.best ? (
                  <Notice tone="ok">
                    <strong>Best result: {outcome.best.name} with {num(Number(outcome.best.output.test_accuracy))}% test accuracy.</strong>{' '}
                    {outcome.registered ? `The best model was saved (${shortId(outcome.registered.output.registered_model_version_id)}). ` : ''}
                    {outcome.cached > 0 ? `${outcome.cached} of ${outcome.count} steps reused saved results. ` : ''}
                    {outcome.total > 0 ? `Steps took ${outcome.total} ms in total.` : ''}
                  </Notice>
                ) : (
                  <Notice tone="info">{outcome.cached} of {outcome.count} steps reused saved results.</Notice>
                )}
              </div>
            )}

            {showRun && activeRun?.status === 'FAILED' && Object.keys(activeRun.step_states || {}).length === 0 ? (
              <Notice tone="warn">This run was saved before step-level diagnostics were retained. Rerun the workflow to see which step fails.</Notice>
            ) : selectedWf ? (
              <PipelineView steps={viewSteps} nameOf={nameOf} advanced={advanced} onOpenRun={onNavigateTab ? openRunInRuns : undefined} />
            ) : (
              <div style={{ color: MUTED, fontSize: '0.85rem', padding: '1.5rem', textAlign: 'center' }}>Select a workflow to see its steps.</div>
            )}
          </div>

          {/* History */}
          <div className="glass-panel">
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <div className="panel-title"><Database size={18} style={{ color: PRIMARY }} /><span>Run history ({historyRuns.length})</span><InfoTip tip="history" label="Run history" /></div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <select className="form-select" style={{ width: 'auto', padding: '0.25rem 0.5rem' }} aria-label="History scope" value={historyScope} onChange={(e) => setHistoryScope(e.target.value as any)}>
                  <option value="selected">This workflow</option>
                  <option value="all">All workflows</option>
                </select>
                {onNavigateTab && <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('experiments')}>Open Runs & Compare</button>}
              </div>
            </div>

            <div style={{ ...mutedSm, marginBottom: '0.5rem' }}>Reruns use the dataset selected on the left: <strong>{targetLabel}</strong>.</div>

            <div style={{ maxHeight: 260, overflow: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
              <table>
                <thead>
                  <tr><th>Run</th><th>Dataset</th><th>Steps</th><th>Status</th><th></th></tr>
                </thead>
                <tbody>
                  {historyRuns.map((wr) => {
                    const states: any[] = Object.values(wr.step_states || {});
                    const hits = states.filter((s) => s.cache_hit).length;
                    const sel = activeRun?.wf_run_id === wr.wf_run_id;
                    const when = fmtTime((wr as any).created_at || (wr as any).started_at);
                    return (
                      <tr key={wr.wf_run_id} tabIndex={0} aria-selected={sel} style={{ background: sel ? 'var(--color-primary-soft)' : 'transparent', cursor: 'pointer' }} onClick={() => selectRun(wr)} onKeyDown={(e) => { if (e.key === 'Enter') selectRun(wr); }}>
                        <td>
                          <div style={{ fontWeight: 600 }}>
                            {wr.workflow_name || workflows.find((wf) => wf.workflow_id === wr.workflow_id)?.name || 'Workflow'}
                          </div>
                          <div style={{ fontSize: '0.75rem', fontFamily: 'var(--font-mono)', color: MUTED }} title={wr.wf_run_id}>{when || shortId(wr.wf_run_id)}</div>
                        </td>
                        <td style={{ fontSize: '0.8rem' }}>{dsName(wr.dataset_version_id)}</td>
                        <td style={{ fontSize: '0.8rem' }}>{states.length} steps ({hits} reused)</td>
                        <td><span className="tag-chip" style={{ fontSize: '0.75rem', color: statusColor(wr.status), borderColor: statusColor(wr.status) }}>{STATUS_LABELS[wr.status] || wr.status}</span></td>
                        <td onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          <button className="btn btn-secondary btn-sm" style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem' }} disabled={running} title={`Rerun on ${targetLabel}`} onClick={() => handleRerun(wr.wf_run_id)}>
                            <RotateCcw size={12} /><span>Rerun</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {historyRuns.length === 0 && (
                    <tr><td colSpan={5} style={{ textAlign: 'center', color: MUTED, padding: '1.25rem' }}>No runs yet. Press Run workflow to record the first one.</td></tr>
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
            <p style={{ margin: '0.2rem 0 0', ...mutedSm }}>Every training step in a workflow is saved as a run. Compare them, or change your data and rerun the workflow.</p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('datalab')}>Data Lab</button>
            <button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('experiments')}><span>Runs & Compare</span><ArrowRight size={14} /></button>
          </div>
        </div>
      )}
    </div>
  );
};