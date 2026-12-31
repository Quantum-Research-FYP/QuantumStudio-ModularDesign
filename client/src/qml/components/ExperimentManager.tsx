import React, { useState, useEffect, useMemo } from 'react';
import { api } from '../services/api';
import {
  ConfigComparisonDiff,
  ReproducibilityCard,
  ParameterSweepManager,
  DetailedExperimentAnalysis,
  PredictionAnalysisPanel,
  QuantumTrainabilityPanel,
} from './ExperimentAnalysisPanels';
import { ExperimentEntity, LineageGraph, TabType, TrainingProgress } from '../types';
import {
  Database, Play, Download, Grid, RefreshCw, FileJson, GitBranch, RotateCcw, BarChart2,
  Server, Terminal, HelpCircle, Info, AlertTriangle, CheckCircle, Copy, Lightbulb, X as CloseIcon,
  ArrowRight, Cpu,
} from 'lucide-react';
import { useToast } from '../context/ToastContext';

interface ExperimentManagerProps {
  onSendCircuitToExecution?: (qasm: string) => void;
  /** Optional: open the page with this run selected (for example the run just trained in Model Lab). */
  focusRunId?: string;
  onNavigateTab?: (tab: TabType) => void;
  advanced?: boolean;
}

/* ───────────────────────────── Content ───────────────────────────── */

const PRIMARY = 'var(--primary, var(--color-primary))';
const MUTED = 'var(--text-muted, var(--color-text-muted))';
const LOSS_COLOR = 'var(--coral, var(--color-gold-text))';
const MAX_COMPARE = 5;
const SWEEP = { qubits: [2, 4, 6], layers: [1, 2, 4], ansatz: ['EfficientSU2', 'RealAmplitudes'], optimizers: ['COBYLA', 'SPSA'] };

const FAMILY_LABELS: Record<string, string> = { classical: 'Classical', qml: 'Quantum (QML)', hybrid: 'Hybrid' };
const STATUS_LABELS: Record<string, string> = { COMPLETED: 'Completed', CONFIGURED: 'Not run yet', RUNNING: 'Running', FAILED: 'Failed' };

const TIPS: Record<string, string> = {
  mode: 'Beginner shows the essentials. Advanced also shows the run manifest, raw JSON and the parameter sweep preview.',
  runs: 'Every model you train is saved as a run. Click a run to inspect it.',
  compare: 'Tick 2 to 5 runs and press Compare to see them side by side.',
  family: 'Classical runs use standard machine learning, QML runs use a quantum circuit, and hybrid runs combine a neural network with a quantum layer.',
  status: 'Completed means the run finished. Not run yet means the settings are saved but it has not been executed.',
  testAcc: 'The share of unseen test samples classified correctly. This is the number to compare between models.',
  trainAcc: 'The share of training samples classified correctly. If it is much higher than test accuracy, the model may be memorizing.',
  f1: 'Combines precision and recall into one score. It is more informative than accuracy when classes are unbalanced.',
  loss: 'A score for how wrong the model was at the end of training. Lower is better.',
  params: 'The number of adjustable numbers inside the model.',
  runtime: 'How long training and scoring took on the server.',
  seed: 'The same split seed gives the same train/test split, so runs with the same seed are directly comparable.',
  curve: 'Accuracy and loss recorded at each training step. Hover to read exact values.',
  logs: 'Messages recorded by the server while the run was executing.',
  manifest: 'A saved record of everything needed to repeat the run: data, split, settings and code version.',
  manifestHash: 'A short fingerprint of the whole manifest. Two runs with the same fingerprint used identical inputs.',
  dataHash: 'A fingerprint of the dataset. If it matches, the data is exactly the same.',
  code: 'The software version used for the run.',
  lineage: 'The chain from the dataset, to its saved split, to the run and any reruns of it.',
  reproduce: 'Runs the same saved settings on the same saved data split again, to check that you get the same result.',
  package: 'Downloads a JSON file with the run settings, data fingerprint and circuit so someone else can repeat the run.',
  sweep: 'Previews how many setting combinations a parameter sweep would test. It does not start any runs.',
};

/* ───────────────────────────── Helpers ───────────────────────────── */

const num = (v: any, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? String(+v.toFixed(d)) : '—');
const f1Percent = (value?: number) =>
  typeof value === 'number' && Number.isFinite(value) ? `${num(value * 100)}%` : '—';
const familyOf = (e: ExperimentEntity) => {
  if (e.model_family || e.model_inspection?.model_family) {
    return e.model_family || e.model_inspection?.model_family || 'qml';
  }
  const config = e.config || {};
  if (config.estimator_key) return 'classical';
  if (config.hidden_dim != null || config.n_layers != null || config.epochs != null) return 'hybrid';
  return 'qml';
};
const testAcc = (e: ExperimentEntity) => Number(e.metrics?.test_accuracy);
const shortId = (id: string) => (id && id.length > 14 ? `…${id.slice(-10)}` : id);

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

const AccBar: React.FC<{ value: number }> = ({ value }) => (
  <div style={{ height: 5, borderRadius: 3, background: 'var(--color-border)', marginTop: 3 }} aria-hidden="true">
    <div style={{ width: `${Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0))}%`, height: '100%', borderRadius: 3, background: PRIMARY }} />
  </div>
);

const TrainingChart: React.FC<{ logs: TrainingProgress[] }> = ({ logs }) => {
  const [hover, setHover] = useState<number | null>(null);
  const W = 520; const H = 240; const L = 44; const R = 48; const T = 12; const B = 36;
  const n = logs.length;
  const acc = (i: number) => Math.max(0, Math.min(100, Number((logs[i] as any).accuracy) || 0));
  const loss = (i: number) => Math.max(0, Number((logs[i] as any).loss) || 0);
  const lossTop = Math.max(0.1, Math.ceil(Math.max(...logs.map((_, i) => loss(i))) * 10) / 10);
  const xs = (i: number) => L + (i / Math.max(1, n - 1)) * (W - L - R);
  const ay = (v: number) => T + (1 - v / 100) * (H - T - B);
  const ly = (v: number) => T + (1 - Math.min(v, lossTop) / lossTop) * (H - T - B);
  const path = (f: (i: number) => number) => logs.map((_, i) => `${i === 0 ? 'M' : 'L'} ${xs(i).toFixed(1)} ${f(i).toFixed(1)}`).join(' ');
  const shown = hover ?? n - 1;
  const epochOf = (i: number) => (logs[i] as any).epoch ?? (logs[i] as any).iteration ?? i + 1;
  const xTicks = Array.from(new Set([0, 1, 2, 3, 4, 5].map((k) => Math.round((k * (n - 1)) / 5))));
  return (
    <div>
      <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center', fontSize: '0.8rem', marginBottom: '0.4rem' }}>
        <span style={{ color: PRIMARY }}>━ Accuracy (%)</span>
        <span style={{ color: LOSS_COLOR }}>┅ Loss</span>
        <span style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)', color: 'var(--color-text-secondary)' }}>
          Step {epochOf(shown)}: accuracy {num(acc(shown))}%, loss {num(loss(shown), 3)}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img"
        aria-label={`Training curve over ${n} steps. Final accuracy ${num(acc(n - 1))} percent, final loss ${num(loss(n - 1), 3)}.`}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - rect.left) / rect.width) * W;
          setHover(Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1)))));
        }}
        onMouseLeave={() => setHover(null)}
      >
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={v}>
            <line x1={L} y1={ay(v)} x2={W - R} y2={ay(v)} stroke="var(--border-subtle, var(--color-border))" strokeDasharray="2 3" />
            <text x={L - 6} y={ay(v) + 3} textAnchor="end" fontSize="10" fill="var(--color-text-secondary)">{v}</text>
            <text x={W - R + 6} y={ay(v) + 3} fontSize="10" fill="var(--color-text-secondary)">{num((v / 100) * lossTop, 2)}</text>
          </g>
        ))}
        {xTicks.map((i) => <text key={i} x={xs(i)} y={H - B + 15} textAnchor="middle" fontSize="10" fill="var(--color-text-secondary)">{epochOf(i)}</text>)}
        <text x={(L + W - R) / 2} y={H - 3} textAnchor="middle" fontSize="11" fill="var(--color-text-secondary)">Training step</text>
        <path d={path((i) => ay(acc(i)))} fill="none" stroke={PRIMARY} strokeWidth="2.5" />
        <path d={path((i) => ly(loss(i)))} fill="none" stroke={LOSS_COLOR} strokeWidth="2.5" strokeDasharray="4 3" />
        {hover !== null && (
          <g>
            <line x1={xs(hover)} y1={T} x2={xs(hover)} y2={H - B} stroke="var(--color-border-strong)" />
            <circle cx={xs(hover)} cy={ay(acc(hover))} r="4" fill={PRIMARY} />
            <circle cx={xs(hover)} cy={ly(loss(hover))} r="4" fill={LOSS_COLOR} />
          </g>
        )}
      </svg>
    </div>
  );
};

/* ───────────────────────────── Component ───────────────────────────── */

export const ExperimentManager: React.FC<ExperimentManagerProps> = ({ onSendCircuitToExecution, focusRunId, onNavigateTab, advanced = false }) => {
  const { showToast } = useToast();
  const [showGuide, setShowGuide] = useState<boolean>(true);
  const [experiments, setExperiments] = useState<ExperimentEntity[]>([]);
  const [selectedExp, setSelectedExp] = useState<ExperimentEntity | null>(null);
  const [lineage, setLineage] = useState<LineageGraph | null>(null);
  const [familyFilter, setFamilyFilter] = useState<'all' | 'classical' | 'qml' | 'hybrid'>('all');
  const [search, setSearch] = useState<string>('');
  const [sortKey, setSortKey] = useState<'default' | 'test_accuracy' | 'execution_time_ms' | 'name'>('default');
  const [inspectorTab, setInspectorTab] = useState<'overview' | 'analysis' | 'model' | 'manifest' | 'lineage'>('overview');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareResult, setCompareResult] = useState<{ runs: ExperimentEntity[]; same_dataset_split: boolean; best_run_id: string | null } | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rerunning, setRerunning] = useState<boolean>(false);
  const [sweepResult, setSweepResult] = useState<any | null>(null);
  const [repro, setRepro] = useState<{ name: string; same: boolean; orig: number; now: number } | null>(null);

  /* ── Data loading ── */
  const openRunDetails = async (exp: ExperimentEntity) => {
    setSelectedExp(exp);
    setDetailLoading(true);
    try {
      const full = await api.getRunDetail(exp.id);
      setSelectedExp(full);
    } catch {
      // keep the list version
    }
    try {
      setLineage(await api.getRunLineage(exp.id));
    } catch {
      setLineage(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const loadExperiments = async (selectId?: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await api.listExperiments();
      setExperiments(list);
      const target =
        (selectId && list.find((e) => e.id === selectId)) ||
        (selectedExp && list.find((e) => e.id === selectedExp.id)) ||
        list[0];
      if (target) await openRunDetails(target);
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load your runs. Check that the backend is running.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadExperiments(focusRunId);
  }, [focusRunId]);

  /* ── Actions ── */
  const handleRunExp = async (id: string) => {
    setLoading(true);
    try {
      const updated = await api.runExperiment(id);
      await loadExperiments(updated.id);
      showToast(`Executed run ${updated.id}.`, 'success', 'Run completed');
    } catch (err: any) {
      showToast(err.message || 'Execution failed.', 'error', 'Error');
    } finally {
      setLoading(false);
    }
  };

  const handleRerunFromConfig = async (id: string) => {
    const parent = experiments.find((e) => e.id === id) || (selectedExp?.id === id ? selectedExp : null);
    setRerunning(true);
    setRepro(null);
    showToast('Repeating the run with its saved settings and the same data split…', 'info', 'Reproducing run');
    try {
      const reproduced = await api.rerunFromSavedConfig(id);
      await loadExperiments(reproduced.id);
      setInspectorTab('lineage');
      const orig = parent ? testAcc(parent) : NaN;
      const now = testAcc(reproduced);
      if (Number.isFinite(orig) && Number.isFinite(now)) {
        setRepro({ name: reproduced.name || parent?.name || id, same: Math.abs(orig - now) < 0.05, orig, now });
      }
      showToast(`Reproduced as ${reproduced.id} (${num(now)}% test accuracy).`, 'success', 'Run reproduced');
    } catch (err: any) {
      showToast(err.message || 'Could not reproduce this run.', 'error', 'Rerun error');
    } finally {
      setRerunning(false);
    }
  };

  const handleToggleCompare = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= MAX_COMPARE) {
        showToast(`You can compare up to ${MAX_COMPARE} runs. The oldest selection was removed.`, 'info', 'Selection full');
        return [...prev.slice(1), id];
      }
      return [...prev, id];
    });
  };

  const handleCompareSelected = async () => {
    if (compareIds.length < 2) {
      showToast('Tick at least 2 runs to compare them side by side.', 'info', 'Select runs');
      return;
    }
    try {
      setCompareResult(await api.compareRuns(compareIds));
    } catch (err: any) {
      showToast(err.message || 'Could not compare the selected runs.', 'error', 'Comparison failed');
    }
  };

  const handleDownloadPackage = async (id: string) => {
    try {
      const pkg = await api.getReproducibilityPackage(id);
      const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `reproducibility-package-${id}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 500);
    } catch (err: any) {
      showToast(err.message || 'Could not download the package.', 'error', 'Download failed');
    }
  };

  const handlePreviewSweep = async () => {
    setLoading(true);
    try {
      setSweepResult(await api.generateGridSweep(SWEEP.qubits, SWEEP.layers, SWEEP.ansatz, SWEEP.optimizers));
    } catch (err: any) {
      showToast(err.message || 'Could not preview the sweep.', 'error', 'Sweep failed');
    } finally {
      setLoading(false);
    }
  };

  const copyManifest = async (manifest: any) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(manifest, null, 2));
      showToast('Manifest copied to the clipboard.', 'success', 'Copied');
    } catch {
      showToast('Could not copy. Select the text and copy it manually.', 'info', 'Copy failed');
    }
  };

  /* ── Derived data ── */
  const scored = useMemo(() => experiments.filter((e) => Number.isFinite(testAcc(e))), [experiments]);
  const ranked = useMemo(() => [...scored].sort((a, b) => testAcc(b) - testAcc(a)), [scored]);
  const bestRun = ranked[0] || null;
  const familyCounts = experiments.reduce<Record<string, number>>((acc, e) => { const f = familyOf(e); acc[f] = (acc[f] || 0) + 1; return acc; }, {});

  const visibleRuns = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = experiments.filter((e) => (familyFilter === 'all' ? true : familyOf(e) === familyFilter));
    if (q) list = list.filter((e) => [e.name, e.id, e.dataset_name, e.model_name].some((v) => String(v ?? '').toLowerCase().includes(q)));
    if (sortKey === 'test_accuracy') list = [...list].sort((a, b) => (Number.isFinite(testAcc(b)) ? testAcc(b) : -1) - (Number.isFinite(testAcc(a)) ? testAcc(a) : -1));
    if (sortKey === 'execution_time_ms') list = [...list].sort((a, b) => Number(a.metrics?.execution_time_ms ?? Infinity) - Number(b.metrics?.execution_time_ms ?? Infinity));
    if (sortKey === 'name') list = [...list].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return list;
  }, [experiments, familyFilter, search, sortKey]);

  const selectedManifest: any = selectedExp?.manifest || {};
  const effectiveTab = !advanced && inspectorTab === 'manifest' ? 'overview' : inspectorTab;
  const mutedSm: React.CSSProperties = { fontSize: '0.78rem', color: MUTED };

  const compareBestId = compareResult
    ? (compareResult.runs.reduce<ExperimentEntity | null>((b, r) => (!b || testAcc(r) > testAcc(b) ? r : b), null)?.id ?? null)
    : null;

  const verdict = (() => {
    const m = selectedExp?.metrics;
    if (!selectedExp || !m) return null;
    const test = Number(m.test_accuracy); const train = Number(m.train_accuracy);
    if (!Number.isFinite(test)) return null;
    const lines: string[] = [];
    let tone: 'ok' | 'warn' = 'ok';
    const rank = ranked.filter((e) => testAcc(e) > test).length + 1;
    const tiedRuns = ranked.filter((e) => testAcc(e) === test).length;
    if (ranked.length > 1) {
      lines.push(
        rank === 1
          ? tiedRuns > 1
            ? `Tied for best among ${tiedRuns} runs.`
            : 'This is your best run so far.'
          : `Ranked #${rank} of ${ranked.length} runs by test accuracy.`
      );
    }
    if (Number.isFinite(train) && train - test > 15) {
      lines.push(`Train accuracy (${num(train)}%) is much higher than test accuracy, so the model may be memorizing the training data.`);
      tone = 'warn';
    }
    return { tone, head: `Test accuracy ${num(test)}%.`, lines };
  })();

  /* ───────────────────────────── Render ───────────────────────────── */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Header */}
      <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ fontSize: '1.2rem', color: 'var(--color-text-primary)', margin: 0 }}>Runs & Compare</h2>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
            Every model you train is saved here. Reopen a run, compare models on the same data split, and repeat a run to check the result.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {advanced && (
            <span style={{ display: 'inline-flex', alignItems: 'center' }}>
              <button className="btn btn-secondary btn-sm" onClick={handlePreviewSweep} disabled={loading}><Grid size={14} /><span>Preview parameter sweep</span></button>
              <InfoTip tip="sweep" label="Parameter sweep" />
            </span>
          )}
          <button className="btn btn-primary btn-sm" onClick={() => loadExperiments()} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /><span>Refresh runs</span>
          </button>
        </div>
      </div>

      {showGuide && (
        <div className="glass-panel" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Lightbulb size={18} style={{ color: 'var(--color-gold-text)', flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1, fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-text-primary)' }}>How this page works:</strong> click a run to inspect it, tick 2 to 5 runs and press <strong>Compare</strong>, or press <strong>Reproduce</strong> to repeat a run with its saved settings and check that you get the same result. Hover any <HelpCircle size={12} style={{ verticalAlign: 'middle' }} /> icon for a plain-language explanation.
          </div>
          <button className="btn btn-secondary btn-sm" aria-label="Dismiss guide" style={{ padding: '0.2rem' }} onClick={() => setShowGuide(false)}><CloseIcon size={14} /></button>
        </div>
      )}

      {loadError && (
        <Notice tone="warn" action={<button className="btn btn-secondary btn-sm" onClick={() => loadExperiments()} disabled={loading}>Try again</button>}>
          {loadError}
        </Notice>
      )}

      {repro && (
        <ReproducibilityCard repro={repro} onDismiss={() => setRepro(null)} />
      )}

      {sweepResult && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <Notice tone="info" action={<button className="btn btn-secondary btn-sm" onClick={() => setSweepResult(null)}>Dismiss</button>}>
            <strong>Sweep preview:</strong> {sweepResult.total_combinations} combinations would be tested ({SWEEP.qubits.length} qubit counts × {SWEEP.layers.length} layer counts × {SWEEP.ansatz.length} circuit types × {SWEEP.optimizers.length} optimizers). {sweepResult.sweep_summary}
          </Notice>
          <ParameterSweepManager onSweepComplete={() => loadExperiments()} />
        </div>
      )}

      {/* Summary cards */}
      {experiments.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
          <div className="metric-card" style={{ borderLeft: `3px solid ${PRIMARY}` }}>
            <span className="metric-card-label">Saved runs<InfoTip tip="runs" label="Saved runs" /></span>
            <div className="metric-card-value" style={{ fontSize: '1.4rem' }}>{experiments.length}</div>
            <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginTop: '0.4rem' }}>
              {Object.entries(familyCounts).map(([f, c]) => <span key={f} className="tag-chip" style={{ fontSize: '0.75rem' }}>{FAMILY_LABELS[f] || f}: {c}</span>)}
            </div>
          </div>

          <div className="metric-card" style={{ borderLeft: '3px solid var(--color-green-text)' }}>
            <span className="metric-card-label">Best result so far<InfoTip tip="testAcc" label="Test accuracy" /></span>
            {bestRun ? (
              <>
                <div className="metric-card-value" style={{ fontSize: '1.4rem', color: PRIMARY }}>{num(testAcc(bestRun))}%</div>
                <div style={{ ...mutedSm, marginTop: '0.3rem' }}>{bestRun.name} · {FAMILY_LABELS[familyOf(bestRun)] || familyOf(bestRun)}</div>
                <button className="btn btn-secondary btn-sm" style={{ marginTop: '0.4rem', fontSize: '0.75rem' }} onClick={() => openRunDetails(bestRun)}>Open this run</button>
              </>
            ) : <div style={mutedSm}>No finished runs with scores yet.</div>}
          </div>

          <div className="metric-card" style={{ borderLeft: '3px solid var(--color-purple-fill)' }}>
            <span className="metric-card-label">Compare basket<InfoTip tip="compare" label="Compare" /></span>
            <div className="metric-card-value" style={{ fontSize: '1.4rem' }}>{compareIds.length} <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', fontWeight: 500 }}>of {MAX_COMPARE} selected</span></div>
            <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.4rem', flexWrap: 'wrap' }}>
              <button className="btn btn-primary btn-sm" style={{ fontSize: '0.75rem' }} onClick={handleCompareSelected} disabled={compareIds.length < 2}><BarChart2 size={13} /><span>Compare</span></button>
              {compareIds.length > 0 && <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem' }} onClick={() => { setCompareIds([]); setCompareResult(null); }}>Clear</button>}
            </div>
            {compareIds.length < 2 && <div style={{ ...mutedSm, marginTop: '0.35rem' }}>Tick 2 or more runs in the table.</div>}
          </div>
        </div>
      )}

      {/* Comparison */}
      {compareResult && compareResult.runs.length > 0 && (
        <div className="glass-panel" style={{ borderLeft: `4px solid ${PRIMARY}` }}>
          <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
            <div className="panel-title">
              <BarChart2 size={18} style={{ color: PRIMARY }} />
              <span>Side-by-side comparison ({compareResult.runs.length} runs)</span>
              <span className={`tag-chip ${compareResult.same_dataset_split ? 'primary' : ''}`} style={{ fontSize: '0.75rem' }}>
                {compareResult.same_dataset_split ? 'Same data split ✓' : 'Different splits'}
              </span>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => setCompareResult(null)}>Dismiss</button>
          </div>

          {!compareResult.same_dataset_split && (
            <div style={{ marginBottom: '0.75rem' }}>
              <Notice tone="warn">These runs used different data splits, so differences may come from the data and not only from the models.</Notice>
            </div>
          )}

          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Run</th><th>Type</th><th>Data and seed<InfoTip tip="seed" label="Seed" /></th><th>Train acc</th>
                  <th>Test acc</th><th>F1<InfoTip tip="f1" label="F1" /></th><th>Params</th><th>Runtime</th>
                </tr>
              </thead>
              <tbody>
                {compareResult.runs.map((r) => {
                  const isBest = r.id === compareBestId;
                  return (
                    <tr key={r.id} style={{ background: isBest ? 'var(--color-primary-soft)' : 'transparent' }}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{r.name} {isBest && <span className="tag-chip primary" style={{ fontSize: '0.72rem' }}>★ Best</span>}</div>
                        <div style={{ fontSize: '0.75rem', fontFamily: 'var(--font-mono)', color: MUTED }} title={r.id}>{shortId(r.id)}</div>
                      </td>
                      <td><span className="tag-chip" style={{ fontSize: '0.75rem' }}>{FAMILY_LABELS[familyOf(r)] || familyOf(r)}</span></td>
                      <td style={{ fontSize: '0.8rem' }}>{r.dataset_name} (seed {r.split_seed ?? r.random_seed ?? '—'})</td>
                      <td>{num(r.metrics?.train_accuracy)}%</td>
                      <td style={{ minWidth: 110 }}>
                        <div style={{ fontWeight: 700, color: PRIMARY }}>{num(testAcc(r))}%</div>
                        <AccBar value={testAcc(r)} />
                      </td>
                      <td>{f1Percent(r.metrics?.f1_score)}</td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{familyOf(r) === 'classical' ? '—' : r.metrics?.parameter_count ?? '—'}</td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{num(r.metrics?.execution_time_ms, 0)} ms</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ConfigComparisonDiff runs={compareResult.runs} />
        </div>
      )}

      {/* Empty / loading states */}
      {!loading && !loadError && experiments.length === 0 && (
        <div className="glass-panel" style={{ textAlign: 'center', padding: '2.5rem 1rem' }}>
          <Database size={28} style={{ color: MUTED, margin: '0 auto 0.6rem' }} />
          <div style={{ fontWeight: 600, marginBottom: '0.3rem' }}>No runs yet</div>
          <p style={{ ...mutedSm, margin: '0 auto 1rem', maxWidth: 420, lineHeight: 1.5 }}>Train a model in Model Lab and it will be saved here automatically, ready to inspect, compare and reproduce.</p>
          {onNavigateTab && <button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('modellab')}><Cpu size={14} /><span>Go to Model Lab</span><ArrowRight size={14} /></button>}
        </div>
      )}
      {loading && experiments.length === 0 && <div className="glass-panel" style={{ textAlign: 'center', ...mutedSm, padding: '1.5rem' }}>Loading runs…</div>}

      {/* Table + inspector */}
      {experiments.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.5rem', alignItems: 'flex-start' }}>
          {/* Left: runs table */}
          <div className="glass-panel" style={{ flex: '1.25 1 480px', minWidth: 0 }}>
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.6rem' }}>
              <div className="panel-title">
                <Database size={18} style={{ color: PRIMARY }} />
                <span>Saved runs ({visibleRuns.length})</span>
                <InfoTip tip="runs" label="Saved runs" />
              </div>
              <div role="group" aria-label="Filter by model type" style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap', alignItems: 'center' }}>
                {(['all', 'classical', 'qml', 'hybrid'] as const).map((fam) => (
                  <button key={fam} aria-pressed={familyFilter === fam} className={`btn btn-sm ${familyFilter === fam ? 'btn-primary' : 'btn-secondary'}`} style={{ padding: '0.25rem 0.55rem', fontSize: '0.78rem' }} onClick={() => setFamilyFilter(fam)}>
                    {fam === 'all' ? 'All' : FAMILY_LABELS[fam]}
                  </button>
                ))}
                <InfoTip tip="family" label="Model type" />
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.75rem' }}>
              <input type="search" className="form-control" style={{ width: 190, padding: '0.3rem 0.55rem' }} placeholder="Search runs…" aria-label="Search runs" value={search} onChange={(e) => setSearch(e.target.value)} />
              <select className="form-select" style={{ width: 'auto', padding: '0.3rem 0.5rem' }} aria-label="Sort runs" value={sortKey} onChange={(e) => setSortKey(e.target.value as any)}>
                <option value="default">Default order</option>
                <option value="test_accuracy">Best test accuracy first</option>
                <option value="execution_time_ms">Fastest first</option>
                <option value="name">Name A to Z</option>
              </select>
            </div>

            <div style={{ overflow: 'auto', maxHeight: 560, border: '1px solid var(--color-border)', borderRadius: 8 }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 32 }} aria-label="Select for comparison"></th>
                    <th>Run</th>
                    <th>Data</th>
                    <th>Status<InfoTip tip="status" label="Status" /></th>
                    <th>Test acc</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRuns.map((exp) => {
                    const isSelected = selectedExp?.id === exp.id;
                    const isChecked = compareIds.includes(exp.id);
                    return (
                      <tr
                        key={exp.id} tabIndex={0} aria-selected={isSelected}
                        style={{ background: isSelected ? 'var(--color-primary-soft)' : 'transparent', cursor: 'pointer' }}
                        onClick={() => openRunDetails(exp)}
                        onKeyDown={(e) => { if (e.key === 'Enter') openRunDetails(exp); }}
                      >
                        <td onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={isChecked} aria-label={`Select ${exp.name} for comparison`} onChange={() => handleToggleCompare(exp.id)} />
                        </td>
                        <td>
                          <div style={{ fontWeight: 600, color: isSelected ? PRIMARY : 'var(--color-text-primary)' }}>{exp.name}</div>
                          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', marginTop: '0.15rem', flexWrap: 'wrap' }}>
                            <span className="tag-chip" style={{ fontSize: '0.72rem' }}>{FAMILY_LABELS[familyOf(exp)] || familyOf(exp)}</span>
                            <span style={{ fontSize: '0.75rem', color: MUTED, fontFamily: 'var(--font-mono)' }} title={exp.id}>{shortId(exp.id)}</span>
                          </div>
                        </td>
                        <td style={{ fontSize: '0.8rem' }}>
                          <div>{exp.dataset_name}</div>
                          <div style={{ color: MUTED, fontFamily: 'var(--font-mono)' }}>seed {exp.split_seed ?? exp.random_seed ?? '—'}</div>
                        </td>
                        <td><span className={`tag-chip ${exp.status === 'COMPLETED' ? 'primary' : 'purple'}`} style={{ fontSize: '0.75rem' }}>{STATUS_LABELS[exp.status as string] || exp.status}</span></td>
                        <td style={{ minWidth: 90 }}>
                          {exp.metrics ? (<><div style={{ fontWeight: 700, color: PRIMARY }}>{num(testAcc(exp))}%</div><AccBar value={testAcc(exp)} /></>) : '—'}
                        </td>
                        <td onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          <div style={{ display: 'flex', gap: '0.3rem' }}>
                            <button className="btn btn-secondary btn-sm" style={{ padding: '0.25rem 0.45rem' }} onClick={() => handleRerunFromConfig(exp.id)} disabled={rerunning} aria-label={`Reproduce ${exp.name}`} title="Reproduce: repeat this run with its saved settings">
                              <RotateCcw size={13} />
                            </button>
                            <button className="btn btn-secondary btn-sm" style={{ padding: '0.25rem 0.45rem' }} onClick={() => handleDownloadPackage(exp.id)} aria-label={`Download package for ${exp.name}`} title="Download the reproducibility package">
                              <Download size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {visibleRuns.length === 0 && (
                    <tr><td colSpan={6} style={{ textAlign: 'center', padding: '1.5rem', color: MUTED }}>No runs match your search or filter.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Right: inspector */}
          <div className="glass-panel" style={{ flex: '1 1 360px', minWidth: 0, borderLeft: `4px solid ${PRIMARY}` }}>
            {!selectedExp ? (
              <div style={{ padding: '2rem 1rem', textAlign: 'center', ...mutedSm }}>Select a run on the left to see its details.</div>
            ) : (
              <>
                <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div className="panel-title" style={{ minWidth: 0 }}>
                    <FileJson size={18} style={{ color: PRIMARY }} />
                    <span style={{ overflowWrap: 'anywhere' }}>{selectedExp.name}</span>
                  </div>
                  <span className="tag-chip primary" style={{ fontSize: '0.72rem' }} title={selectedExp.id}>{shortId(selectedExp.id)}</span>
                </div>

                <div role="tablist" aria-label="Run details" style={{ display: 'flex', gap: '0.3rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
                  {([
                    { id: 'overview', label: 'Overview' },
                    { id: 'analysis', label: 'Analysis' },
                    { id: 'model', label: 'Model' },
                    ...(advanced ? [{ id: 'manifest', label: 'Run details' }] : []),
                    { id: 'lineage', label: 'History' },
                  ] as { id: string; label: string }[]).map((t) => (
                    <button key={t.id} role="tab" aria-selected={effectiveTab === t.id} className={`btn btn-sm ${effectiveTab === t.id ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '0.78rem', padding: '0.32rem 0.6rem' }} onClick={() => setInspectorTab(t.id as any)}>
                      {t.label}
                    </button>
                  ))}
                </div>

                {detailLoading && <div style={{ ...mutedSm, marginBottom: '0.5rem' }}>Loading details…</div>}

                {/* Overview */}
                {effectiveTab === 'overview' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    {verdict && (
                      <Notice tone={verdict.tone}><strong>{verdict.head}</strong> {verdict.lines.join(' ')}</Notice>
                    )}

                    {selectedExp.metrics ? (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.65rem' }}>
                        <div className="metric-card"><span className="metric-card-label">Test accuracy<InfoTip tip="testAcc" label="Test accuracy" /></span><span className="metric-card-value" style={{ color: PRIMARY }}>{num(selectedExp.metrics.test_accuracy)}%</span></div>
                        <div className="metric-card"><span className="metric-card-label">Train accuracy<InfoTip tip="trainAcc" label="Train accuracy" /></span><span className="metric-card-value">{num(selectedExp.metrics.train_accuracy)}%</span></div>
                        <div className="metric-card"><span className="metric-card-label">Final loss<InfoTip tip="loss" label="Loss" /></span><span className="metric-card-value" style={{ fontSize: '1.1rem' }}>{num(selectedExp.metrics.final_loss, 3)}</span></div>
                        <div className="metric-card"><span className="metric-card-label">F1 score<InfoTip tip="f1" label="F1 score" /></span><span className="metric-card-value" style={{ fontSize: '1.1rem' }}>{f1Percent(selectedExp.metrics.f1_score)}</span></div>
                        <div className="metric-card"><span className="metric-card-label">Runtime<InfoTip tip="runtime" label="Runtime" /></span><span className="metric-card-value" style={{ fontSize: '1.1rem', fontFamily: 'var(--font-mono)' }}>{num(selectedExp.metrics.execution_time_ms, 0)} ms</span></div>
                        <div className="metric-card"><span className="metric-card-label">Parameters<InfoTip tip="params" label="Parameters" /></span><span className="metric-card-value" style={{ fontSize: '1.1rem' }}>{familyOf(selectedExp) === 'classical' ? '—' : selectedExp.metrics.parameter_count ?? '—'}</span></div>
                      </div>
                    ) : <div style={mutedSm}>This run has no results yet.</div>}

                    {selectedExp.training_history && selectedExp.training_history.length > 1 && (
                      <div>
                        <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.4rem', display: 'inline-flex', alignItems: 'center' }}>Saved training curve<InfoTip tip="curve" label="Training curve" /></div>
                        <div style={{ ...mutedSm, marginBottom: '0.3rem' }}>{selectedExp.training_history.length} training steps</div>
                        <TrainingChart logs={selectedExp.training_history} />
                      </div>
                    )}

                    <details open={advanced}>
                      <summary style={{ cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <Terminal size={13} /><span>Execution log</span><InfoTip tip="logs" label="Execution log" />
                      </summary>
                      <div style={{ marginTop: '0.4rem', maxHeight: 160, overflowY: 'auto', background: '#0f172a', color: '#cbd5e1', padding: '0.65rem', borderRadius: 8, fontFamily: 'var(--font-mono)', fontSize: '0.75rem', lineHeight: 1.5 }}>
                        {(selectedExp.logs || []).length > 0 ? (
                          selectedExp.logs!.map((lg, i) => (
                            <div key={i}>
                              <span style={{ color: '#64748b' }}>[{lg.ts?.slice(11, 19) || '--:--:--'}]</span>{' '}
                              <span style={{ color: lg.level === 'ERROR' ? '#f87171' : '#38bdf8' }}>{lg.level}</span>{' '}
                              <span>{lg.message}</span>
                            </div>
                          ))
                        ) : <div>No log lines were recorded for this run.</div>}
                      </div>
                    </details>
                  </div>
                )}

                {/* Analysis (Detailed + Prediction + Trainability) */}
                {effectiveTab === 'analysis' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    <DetailedExperimentAnalysis exp={selectedExp} />
                    <PredictionAnalysisPanel exp={selectedExp} />
                    <QuantumTrainabilityPanel exp={selectedExp} />
                  </div>
                )}

                {/* Model */}
                {effectiveTab === 'model' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                    <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                      <span className="tag-chip primary" style={{ fontSize: '0.75rem' }}>{selectedExp.model_name || selectedExp.model_type}</span>
                      <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{selectedExp.framework || 'qiskit'}</span>
                      {familyOf(selectedExp) !== 'classical' && typeof selectedExp.model_inspection?.parameter_count === 'number' && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{selectedExp.model_inspection.parameter_count} parameters</span>}
                    </div>

                    {selectedExp.model_inspection?.classical_components && selectedExp.model_inspection.classical_components.length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.35rem' }}>Classical layers</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                          {selectedExp.model_inspection.classical_components.map((c, idx) => (
                            <div key={idx} style={{ fontSize: '0.8rem', padding: '0.4rem 0.6rem', background: 'var(--color-surface-soft)', borderRadius: 6, border: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                              <span style={{ fontFamily: 'var(--font-mono)' }}>{c.name}</span><span>{c.type}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {selectedExp.model_inspection?.quantum_components ? (
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '0.82rem', fontWeight: 600 }}>Quantum circuit</span>
                          {selectedExp.model_inspection.quantum_components.circuit_qasm && onSendCircuitToExecution && (
                            <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem' }} onClick={() => onSendCircuitToExecution(selectedExp.model_inspection!.quantum_components!.circuit_qasm!)}>
                              <Server size={12} /><span>Run on quantum service</span>
                            </button>
                          )}
                        </div>
                        {selectedExp.model_inspection.quantum_components.circuit_ascii && (
                          <pre className="circuit-preview-box" style={{ fontSize: '0.78rem', padding: '0.7rem', margin: 0, overflowX: 'auto' }}>{selectedExp.model_inspection.quantum_components.circuit_ascii}</pre>
                        )}
                      </div>
                    ) : (
                      <div>
                        <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.35rem' }}>Saved settings</div>
                        {Object.keys(selectedExp.config || {}).length > 0 ? (
                          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                            {Object.entries(selectedExp.config || {}).map(([k, v]) => <span key={k} className="tag-chip" style={{ fontSize: '0.75rem' }}>{k}: {String(v)}</span>)}
                          </div>
                        ) : <div style={mutedSm}>No settings were saved for this run. It has no quantum circuit.</div>}
                      </div>
                    )}
                  </div>
                )}

                {/* Manifest (advanced) */}
                {effectiveTab === 'manifest' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.5rem', fontSize: '0.78rem' }}>
                      <div className="metric-card" style={{ padding: '0.65rem' }}><span className="metric-card-label">Manifest fingerprint<InfoTip tip="manifestHash" label="Manifest fingerprint" /></span><span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, overflowWrap: 'anywhere' }}>{selectedManifest.manifest_hash || '—'}</span></div>
                      <div className="metric-card" style={{ padding: '0.65rem' }}><span className="metric-card-label">Data fingerprint<InfoTip tip="dataHash" label="Data fingerprint" /></span><span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, overflowWrap: 'anywhere' }}>{selectedManifest.dataset?.data_hash || '—'}</span></div>
                      <div className="metric-card" style={{ padding: '0.65rem' }}><span className="metric-card-label">Split seed<InfoTip tip="seed" label="Split seed" /></span><span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{selectedManifest.split?.split_seed ?? selectedExp.split_seed ?? 42}</span></div>
                      <div className="metric-card" style={{ padding: '0.65rem' }}><span className="metric-card-label">Code version<InfoTip tip="code" label="Code version" /></span><span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, overflowWrap: 'anywhere' }}>{selectedManifest.code?.sdk_version || '1.0.0'} ({selectedManifest.code?.code_hash || 'local'})</span></div>
                    </div>
                    <div style={{ ...mutedSm, display: 'flex', alignItems: 'center' }}>The manifest is the full record of this run.<InfoTip tip="manifest" label="Manifest" /></div>
                    <details>
                      <summary style={{ cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600 }}>Show raw manifest (JSON)</summary>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '0.4rem 0' }}>
                        <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem' }} onClick={() => copyManifest(selectedManifest)}><Copy size={12} /><span>Copy JSON</span></button>
                      </div>
                      <pre style={{ maxHeight: 240, overflow: 'auto', margin: 0, padding: '0.75rem', background: '#0f172a', color: '#e2e8f0', borderRadius: 8, fontSize: '0.75rem', fontFamily: 'var(--font-mono)' }}>{JSON.stringify(selectedManifest, null, 2)}</pre>
                    </details>
                  </div>
                )}

                {/* History / lineage */}
                {effectiveTab === 'lineage' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                    <div style={{ ...mutedSm, display: 'flex', alignItems: 'center', lineHeight: 1.5 }}>
                      Where this run came from: dataset, saved split, the run itself, and any repeats.<InfoTip tip="lineage" label="History" />
                    </div>

                    {lineage && lineage.nodes.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch' }}>
                        {lineage.nodes.map((node, idx) => (
                          <React.Fragment key={`${node.type}:${node.id}`}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.7rem', borderRadius: 8, background: 'var(--color-surface-soft)', border: '1px solid var(--color-border)', fontSize: '0.8rem', flexWrap: 'wrap' }}>
                              <span className="tag-chip primary" style={{ fontSize: '0.72rem', textTransform: 'capitalize' }}>{node.type}</span>
                              <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{node.label}</span>
                              <span style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: MUTED }} title={node.id}>{shortId(node.id)}</span>
                            </div>
                            {idx < lineage.nodes.length - 1 && <div aria-hidden="true" style={{ textAlign: 'center', color: MUTED, lineHeight: 1.1 }}>↓</div>}
                          </React.Fragment>
                        ))}
                      </div>
                    ) : (
                      <div style={{ ...mutedSm, lineHeight: 1.5 }}>
                        Dataset <strong>{selectedExp.dataset_name}</strong> ({selectedExp.dataset_version_id || 'default'}) → Run <strong>{selectedExp.id}</strong>
                      </div>
                    )}

                    {selectedExp.rerun_of_run_id && (
                      <div className="tag-chip purple" style={{ alignSelf: 'flex-start' }}>
                        <GitBranch size={12} /><span>Repeat of run {selectedExp.rerun_of_run_id}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Actions */}
                <div style={{ marginTop: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <button className="btn btn-primary" style={{ flex: 1 }} onClick={() => handleRerunFromConfig(selectedExp.id)} disabled={rerunning || loading}>
                      <RotateCcw size={14} className={rerunning ? 'animate-spin' : ''} />
                      <span>{rerunning ? 'Reproducing…' : 'Reproduce this run'}</span>
                    </button>
                    <InfoTip tip="reproduce" label="Reproduce" />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <button className="btn btn-secondary" style={{ flex: 1 }} onClick={() => handleDownloadPackage(selectedExp.id)}>
                      <Download size={14} /><span>Download reproducibility package</span>
                    </button>
                    <InfoTip tip="package" label="Reproducibility package" />
                  </div>
                  {selectedExp.status === 'CONFIGURED' && (
                    <button className="btn btn-secondary" onClick={() => handleRunExp(selectedExp.id)} disabled={loading}>
                      <Play size={14} /><span>Execute this saved run</span>
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Next steps */}
      {experiments.length > 0 && onNavigateTab && (
        <div className="workflow-next-steps-card glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', padding: '1rem 1.25rem' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 600 }}>What next?</h4>
            <p style={{ margin: '0.2rem 0 0', ...mutedSm }}>Train another model to beat your best result, or check whether your quantum circuit can be trained as it gets bigger.</p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('barrenplateau')}>Analyze trainability</button>
            <button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('modellab')}><Cpu size={14} /><span>Train another model</span><ArrowRight size={14} /></button>
          </div>
        </div>
      )}
    </div>
  );
};