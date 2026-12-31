import React, { useState, useEffect, useMemo, useRef } from 'react';
import { api } from '../services/api';
import {
  DatasetResponse,
  ModelConfig,
  TrainingProgress,
  TabType,
  TrainingStatsState,
  ExperimentEntity,
  ModelInspection,
} from '../types';
import {
  Cpu, Play, Sliders, RefreshCw, ArrowRight, TrendingDown, Grid, Layers, Terminal, Server,
  Sparkles, CheckCircle2, CheckCircle, AlertTriangle, HelpCircle, Info, Lightbulb, Database,
} from 'lucide-react';
import { DatasetRequiredBanner } from './DatasetRequiredBanner';
import { CircuitViewer } from './CircuitViewer';
import { ModelDiagram } from './ModelDiagram';
import { useToast } from '../context/ToastContext';

interface ModelLabProps {
  dataset: DatasetResponse | null;
  /** Encoding chosen in Data Lab (pass `dataConfig.encoding` from the parent). */
  dataEncoding?: string;
  onQuickLoadDataset?: () => void;
  onNavigateTab?: (tab: TabType) => void;
  onTrainingFinished?: (stats: TrainingStatsState) => void;
  onOpenSdk?: () => void;
  onSendCircuitToExecution?: (qasm: string) => void;
  onAnalyzeTrainability?: (target: { modelType: string; ansatz?: string; nQubits: number; reps?: number; entanglement?: string }) => void;
  advanced?: boolean;
  tunedConfig?: any;
  onTunedApplied?: () => void;
}

/* ───────────────────────────── Content ───────────────────────────── */

const PI = Math.PI;
const MAX_QUBITS = 6;
const MAX_QKE_QUBITS = 8;

type ModelId = 'classical' | 'qke' | 'vqc' | 'hybrid';

const MODEL_INFO: Record<ModelId, { label: string; short: string; plain: string; goodFor: string; watchOut: string; level: string }> = {
  classical: {
    label: 'Classical', short: 'Standard machine learning',
    plain: 'A well-established model such as an SVM or Random Forest that runs on a normal computer. It is the baseline every quantum model should be compared against.',
    goodFor: 'A fair baseline and fast answers.',
    watchOut: 'It is not quantum. It shows what you can reach without a quantum circuit.',
    level: 'Beginner',
  },
  qke: {
    label: 'Quantum Kernel (QSVC)', short: 'Quantum similarity + SVM',
    plain: 'A support vector machine where the similarity between two data points is measured by a quantum circuit.',
    goodFor: 'Small datasets with curved class boundaries.',
    watchOut: 'It compares every pair of samples, so it slows down quickly as the dataset grows.',
    level: 'Intermediate',
  },
  vqc: {
    label: 'Quantum Classifier (VQC)', short: 'Trainable quantum circuit',
    plain: 'A quantum circuit with adjustable angles (parameters). An optimizer tunes them until the circuit separates the classes.',
    goodFor: 'Learning how trainable quantum circuits behave.',
    watchOut: 'Training can get stuck, and results change with the number of layers and iterations.',
    level: 'Intermediate',
  },
  hybrid: {
    label: 'Hybrid Quantum + Neural Net', short: 'PyTorch network with a quantum layer',
    plain: 'A small neural network with a quantum layer inside it. Both parts are trained together.',
    goodFor: 'Combining classical layers with a trainable quantum circuit.',
    watchOut: 'The slowest option, because the quantum layer needs many extra circuit runs to compute its gradients.',
    level: 'Advanced',
  },
};

const HYBRID_ENCODINGS: Record<string, { label: string; help: string }> = {
  angle: { label: 'Angle (Ry)', help: 'Each value tilts a qubit by an angle. The simplest and most common choice.' },
  angle_rx: { label: 'Angle (Rx)', help: 'The same idea, rotating around a different axis.' },
  angle_rz: { label: 'Angle (H + Rz)', help: 'Puts qubits in an even mix first, then stores the values as phases.' },
  zz_feature_map: { label: 'ZZ Entangled', help: 'Rotates qubits and links pairs so features can interact. Slower but more expressive.' },
};

const FEATURE_MAPS: Record<string, string> = {
  ZZFeatureMap: 'Links pairs of qubits so features can interact. Good for curved class boundaries.',
  ZFeatureMap: 'Rotates each qubit on its own. A fast baseline.',
  PauliFeatureMap: 'A more flexible version with richer interactions and larger circuits.',
};
const ANSATZ_HELP: Record<string, string> = {
  RealAmplitudes: 'Simple rotations plus entangling gates. A good default.',
  EfficientSU2: 'More rotation types, so more adjustable parameters and slower training.',
  TwoLocal: 'A customizable pattern of rotations and entangling gates.',
};
const ENTANGLEMENT_HELP: Record<string, string> = {
  linear: 'Each qubit links to its neighbour. The cheapest option.',
  full: 'Every qubit links to every other qubit. Most expressive, most gates.',
  circular: 'Like linear, plus one link that closes the loop.',
};
const OPTIMIZER_HELP: Record<string, string> = {
  SPSA: 'The ModelLab simulator currently trains VQCs with SPSA.',
};
const ESTIMATOR_HELP: Record<string, string> = {
  svm_rbf: 'Draws a smooth, curved boundary. Strong on small datasets.',
  random_forest: 'Many decision trees vote on the answer. Robust and needs little tuning.',
  logistic_regression: 'Draws a straight boundary. Simple and fast.',
  gradient_boosting: 'Builds trees one after another, each fixing the mistakes of the last.',
  mlp: 'A small classical neural network.',
  knn: 'Classifies a point by looking at its 5 closest neighbours.',
};

// Encodings that Data Lab offers, so we can name them in the "carried over" note
const DATALAB_ENC_LABELS: Record<string, string> = {
  angle: 'Angle (Ry)', angle_rx: 'Angle (Rx)', angle_rz: 'Angle (Rz on |+⟩)', phase: 'Phase', amplitude: 'Amplitude',
  dense: 'Dense Angle', basis: 'Basis', zz_feature_map: 'ZZ Feature Map', z_feature_map: 'Z Feature Map',
  pauli_feature_map: 'Pauli Feature Map', iqp: 'IQP Feature Map', hamiltonian: 'Hamiltonian Evolution',
};
const FEATURE_MAP_FROM_ENC: Record<string, string> = {
  zz_feature_map: 'ZZFeatureMap', z_feature_map: 'ZFeatureMap', pauli_feature_map: 'PauliFeatureMap',
};
const NORM_LABELS: Record<string, string> = {
  minmax: 'Min-Max [0, π]', minmax_1: 'Min-Max [0, 1]', minmax_symmetric: 'Min-Max [-1, 1]',
  zscore: 'Z-Score', norm2: 'L2 Unit Norm', none: 'Raw (unscaled)',
};

const PRESETS: Record<string, { label: string; hint: string; values: Partial<ModelConfig> }> = {
  quick: { label: 'Quick demo', hint: 'Fastest. Good for a first look.', values: { reps: 1, max_iter: 15, learning_rate: 0.06, hidden_dim: 8 } },
  balanced: { label: 'Balanced', hint: 'A sensible mix of speed and accuracy.', values: { reps: 2, max_iter: 25, learning_rate: 0.04, hidden_dim: 8 } },
  accurate: { label: 'Max accuracy', hint: 'Slowest. More layers and more training rounds.', values: { reps: 3, max_iter: 45, learning_rate: 0.03, hidden_dim: 16 } },
};

const TIPS: Record<string, string> = {
  mode: 'Beginner shows the essentials and uses presets. Advanced shows every setting.',
  model: 'Pick which kind of model to train. Compare a classical baseline with quantum models on the same data.',
  preset: 'A preset sets the number of layers, training rounds and learning speed in one click.',
  speed: 'A rough guide based on your settings. Real time depends on your machine and backend.',
  estimator: 'The classical algorithm to use. It is trained on the same saved train/test split as the quantum models.',
  adapter: 'Which software library runs the quantum circuit. Results should be similar; Qiskit is the default.',
  encoding: 'How your numbers are loaded into the quantum layer. You can pick it in Data Lab and it carries over here.',
  featureMap: 'The circuit that turns each data point into a quantum state before the model compares or classifies it.',
  hiddenDim: 'The width of the classical layer before the quantum layer. Larger can learn more but trains slower.',
  qubits: 'How many qubits the quantum layer uses. More qubits means a bigger circuit and much slower simulation.',
  ansatz: 'The adjustable part of the circuit whose angles get trained.',
  entanglement: 'Which qubits are linked to each other. More links give more power and more gates.',
  optimizer: 'The method that adjusts the circuit angles to reduce the error.',
  epochs: 'How many times the model goes through the training data (or how many optimizer steps it takes). More can improve results but takes longer.',
  lr: 'How big each training step is. Too high can overshoot; too low learns slowly.',
  reps: 'How many times the circuit pattern repeats. More layers add power but also training time and overfitting risk.',
  accuracy: 'The share of samples classified correctly. Test accuracy is measured on data the model never trained on.',
  loss: 'A score for how wrong the model is during training. Lower is better.',
  f1: 'Combines precision and recall into one number between 0 and 100. It is more informative than accuracy when classes are unbalanced.',
  params: 'The number of adjustable numbers inside the model.',
  depth: 'How many sequential layers of gates the circuit has. Deeper circuits take longer and are noisier on real hardware.',
  gates: 'The total number of operations in the circuit. CX gates link two qubits and are the most expensive.',
  theta: 'The adjustable angles that training changes.',
  suite: 'Trains several models one after another on the exact same split so the results are directly comparable.',
  split: 'The same saved train/test split is used for every model, so differences come from the model and not from luck.',
  results: 'Every run from this visit. Click a row to look at it again. Click Test acc, Params or Time to sort.',
};

/* ───────────────────────────── Helpers ───────────────────────────── */

const num = (v: any, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? String(+v.toFixed(d)) : '—');
const f1Percent = (v: unknown) => {
  if (v === null || v === undefined || v === '') return '—';
  const score = Number(v);
  return Number.isFinite(score) ? `${num(score * 100)}%` : '—';
};

const mapHybridEncoding = (enc: string): { id: string; exact: boolean } => {
  if (HYBRID_ENCODINGS[enc]) return { id: enc, exact: true };
  if (enc === 'phase') return { id: 'angle_rz', exact: false };
  return { id: 'angle', exact: false };
};

const estimateSpeed = (model: ModelId, c: ModelConfig, nTrain: number, qubits: number): 'Fast' | 'Medium' | 'Slow' => {
  if (model === 'classical') return 'Fast';
  if (model === 'qke') return nTrain < 100 && qubits <= 4 ? 'Fast' : nTrain < 200 && qubits <= 5 ? 'Medium' : 'Slow';
  if (model === 'vqc') { const s = c.max_iter * c.reps * qubits; return s < 120 ? 'Fast' : s < 400 ? 'Medium' : 'Slow'; }
  const s = c.max_iter * c.reps * qubits * (1 + (c.hidden_dim ?? 8) / 16);
  return s < 100 ? 'Fast' : s < 300 ? 'Medium' : 'Slow';
};

type SessionRun = { key: string; run: ExperimentEntity; sig: string; at: number };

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
        style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'help', display: 'inline-flex', color: 'var(--color-text-muted)' }}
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

const FieldLabel: React.FC<{ tip?: string; children: React.ReactNode; right?: React.ReactNode }> = ({ tip, children, right }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem', gap: '0.5rem' }}>
    <div style={{ display: 'flex', alignItems: 'center' }}>
      <label className="form-label" style={{ margin: 0 }}>{children}</label>
      {tip && <InfoTip tip={tip} label={typeof children === 'string' ? children : undefined} />}
    </div>
    {right}
  </div>
);

const SliderLabel: React.FC<{ tip: string; title: string; value: React.ReactNode }> = ({ tip, title, value }) => (
  <div className="slider-label-row">
    <span style={{ display: 'inline-flex', alignItems: 'center' }}>{title}<InfoTip tip={tip} label={title} /></span>
    <span className="slider-val-badge">{value}</span>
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

const ACC_COLOR = 'var(--primary, var(--color-primary))';
const LOSS_COLOR = 'var(--coral, var(--color-gold-text))';

const TrainingChart: React.FC<{ logs: TrainingProgress[] }> = ({ logs }) => {
  const [hover, setHover] = useState<number | null>(null);
  const W = 520; const H = 260; const L = 44; const R = 48; const T = 14; const B = 38;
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
        <span style={{ color: ACC_COLOR, display: 'inline-flex', alignItems: 'center' }}>
          <svg width="22" height="8" aria-hidden="true"><line x1="0" y1="4" x2="22" y2="4" stroke={ACC_COLOR} strokeWidth="2.5" /></svg>&nbsp;Accuracy (%)<InfoTip tip="accuracy" label="Accuracy" />
        </span>
        <span style={{ color: LOSS_COLOR, display: 'inline-flex', alignItems: 'center' }}>
          <svg width="22" height="8" aria-hidden="true"><line x1="0" y1="4" x2="22" y2="4" stroke={LOSS_COLOR} strokeWidth="2.5" strokeDasharray="4 3" /></svg>&nbsp;Loss<InfoTip tip="loss" label="Loss" />
        </span>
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
        {xTicks.map((i) => (
          <text key={i} x={xs(i)} y={H - B + 16} textAnchor="middle" fontSize="10" fill="var(--color-text-secondary)">{epochOf(i)}</text>
        ))}
        <text x={(L + W - R) / 2} y={H - 4} textAnchor="middle" fontSize="11" fill="var(--color-text-secondary)">Training step</text>
        <text x={10} y={(T + H - B) / 2} textAnchor="middle" fontSize="11" fill={ACC_COLOR} transform={`rotate(-90 10 ${(T + H - B) / 2})`}>Accuracy (%)</text>
        <text x={W - 8} y={(T + H - B) / 2} textAnchor="middle" fontSize="11" fill={LOSS_COLOR} transform={`rotate(90 ${W - 8} ${(T + H - B) / 2})`}>Loss</text>
        <path d={path((i) => ay(acc(i)))} fill="none" stroke={ACC_COLOR} strokeWidth="2.5" />
        <path d={path((i) => ly(loss(i)))} fill="none" stroke={LOSS_COLOR} strokeWidth="2.5" strokeDasharray="4 3" />
        {hover !== null && (
          <g>
            <line x1={xs(hover)} y1={T} x2={xs(hover)} y2={H - B} stroke="var(--color-border-strong)" />
            <circle cx={xs(hover)} cy={ay(acc(hover))} r="4" fill={ACC_COLOR} />
            <circle cx={xs(hover)} cy={ly(loss(hover))} r="4" fill={LOSS_COLOR} />
          </g>
        )}
      </svg>
    </div>
  );
};

/* ───────────────────────────── Component ───────────────────────────── */

export const ModelLab: React.FC<ModelLabProps> = ({
  dataset,
  dataEncoding,
  onQuickLoadDataset,
  onNavigateTab,
  onTrainingFinished,
  onOpenSdk,
  onSendCircuitToExecution,
  onAnalyzeTrainability,
  advanced = false,
  tunedConfig,
  onTunedApplied,
}) => {
  const { showToast } = useToast();
  const [modelType, setModelType] = useState<ModelId>('hybrid');
  const [config, setConfig] = useState<ModelConfig>({
    model_type: 'hybrid',
    ansatz: 'RealAmplitudes',
    feature_map: 'ZZFeatureMap',
    reps: 2,
    entanglement: 'linear',
    optimizer: 'SPSA',
    max_iter: 25,
    learning_rate: 0.04,
    classical_estimator: 'svm_rbf',
    hidden_dim: 8,
    n_qubits: 2,
    encoding: 'angle',
    framework_adapter: 'qiskit',
  });

  const [frameworks, setFrameworks] = useState<Record<string, boolean>>({});
  const [classicalPresets, setClassicalPresets] = useState<{ id: string; label: string }[]>([
    { id: 'svm_rbf', label: 'SVC (RBF Kernel)' },
    { id: 'random_forest', label: 'Random Forest (100 trees)' },
    { id: 'logistic_regression', label: 'Logistic Regression' },
    { id: 'gradient_boosting', label: 'Gradient Boosting' },
    { id: 'mlp', label: 'Classical MLP (64, 32)' },
    { id: 'knn', label: 'K-Nearest Neighbors (k=5)' },
  ]);

  const [trainingLogs, setTrainingLogs] = useState<TrainingProgress[]>([]);
  const [isTraining, setIsTraining] = useState<boolean>(false);
  const [suiteLoading, setSuiteLoading] = useState<boolean>(false);
  const [elapsed, setElapsed] = useState<number>(0);
  const [latestRun, setLatestRun] = useState<ExperimentEntity | null>(null);
  const [runs, setRuns] = useState<SessionRun[]>([]);
  const [sortKey, setSortKey] = useState<'test_accuracy' | 'parameter_count' | 'execution_time_ms'>('test_accuracy');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [inspection, setInspection] = useState<ModelInspection | null>(null);
  const [inspectLoading, setInspectLoading] = useState<boolean>(false);
  const [inspectError, setInspectError] = useState<boolean>(false);
  const [encodingNote, setEncodingNote] = useState<string | null>(null);
  const [suiteSel, setSuiteSel] = useState<{ classical: string[]; qml: string[]; hybrid: boolean }>({
    classical: ['svm_rbf', 'random_forest', 'logistic_regression'],
    qml: ['vqc', 'qke'],
    hybrid: true,
  });

  const tokenRef = useRef<number>(0);
  const lastSyncedEnc = useRef<string | undefined>(undefined);

  /* ── Derived data (safe when dataset is null) ── */
  const trainX = dataset?.train_X || [];
  const nTrain = trainX.length;
  const nTest = dataset?.test_X?.length || 0;
  const featureCount = dataset?.feature_names?.length || trainX[0]?.length || 0;
  const dataSig = `${dataset?.dataset_version_id ?? ''}|${dataset?.data_hash ?? ''}|${nTrain}|${trainX[0]?.[0] ?? ''}`;
  const splitSeed = dataset?.split_config?.split_seed ?? 42;

  const trainRange = useMemo(() => {
    let min = Infinity; let max = -Infinity;
    for (const r of trainX) for (const v of r) { if (v < min) min = v; if (v > max) max = v; }
    return nTrain ? { min, max } : null;
  }, [dataset?.train_X]);

  const chance = useMemo(() => {
    const ty = dataset?.test_y || [];
    if (!ty.length) return null;
    const counts: Record<string, number> = {};
    ty.forEach((v: any) => { counts[String(v)] = (counts[String(v)] || 0) + 1; });
    return (Math.max(...Object.values(counts)) / ty.length) * 100;
  }, [dataset?.test_y]);

  const minClassRatio = useMemo(() => {
    const ty = dataset?.train_y || [];
    if (!ty.length) return 1;
    const counts: Record<string, number> = {};
    ty.forEach((v: any) => { counts[String(v)] = (counts[String(v)] || 0) + 1; });
    return Math.min(...Object.values(counts)) / ty.length;
  }, [dataset?.train_y]);

  const hybridQubits = Math.min(MAX_QUBITS, Math.max(1, config.n_qubits ?? 2));
  const modelQubitLimit = modelType === 'qke' ? MAX_QKE_QUBITS : MAX_QUBITS;
  const effectiveQubits = modelType === 'hybrid'
    ? hybridQubits
    : modelType === 'classical'
      ? 0
      : Math.min(modelQubitLimit, Math.max(1, featureCount));
  const speed = estimateSpeed(modelType, config, nTrain, effectiveQubits);
  const activePreset = Object.entries(PRESETS).find(([, p]) => Object.entries(p.values).every(([k, v]) => (config as any)[k] === v))?.[0];

  /* ── Effects ── */
  useEffect(() => {
    api.getFrameworks().then((res) => {
      if (res.frameworks) setFrameworks(res.frameworks);
      if (res.classical_presets?.length) setClassicalPresets(res.classical_presets);
    }).catch(() => {});
  }, []);

  // Carry the encoding chosen in Data Lab into this page
  useEffect(() => {
    if (!dataEncoding || lastSyncedEnc.current === dataEncoding) return;
    lastSyncedEnc.current = dataEncoding;
    const hy = mapHybridEncoding(dataEncoding);
    const fm = FEATURE_MAP_FROM_ENC[dataEncoding];
    setConfig((prev) => ({ ...prev, encoding: hy.id, ...(fm ? { feature_map: fm as any } : {}) }));
    const dl = DATALAB_ENC_LABELS[dataEncoding] || dataEncoding;
    setEncodingNote(
      hy.exact
        ? `You chose "${dl}" in Data Lab. It is applied to the hybrid model${fm ? ' and the quantum feature map' : ''}.`
        : `You chose "${dl}" in Data Lab. The hybrid model only supports Angle and ZZ encodings, so it uses "${HYBRID_ENCODINGS[hy.id].label}"${fm ? `. VQC and QSVC use ${fm}` : ''}.`,
    );
  }, [dataEncoding]);

  useEffect(() => {
    if (!tunedConfig) return;
    setConfig((prev) => ({ ...prev, ...tunedConfig }));
    setModelType(tunedConfig.model_type);
    onTunedApplied?.();
  }, [tunedConfig]);

  // Live architecture preview (debounced, ignores stale answers)
  const inspectPayload: Parameters<typeof api.inspectModelArchitecture>[0] = {
    model_family: modelType === 'classical' ? 'classical' : modelType === 'hybrid' ? 'hybrid' : 'qml',
    model_key: modelType === 'classical' ? (config.classical_estimator || 'svm_rbf') : modelType === 'hybrid' ? 'hybrid_qnn' : modelType,
    input_dim: featureCount || 2,
    hidden_dim: config.hidden_dim ?? 8,
    n_qubits: modelType === 'classical' ? Math.min(MAX_QUBITS, config.n_qubits ?? 2) : effectiveQubits,
    n_layers: config.reps,
    encoding: config.encoding || 'angle',
    ansatz: config.ansatz,
    entanglement: config.entanglement,
    feature_map: config.feature_map,
    framework_adapter: config.framework_adapter || 'qiskit',
  };
  const inspectKey = JSON.stringify(inspectPayload);
  useEffect(() => {
    if (!dataset) return;
    let cancelled = false;
    setInspectLoading(true);
    setInspectError(false);
    const t = setTimeout(() => {
      api.inspectModelArchitecture(inspectPayload)
        .then((r) => { if (!cancelled) { setInspection(r); setInspectLoading(false); } })
        .catch(() => { if (!cancelled) { setInspectError(true); setInspectLoading(false); } });
    }, 400);
    return () => { cancelled = true; clearTimeout(t); };
  }, [inspectKey, !!dataset]);

  // Elapsed-time counter while something is running
  useEffect(() => {
    if (!isTraining && !suiteLoading) { setElapsed(0); return; }
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [isTraining, suiteLoading]);

  /* ── Actions ── */
  const focusRun = (run: ExperimentEntity) => {
    setLatestRun(run);
    setTrainingLogs(run.training_history || []);
    if (run.model_inspection) setInspection(run.model_inspection);
  };

  const registerRuns = (list: ExperimentEntity[]) => {
    const at = Date.now();
    setRuns((prev) => [
      ...list.map((run, i) => ({ key: `${run.id ?? run.run_id ?? run.name}-${at}-${i}`, run, sig: dataSig, at })),
      ...prev,
    ].slice(0, 40));
  };

  const applyPreset = (id: string) => setConfig((prev) => ({ ...prev, ...PRESETS[id].values }));

  const stopWaiting = () => {
    tokenRef.current += 1;
    setIsTraining(false);
    setSuiteLoading(false);
    showToast('Stopped waiting. The server may still finish this run; if it does, it will appear in Runs & Lineage.', 'info', 'Stopped');
  };

  const handleTrainSingleModel = async () => {
    if (!dataset?.train_X || dataset.train_X.length === 0) return;
    const token = ++tokenRef.current;
    setIsTraining(true);
    setTrainingLogs([]);

    try {
      let run: ExperimentEntity;
      if (modelType === 'hybrid') {
        showToast('Training the hybrid quantum + neural network. This can take a while.', 'info', 'Hybrid model');
        run = await api.trainHybridModel({
          dataset_version_id: dataset.dataset_version_id,
          X_train: dataset.train_X,
          y_train: dataset.train_y,
          X_test: dataset.test_X,
          y_test: dataset.test_y,
          dataset_name: dataset.name || 'Workspace Split',
          n_qubits: hybridQubits,
          n_layers: config.reps,
          hidden_dim: config.hidden_dim ?? 8,
          encoding: config.encoding || 'angle',
          ansatz: config.ansatz,
          entanglement: config.entanglement,
          framework_adapter: config.framework_adapter || 'qiskit',
          epochs: config.max_iter,
          learning_rate: config.learning_rate,
          random_seed: splitSeed,
        });
      } else {
        const fam = modelType === 'classical' ? 'classical' : 'qml';
        const key = modelType === 'classical' ? (config.classical_estimator || 'svm_rbf') : modelType;
        showToast(`Running ${key.toUpperCase()} on the saved split…`, 'info', fam === 'classical' ? 'Classical baseline' : 'Quantum simulator');
        run = await api.executeRun({
          dataset_version_id: dataset.dataset_version_id,
          X_train: dataset.train_X,
          y_train: dataset.train_y,
          X_test: dataset.test_X,
          y_test: dataset.test_y,
          dataset_name: dataset.name || 'Workspace Split',
          model_family: fam,
          model_key: key,
          config: {
            feature_map: config.feature_map,
            ansatz: config.ansatz,
            entanglement: config.entanglement,
            optimizer: config.optimizer,
            reps: config.reps,
            max_iter: config.max_iter,
            framework_adapter: config.framework_adapter || 'qiskit',
            random_seed: splitSeed,
            learning_rate: config.learning_rate,
            ...({ shots: (config as any).shots }),
          },
        });
      }
      if (tokenRef.current !== token) return; // user stopped waiting

      registerRuns([run]);
      focusRun(run);
      const stats = {
        trainAcc: run.metrics?.train_accuracy ?? 0,
        testAcc: run.metrics?.test_accuracy ?? 0,
        loss: run.metrics?.final_loss ?? 0,
        runId: run.run_id || run.id,
      };
      onTrainingFinished?.({
        trainAcc: stats.trainAcc,
        testAcc: stats.testAcc,
        loss: stats.loss,
        modelType: run.model_name || modelType.toUpperCase(),
        epochs: config.max_iter,
        timestamp: Date.now(),
      });
      showToast(`${run.model_name} finished with ${stats.testAcc}% test accuracy. Saved as ${stats.runId}.`, 'success', 'Run saved');
    } catch (err: any) {
      if (tokenRef.current === token) showToast(err.message || 'Training failed. Check your settings and try again.', 'error', 'Training failed');
    } finally {
      if (tokenRef.current === token) setIsTraining(false);
    }
  };

  const suiteCount = suiteSel.classical.length + suiteSel.qml.length + (suiteSel.hybrid ? 1 : 0);

  const handleRunComparisonSuite = async () => {
    if (!dataset?.train_X || dataset.train_X.length === 0) return;
    if (suiteCount === 0) { showToast('Pick at least one model to compare.', 'info', 'Nothing selected'); return; }
    const token = ++tokenRef.current;
    setSuiteLoading(true);
    showToast(`Training ${suiteCount} models on the same saved split…`, 'info', 'Comparing models');
    try {
      const res = await api.runCompareSuite({
        dataset_version_id: dataset.dataset_version_id,
        X_train: dataset.train_X,
        y_train: dataset.train_y,
        X_test: dataset.test_X,
        y_test: dataset.test_y,
        dataset_name: dataset.name || 'Workspace Split',
        classical_models: suiteSel.classical,
        qml_models: suiteSel.qml,
        include_hybrid: suiteSel.hybrid,
        n_qubits: Math.min(config.n_qubits ?? 2, featureCount || 2),
        reps: config.reps,
        ansatz: config.ansatz,
        feature_map: config.feature_map,
        random_seed: splitSeed,
      });
      if (tokenRef.current !== token) return;
      const list: ExperimentEntity[] = res.runs || [];
      registerRuns(list);
      if (list.length) focusRun(list[list.length - 1]);
      showToast(`Finished ${list.length} runs on split seed ${res.split_seed}.`, 'success', 'Comparison ready');
    } catch (err: any) {
      if (tokenRef.current === token) showToast(err.message || 'The comparison failed. Try fewer models.', 'error', 'Comparison failed');
    } finally {
      if (tokenRef.current === token) setSuiteLoading(false);
    }
  };

  const toggleSuite = (group: 'classical' | 'qml', id: string) =>
    setSuiteSel((s) => ({ ...s, [group]: s[group].includes(id) ? s[group].filter((x) => x !== id) : [...s[group], id] }));

  const toggleSort = (k: typeof sortKey) => {
    if (sortKey === k) setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    else { setSortKey(k); setSortDir('desc'); }
  };

  const sortedRuns = [...runs].sort((a, b) => {
    const av = Number((a.run.metrics as any)?.[sortKey]); const bv = Number((b.run.metrics as any)?.[sortKey]);
    const x = Number.isFinite(av) ? av : -Infinity; const y = Number.isFinite(bv) ? bv : -Infinity;
    return sortDir === 'desc' ? y - x : x - y;
  });
  const bestKey = (() => {
    let best: SessionRun | null = null;
    runs.filter((r) => r.sig === dataSig).forEach((r) => {
      const t = Number(r.run.metrics?.test_accuracy);
      if (Number.isFinite(t) && (!best || t > Number(best.run.metrics?.test_accuracy))) best = r;
    });
    return (best as SessionRun | null)?.key ?? null;
  })();

  /* ── Early return when there is no data ── */
  if (!dataset?.train_X || dataset.train_X.length === 0) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        <DatasetRequiredBanner
          labName="Models & Hybrid SDK"
          onLoadDefaultDataset={onQuickLoadDataset || (() => {})}
          onGoToDataLab={() => onNavigateTab?.('datalab')}
        />
      </div>
    );
  }

  /* ── Render helpers ── */
  const qComp = inspection?.quantum_components;
  const cComp = inspection?.classical_components;
  const info = MODEL_INFO[modelType];
  const busy = isTraining || suiteLoading;
  const mutedSm: React.CSSProperties = { fontSize: '0.78rem', color: 'var(--color-text-muted)' };
  const focusSession = latestRun ? runs.find((r) => r.run === latestRun) : undefined;
  const focusStale = !!focusSession && focusSession.sig !== dataSig;
  const staleCount = runs.filter((r) => r.sig !== dataSig).length;
  const normLabel = (() => {
    const n = (dataset as any)?.preprocessing_config?.normalization;
    return n ? NORM_LABELS[n] || n : null;
  })();

  const usesAngles = modelType === 'hybrid' || modelType === 'vqc' || modelType === 'qke';
  const outOfRange = !!trainRange && (trainRange.min < -1e-6 || trainRange.max > PI + 1e-6);
  const warnings: { key: string; text: React.ReactNode; action?: React.ReactNode }[] = [];
  if (usesAngles && outOfRange && trainRange) {
    warnings.push({
      key: 'range',
      text: <>Training values range from {num(trainRange.min, 2)} to {num(trainRange.max, 2)}, outside [0, π]. Angle-based circuits work best inside that range.</>,
      action: onNavigateTab ? <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('datalab')}>Rescale in Data Lab</button> : undefined,
    });
  }
  if (nTrain < 40) warnings.push({ key: 'small', text: <>Only {nTrain} training samples. Results will be noisy; generate more data in Data Lab.</> });
  if (minClassRatio < 0.25) warnings.push({ key: 'imb', text: <>One class is only {Math.round(minClassRatio * 100)}% of the training data. Accuracy can look better than it is.</> });
  if (modelType !== 'classical' && speed === 'Slow') warnings.push({ key: 'slow', text: <>These settings are likely to be slow. Try the Quick demo preset first.</> });
  if (modelType === 'hybrid' && hybridQubits > featureCount && featureCount > 0) warnings.push({ key: 'q', text: <>The quantum layer uses {hybridQubits} qubits but your data has {featureCount} feature{featureCount === 1 ? '' : 's'}. The extra qubits add cost; the classical layer fills them.</> });
  if (staleCount > 0) warnings.push({ key: 'stale', text: <>{staleCount} earlier run{staleCount === 1 ? ' was' : 's were'} trained on different data, so they are marked "old data" below.</> });

  const verdict = (() => {
    const m = latestRun?.metrics;
    if (!m) return null;
    const test = Number(m.test_accuracy); const train = Number(m.train_accuracy);
    if (!Number.isFinite(test)) return null;
    const lines: string[] = [];
    let tone: 'ok' | 'warn' = 'ok';
    let head = `Test accuracy ${num(test)}%.`;
    if (chance !== null) {
      if (test >= chance + 15) lines.push(`That is clearly better than guessing (always picking the most common class scores ${num(chance, 0)}%).`);
      else if (test >= chance + 5) lines.push(`That is only a little better than guessing (${num(chance, 0)}%). Try more layers, more training rounds or different data.`);
      else { lines.push(`That is no better than guessing (${num(chance, 0)}%). The model has not learned a useful pattern yet.`); tone = 'warn'; }
    }
    if (Number.isFinite(train) && train - test > 15) {
      lines.push(`Train accuracy (${num(train)}%) is much higher than test accuracy. The model may be memorizing the training data (overfitting). Try fewer layers or more data.`);
      tone = 'warn';
    }
    const others = runs.filter((r) => r.sig === dataSig && r.run !== latestRun && Number.isFinite(Number(r.run.metrics?.test_accuracy)));
    if (others.length) {
      const top = others.reduce((a, b) => (Number(b.run.metrics?.test_accuracy) > Number(a.run.metrics?.test_accuracy) ? b : a));
      const topAcc = Number(top.run.metrics?.test_accuracy);
      if (topAcc > test + 1) lines.push(`${top.run.name} scored higher (${num(topAcc)}%) on the same split.`);
      else lines.push('This is the best result so far on this data.');
    }
    return { tone, head, lines };
  })();

  const presetBar = modelType !== 'classical' && (
    <div className="form-group">
      <FieldLabel tip="preset">Preset</FieldLabel>
      <div role="group" aria-label="Preset" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.4rem' }}>
        {Object.entries(PRESETS).map(([id, p]) => (
          <button key={id} aria-pressed={activePreset === id} title={p.hint} className={`btn btn-sm ${activePreset === id ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '0.78rem', minWidth: 0, whiteSpace: 'normal', lineHeight: 1.25 }} onClick={() => applyPreset(id)}>{p.label}</button>
        ))}
      </div>
      <div style={{ ...mutedSm, marginTop: '0.35rem' }}>
        {activePreset ? PRESETS[activePreset].hint : 'Custom settings.'} Layers {config.reps}, {config.max_iter} training rounds{modelType === 'hybrid' ? `, hidden size ${config.hidden_dim ?? 8}` : ''}.
      </div>
    </div>
  );

  /* ───────────────────────────── Render ───────────────────────────── */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Header */}
      <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <h2 style={{ fontSize: '1.15rem', margin: 0 }}>Model Lab</h2>
            <span className="tag-chip primary">{dataset.dataset_version_id ? `${dataset.name} v${dataset.version}` : (dataset.name || 'Workspace Split')}</span>
          </div>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
            Train a model on your data, then compare classical, quantum and hybrid models on the same split.
          </p>
          {advanced && (
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.45rem', flexWrap: 'wrap', fontSize: '0.78rem', color: 'var(--color-text-secondary)', alignItems: 'center' }}>
              <span>Libraries:</span>
              <span className="tag-chip" style={{ fontSize: '0.72rem' }}>scikit-learn {frameworks.scikit_learn !== false ? '✓' : '○'}</span>
              <span className="tag-chip" style={{ fontSize: '0.72rem' }}>PyTorch {frameworks.pytorch !== false ? '✓' : '○'}</span>
              <span className="tag-chip" style={{ fontSize: '0.72rem' }}>Qiskit ✓</span>
              <span className="tag-chip" style={{ fontSize: '0.72rem' }}>PennyLane ✓</span>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>

          {onOpenSdk && (
            <button className="btn btn-secondary btn-sm" onClick={onOpenSdk}><Terminal size={14} /><span>SDK code</span></button>
          )}
        </div>
      </div>

      {/* Data carried over from Data Lab */}
      <div className="glass-panel">
        <div className="panel-header" style={{ marginBottom: '0.75rem' }}>
          <div className="panel-title">
            <Database size={18} style={{ color: 'var(--color-primary)' }} />
            <span>Data from Data Lab</span>
            <InfoTip tip="split" label="Saved split" />
          </div>
          {onNavigateTab && (
            <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('datalab')}>Change data</button>
          )}
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', fontSize: '0.78rem' }}>
          <span className="tag-chip">{nTrain + nTest} samples</span>
          <span className="tag-chip">{nTrain} train / {nTest} test</span>
          <span className="tag-chip">{featureCount} feature{featureCount === 1 ? '' : 's'}</span>
          <span className="tag-chip">Split seed {splitSeed}</span>
          {normLabel && <span className="tag-chip">Scaling: {normLabel}</span>}
          {trainRange && <span className="tag-chip">Values {num(trainRange.min, 2)} to {num(trainRange.max, 2)}</span>}
          {chance !== null && <span className="tag-chip" title="Accuracy you would get by always guessing the most common class">Guessing scores {num(chance, 0)}%</span>}
        </div>
        <div style={{ ...mutedSm, marginTop: '0.55rem', lineHeight: 1.5 }}>
          {encodingNote || `Encoding: ${HYBRID_ENCODINGS[config.encoding || 'angle']?.label || config.encoding}. Pick an encoding in Data Lab and it will carry over here.`}
        </div>
      </div>

      <div className="grid-sidebar">
        {/* Left: settings */}
        <div className="glass-panel" style={{ minWidth: 0 }}>
          <div className="panel-header">
            <div className="panel-title">
              <Cpu size={18} style={{ color: 'var(--primary, var(--color-primary))' }} />
              <span>Choose and set up a model</span>
            </div>
          </div>

          <div className="form-group">
            <FieldLabel tip="model">Model type</FieldLabel>
            <div role="group" aria-label="Model type" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.4rem' }}>
              {(Object.keys(MODEL_INFO) as ModelId[]).map((id) => (
                <button
                  key={id} aria-pressed={modelType === id}
                  className={`btn btn-sm ${modelType === id ? 'btn-primary' : 'btn-secondary'}`}
                  style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'flex-start',
                    gap: 2, width: '100%', minWidth: 0, height: 'auto', padding: '0.5rem 0.6rem',
                    textAlign: 'left', whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.3, fontSize: '0.78rem',
                  }}
                  onClick={() => { setModelType(id); setConfig((prev) => ({ ...prev, model_type: id })); }}
                >
                  <span style={{ fontWeight: 600 }}>{MODEL_INFO[id].label}</span>
                  <span style={{ fontSize: '0.72rem', opacity: 0.85 }}>{MODEL_INFO[id].short}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Plain-language guide for the selected model */}
          <div style={{ padding: '0.65rem 0.8rem', borderRadius: 8, border: '1px solid var(--color-border)', background: 'var(--color-surface-soft)', fontSize: '0.8rem', lineHeight: 1.5, marginBottom: '1.1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.3rem', flexWrap: 'wrap' }}>
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}><Lightbulb size={14} style={{ color: 'var(--color-gold-text)' }} />{info.label}</strong>
              <span style={{ display: 'inline-flex', gap: '0.3rem', alignItems: 'center' }}>
                <span className="tag-chip" style={{ fontSize: '0.72rem' }}>{info.level}</span>
                <span className="tag-chip" style={{ fontSize: '0.72rem', color: speed === 'Fast' ? 'var(--color-green-text)' : speed === 'Slow' ? 'var(--color-gold-text)' : undefined }}>{speed}</span>
                <InfoTip tip="speed" label="Speed estimate" />
              </span>
            </div>
            <div style={{ color: 'var(--color-text-secondary)' }}>{info.plain}</div>
            <div style={{ marginTop: '0.3rem' }}><strong style={{ color: 'var(--color-green-text)' }}>Good for:</strong> <span style={{ color: 'var(--color-text-secondary)' }}>{info.goodFor}</span></div>
            <div><strong style={{ color: 'var(--color-gold-text)' }}>Watch out:</strong> <span style={{ color: 'var(--color-text-secondary)' }}>{info.watchOut}</span></div>
          </div>

          {modelType === 'classical' ? (
            <div className="form-group">
              <FieldLabel tip="estimator">Algorithm</FieldLabel>
              <select className="form-select" value={config.classical_estimator || 'svm_rbf'} onChange={(e) => setConfig((prev) => ({ ...prev, classical_estimator: e.target.value }))}>
                {classicalPresets.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
              <div style={{ ...mutedSm, marginTop: '0.4rem', lineHeight: 1.45 }}>
                {ESTIMATOR_HELP[config.classical_estimator || 'svm_rbf'] || 'A scikit-learn model.'} It runs as a scaler plus model pipeline on the same saved split, for a fair comparison.
              </div>
            </div>
          ) : (
            <>
              {presetBar}

              {modelType === 'hybrid' && (
                <div className="form-group">
                  <FieldLabel tip="encoding">Encoding (how data enters the qubits)</FieldLabel>
                  <select className="form-select" value={config.encoding || 'angle'} onChange={(e) => setConfig((prev) => ({ ...prev, encoding: e.target.value }))}>
                    {Object.entries(HYBRID_ENCODINGS).map(([id, e]) => <option key={id} value={id}>{e.label}</option>)}
                  </select>
                  <div style={{ ...mutedSm, marginTop: '0.4rem' }}>{HYBRID_ENCODINGS[config.encoding || 'angle']?.help}</div>
                </div>
              )}

              {(modelType === 'vqc' || modelType === 'qke') && (
                <div className="form-group">
                  <FieldLabel tip="featureMap">Feature map</FieldLabel>
                  <select className="form-select" value={config.feature_map} onChange={(e) => setConfig((prev) => ({ ...prev, feature_map: e.target.value as any }))}>
                    {Object.keys(FEATURE_MAPS).map((id) => <option key={id} value={id}>{id}</option>)}
                  </select>
                  <div style={{ ...mutedSm, marginTop: '0.4rem' }}>{FEATURE_MAPS[config.feature_map as string]}</div>
                </div>
              )}

              <div style={{ ...mutedSm, marginBottom: '1rem' }}>
                {modelType === 'hybrid'
                  ? <>Quantum layer: <strong>{hybridQubits} qubit{hybridQubits === 1 ? '' : 's'}</strong>.</>
                  : <>This model uses <strong>{effectiveQubits} qubit{effectiveQubits === 1 ? '' : 's'}</strong> (one per feature, up to {modelQubitLimit}).</>}
                {featureCount > modelQubitLimit && modelType !== 'hybrid' && <> Features beyond {modelQubitLimit} are not used.</>}
              </div>

              {advanced && (
                <>
                  <div className="form-group">
                    <FieldLabel tip="adapter">Quantum library</FieldLabel>
                    <select className="form-select" value={config.framework_adapter || 'qiskit'} onChange={(e) => setConfig((prev) => ({ ...prev, framework_adapter: e.target.value as any }))}>
                      <option value="qiskit">Qiskit (Statevector / Aer)</option>
                      <option value="pennylane">PennyLane (QNode / Statevector)</option>
                    </select>
                  </div>

                  {modelType === 'hybrid' && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem', marginBottom: '1rem' }}>
                      <div>
                        <FieldLabel tip="hiddenDim">Hidden size</FieldLabel>
                        <input type="number" min={2} max={64} className="form-control" value={config.hidden_dim ?? 8} onChange={(e) => setConfig((prev) => ({ ...prev, hidden_dim: Math.min(64, Math.max(2, Number(e.target.value) || 8)) }))} />
                      </div>
                      <div>
                        <FieldLabel tip="qubits">Qubits</FieldLabel>
                        <input type="number" min={1} max={MAX_QUBITS} className="form-control" value={config.n_qubits ?? 2} onChange={(e) => setConfig((prev) => ({ ...prev, n_qubits: Math.min(MAX_QUBITS, Math.max(1, Number(e.target.value) || 2)) }))} />
                        {featureCount > 0 && featureCount <= MAX_QUBITS && featureCount !== (config.n_qubits ?? 2) && (
                          <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.72rem', marginTop: '0.3rem' }} onClick={() => setConfig((prev) => ({ ...prev, n_qubits: featureCount }))}>Match data ({featureCount})</button>
                        )}
                      </div>
                    </div>
                  )}

                  {modelType !== 'qke' && (
                    <>
                      <div className="form-group">
                        <FieldLabel tip="ansatz">Trainable circuit (ansatz)</FieldLabel>
                        <select className="form-select" value={config.ansatz} onChange={(e) => setConfig((prev) => ({ ...prev, ansatz: e.target.value as any }))}>
                          {Object.keys(ANSATZ_HELP).map((id) => <option key={id} value={id}>{id}</option>)}
                        </select>
                        <div style={{ ...mutedSm, marginTop: '0.4rem' }}>{ANSATZ_HELP[config.ansatz as string]}</div>
                      </div>

                      <div className="form-group">
                        <FieldLabel tip="entanglement">Entanglement pattern</FieldLabel>
                        <select className="form-select" value={config.entanglement} onChange={(e) => setConfig((prev) => ({ ...prev, entanglement: e.target.value as any }))}>
                          <option value="linear">Linear (neighbours)</option>
                          <option value="full">Full (all pairs)</option>
                          <option value="circular">Circular (ring)</option>
                        </select>
                        <div style={{ ...mutedSm, marginTop: '0.4rem' }}>{ENTANGLEMENT_HELP[config.entanglement as string]}</div>
                      </div>

                      {modelType === 'vqc' && (
                        <div className="form-group">
                          <FieldLabel tip="optimizer">Optimizer</FieldLabel>
                          <select className="form-select" value={config.optimizer} onChange={(e) => setConfig((prev) => ({ ...prev, optimizer: e.target.value as any }))}>
                            {Object.keys(OPTIMIZER_HELP).map((id) => <option key={id} value={id}>{id}</option>)}
                          </select>
                          <div style={{ ...mutedSm, marginTop: '0.4rem' }}>{OPTIMIZER_HELP[config.optimizer as string]}</div>
                        </div>
                      )}

                      <div className="form-group">
                        <SliderLabel tip="epochs" title={modelType === 'hybrid' ? 'Training rounds (epochs)' : 'Optimizer iterations'} value={config.max_iter} />
                        <input type="range" min="10" max="60" step="5" className="range-slider" aria-label="Training rounds" value={config.max_iter} onChange={(e) => setConfig((prev) => ({ ...prev, max_iter: Number(e.target.value) }))} />
                      </div>

                      {modelType === 'hybrid' && (
                        <div className="form-group">
                          <SliderLabel tip="lr" title="Learning rate" value={(config.learning_rate ?? 0.04).toFixed(2)} />
                          <input type="range" min="0.01" max="0.2" step="0.01" className="range-slider" aria-label="Learning rate" value={config.learning_rate ?? 0.04} onChange={(e) => setConfig((prev) => ({ ...prev, learning_rate: Number(e.target.value) }))} />
                        </div>
                      )}
                    </>
                  )}

                  <div className="form-group">
                    <SliderLabel tip="reps" title="Circuit layers (reps)" value={config.reps} />
                    <input type="range" min="1" max="4" className="range-slider" aria-label="Circuit layers" value={config.reps} onChange={(e) => setConfig((prev) => ({ ...prev, reps: Number(e.target.value) }))} />
                  </div>
                </>
              )}
            </>
          )}

          {warnings.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', margin: '0.5rem 0 0.75rem' }}>
              {warnings.map((w) => <Notice key={w.key} tone="warn" action={w.action}>{w.text}</Notice>)}
            </div>
          )}

          <button className="btn btn-primary" style={{ width: '100%', marginTop: '0.5rem' }} onClick={handleTrainSingleModel} disabled={busy}>
            {isTraining ? (
              <><RefreshCw size={16} className="animate-spin" /><span>Training… {elapsed}s</span></>
            ) : (
              <><Play size={16} /><span>{modelType === 'classical' ? 'Train classical baseline' : modelType === 'hybrid' ? 'Train hybrid model' : `Train ${modelType === 'qke' ? 'quantum kernel' : 'VQC'} model`}</span></>
            )}
          </button>
          {busy && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginTop: '0.5rem', flexWrap: 'wrap' }}>
              <span style={mutedSm}>Running for {elapsed}s. Quantum runs can take minutes.</span>
              <button className="btn btn-secondary btn-sm" onClick={stopWaiting}>Stop waiting</button>
            </div>
          )}
        </div>

        {/* Right: results & inspection */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', minWidth: 0 }}>
          <div className="glass-panel">
            <div className="panel-header">
              <div className="panel-title">
                <Sliders size={18} style={{ color: 'var(--secondary, var(--color-purple-fill))' }} />
                <span>Latest run</span>
              </div>
              {latestRun && <span className="tag-chip primary" style={{ fontSize: '0.75rem' }}>{latestRun.name || latestRun.model_name}</span>}
            </div>

            {focusStale && (
              <div style={{ marginBottom: '0.75rem' }}>
                <Notice tone="warn">This run used older data than what Data Lab holds now. Train again to match the current data.</Notice>
              </div>
            )}

            {latestRun?.metrics && verdict && (
              <div style={{ marginBottom: '1rem' }}>
                <Notice tone={verdict.tone}>
                  <strong>{verdict.head}</strong>{' '}{verdict.lines.join(' ')}
                </Notice>
              </div>
            )}

            {trainingLogs.length > 1 ? (
              <TrainingChart logs={trainingLogs} />
            ) : latestRun?.metrics ? (
              <div style={{ ...mutedSm, marginBottom: '0.5rem' }}>This model does not report a step-by-step curve, so only the final numbers are shown.</div>
            ) : (
              <div style={{ padding: '1.25rem 1rem', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.9rem', lineHeight: 1.5 }}>
                {busy ? `Working… ${elapsed}s` : <>No results yet. Choose a model and press <strong>Train</strong>, or use <strong>Compare models</strong> below to benchmark several at once.</>}
              </div>
            )}

            {latestRun?.metrics && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.75rem', marginTop: trainingLogs.length > 1 ? '1rem' : 0 }}>
                <div className="metric-card"><span className="metric-card-label">Train accuracy<InfoTip tip="accuracy" label="Accuracy" /></span><span className="metric-card-value">{num(latestRun.metrics.train_accuracy)}%</span></div>
                <div className="metric-card"><span className="metric-card-label">Test accuracy</span><span className="metric-card-value" style={{ color: 'var(--primary, var(--color-primary))' }}>{num(latestRun.metrics.test_accuracy)}%</span></div>
                <div className="metric-card"><span className="metric-card-label">F1 score<InfoTip tip="f1" label="F1 score" /></span><span className="metric-card-value">{f1Percent(latestRun.metrics.f1_score)}</span></div>
                <div className="metric-card"><span className="metric-card-label">Run time</span><span className="metric-card-value" style={{ fontSize: '1.2rem' }}>{num(latestRun.metrics.execution_time_ms, 0)} ms</span></div>
              </div>
            )}
          </div>

          {/* Model inspection */}
          <div className="glass-panel">
            <div className="panel-header">
              <div className="panel-title">
                <Layers size={18} style={{ color: 'var(--primary, var(--color-primary))' }} />
                <span>What is inside this model</span>
              </div>
              {inspection && (
                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="tag-chip">{inspection.framework}</span>
                  {modelType !== 'classical' && typeof inspection.parameter_count === 'number' && (
                    <span className="tag-chip primary">{inspection.parameter_count} parameters<InfoTip tip="params" label="Parameters" /></span>
                  )}
                  {qComp?.circuit_qasm && onSendCircuitToExecution && (
                    <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem' }} onClick={() => onSendCircuitToExecution(qComp.circuit_qasm!)} title="Open this circuit in Quantum Execution">
                      <Server size={12} /><span>View Quantum Circuit</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {inspectLoading && !inspection && <div style={mutedSm}>Loading preview…</div>}
            {inspectError && <div style={{ ...mutedSm, color: 'var(--color-gold-text)', marginBottom: '0.5rem' }}>Preview unavailable right now. You can still train.</div>}

            {inspection && (
              <>
                {inspectLoading && <div style={{ ...mutedSm, marginBottom: '0.4rem' }}>Updating…</div>}
                <p style={{ margin: '0 0 0.9rem', fontSize: '0.85rem', lineHeight: 1.5, color: 'var(--color-text-secondary)' }}>
                  {qComp
                    ? `The quantum part uses ${qComp.n_qubits} qubit${qComp.n_qubits === 1 ? '' : 's'} and about ${qComp.total_gates} gates. In total the model has ${inspection.parameter_count ?? 0} adjustable parameters.`
                    : `A classical ${inspection.framework} pipeline using ${inspection.model_name}. Its learned representation depends on the estimator, so no directly comparable parameter count is reported.`}
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                  <div>
                    <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.5rem' }}>Classical layers</div>
                    {cComp && cComp.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                        {cComp.map((layer, i) => (
                          <div key={i} style={{ padding: '0.45rem 0.65rem', borderRadius: 6, background: 'var(--color-surface-soft)', border: '1px solid var(--color-border)', fontSize: '0.8rem', display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                            <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{layer.name}</span>
                            <span style={{ color: 'var(--color-text-secondary)' }}>
                              {layer.type}{layer.in_features ? ` (${layer.in_features}→${layer.out_features})` : ''}{typeof layer.params === 'number' ? ` · ${layer.params} params` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : <div style={mutedSm}>No classical layers.</div>}
                  </div>

                  <div>
                    <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.5rem' }}>Quantum layer and circuit</div>
                    {qComp ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                          <span className="tag-chip">{qComp.n_qubits} qubits<InfoTip tip="qubits" label="Qubits" /></span>
                          <span className="tag-chip">Depth {qComp.circuit_depth}<InfoTip tip="depth" label="Depth" /></span>
                          <span className="tag-chip">{qComp.total_gates} gates ({qComp.two_qubit_gates} CX)<InfoTip tip="gates" label="Gates" /></span>
                          <span className="tag-chip primary">{inspection.trainable_quantum_params ?? 0} θ params<InfoTip tip="theta" label="Trainable angles" /></span>
                        </div>
                        {qComp.circuit_qasm
                          ? <CircuitViewer qasm={qComp.circuit_qasm} />
                          : qComp.circuit_ascii && <pre className="circuit-preview-box" style={{ overflowX: 'auto' }}>{qComp.circuit_ascii}</pre>}
                      </div>
                    ) : <div style={mutedSm}>Pure classical baseline: no quantum gates.</div>}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <ModelDiagram key={modelType} model={modelType} qubits={effectiveQubits} reps={config.reps} />

      {/* Compare models + results */}
      <div className="glass-panel">
        <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
          <div className="panel-title">
            <CheckCircle2 size={18} style={{ color: 'var(--emerald, var(--color-green-text))' }} />
            <span>Compare models on the same split</span>
            <InfoTip tip="suite" label="Compare models" />
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            {suiteLoading && <button className="btn btn-secondary btn-sm" onClick={stopWaiting}>Stop waiting</button>}
            <button className="btn btn-accent btn-sm" onClick={handleRunComparisonSuite} disabled={busy || suiteCount === 0}>
              {suiteLoading ? <RefreshCw size={14} className="animate-spin" /> : <Sparkles size={14} />}
              <span>{suiteLoading ? `Comparing… ${elapsed}s` : `Compare ${suiteCount} model${suiteCount === 1 ? '' : 's'}`}</span>
            </button>
          </div>
        </div>

        <div style={{ ...mutedSm, marginBottom: '0.6rem', lineHeight: 1.5 }}>
          Trains each selected model on the same {nTrain} training samples and scores it on the same {nTest} test samples. QML models use the circuit layers ({config.reps}) and feature map from this page; VQC also uses the selected ansatz. The hybrid model uses its qubit setting. The comparison API uses its own training defaults, so the training-round and learning-rate controls apply only to single-model runs.
        </div>

        {advanced ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem 1.1rem', marginBottom: '1rem', padding: '0.6rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 8, fontSize: '0.82rem' }}>
            {classicalPresets.map((p) => (
              <label key={p.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={suiteSel.classical.includes(p.id)} onChange={() => toggleSuite('classical', p.id)} />{p.label}
              </label>
            ))}
            {['vqc', 'qke'].map((id) => (
              <label key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={suiteSel.qml.includes(id)} onChange={() => toggleSuite('qml', id)} />{id === 'vqc' ? 'VQC' : 'QSVC kernel'}
              </label>
            ))}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={suiteSel.hybrid} onChange={() => setSuiteSel((s) => ({ ...s, hybrid: !s.hybrid }))} />Hybrid QNN
            </label>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
            {['SVM', 'Random Forest', 'Logistic Regression', 'VQC', 'Quantum Kernel', 'Hybrid'].map((n) => <span key={n} className="tag-chip" style={{ fontSize: '0.75rem' }}>{n}</span>)}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.85rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center' }}>Results this visit ({runs.length})<InfoTip tip="results" label="Results" /></span>
          {runs.length > 0 && <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem' }} onClick={() => setRuns([])}>Clear list</button>}
        </div>

        {runs.length === 0 ? (
          <div style={{ padding: '1.25rem', textAlign: 'center', ...mutedSm }}>Nothing yet. Train a model or compare several to fill this table.</div>
        ) : (
          <div style={{ overflowX: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
            <table>
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Type</th>
                  <th>Train acc</th>
                  <th><button className="btn btn-secondary btn-sm" style={{ border: 'none', background: 'transparent', padding: 0, fontWeight: 600 }} onClick={() => toggleSort('test_accuracy')}>Test acc {sortKey === 'test_accuracy' ? (sortDir === 'desc' ? '↓' : '↑') : ''}</button></th>
                  <th>F1 score</th>
                  <th><button className="btn btn-secondary btn-sm" style={{ border: 'none', background: 'transparent', padding: 0, fontWeight: 600 }} onClick={() => toggleSort('parameter_count')}>Params {sortKey === 'parameter_count' ? (sortDir === 'desc' ? '↓' : '↑') : ''}</button></th>
                  <th><button className="btn btn-secondary btn-sm" style={{ border: 'none', background: 'transparent', padding: 0, fontWeight: 600 }} onClick={() => toggleSort('execution_time_ms')}>Time {sortKey === 'execution_time_ms' ? (sortDir === 'desc' ? '↓' : '↑') : ''}</button></th>
                </tr>
              </thead>
              <tbody>
                {sortedRuns.map((s) => {
                  const r = s.run; const stale = s.sig !== dataSig; const isBest = s.key === bestKey; const active = r === latestRun;
                  const test = Number(r.metrics?.test_accuracy);
                  return (
                    <tr key={s.key} onClick={() => focusRun(r)} style={{ cursor: 'pointer', opacity: stale ? 0.6 : 1, background: active ? 'var(--color-primary-soft)' : 'transparent' }} aria-selected={active}>
                      <td style={{ fontWeight: 600 }}>
                        {r.name}
                        <span style={{ display: 'block', marginTop: '0.2rem', color: 'var(--color-text-muted)', fontSize: '0.68rem', fontFamily: 'var(--font-mono)', fontWeight: 400 }}>
                          {r.run_id || r.id}
                        </span>
                        {isBest && <span className="tag-chip primary" style={{ fontSize: '0.72rem', marginLeft: '0.4rem' }}>★ Best</span>}
                        {stale && <span className="tag-chip" style={{ fontSize: '0.72rem', marginLeft: '0.4rem' }}>Old data</span>}
                      </td>
                      <td><span className={`tag-chip ${r.model_family === 'hybrid' ? 'purple' : r.model_family === 'qml' ? 'primary' : ''}`} style={{ fontSize: '0.75rem' }}>{r.model_family} · {r.framework}</span></td>
                      <td>{num(r.metrics?.train_accuracy)}%</td>
                      <td style={{ minWidth: 120 }}>
                        <div style={{ fontWeight: 700, color: 'var(--primary, var(--color-primary))' }}>{num(test)}%</div>
                        <div style={{ height: 5, borderRadius: 3, background: 'var(--color-border)', marginTop: 3 }} aria-hidden="true">
                          <div style={{ width: `${Math.max(0, Math.min(100, Number.isFinite(test) ? test : 0))}%`, height: '100%', borderRadius: 3, background: 'var(--primary, var(--color-primary))' }} />
                        </div>
                      </td>
                      <td>{f1Percent(r.metrics?.f1_score)}</td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{r.metrics?.parameter_count ?? '—'}</td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{num(r.metrics?.execution_time_ms, 0)} ms</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Next steps */}
      {runs.length > 0 && onNavigateTab && (
        <div className="workflow-next-steps-card glass-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', padding: '1rem 1.25rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div>
              <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 600 }}>
                {runs.length} run{runs.length === 1 ? '' : 's'} saved
              </h4>
              <p style={{ margin: '0.2rem 0 0', ...mutedSm }}>
                {bestKey
                  ? <>Best so far: <strong>{runs.find((r) => r.key === bestKey)?.run.name}</strong> with {num(runs.find((r) => r.key === bestKey)?.run.metrics?.test_accuracy)}% test accuracy.</>
                  : 'Reopen, inspect and reproduce any run in Runs & Compare.'}
              </p>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  if (onAnalyzeTrainability) {
                    onAnalyzeTrainability({
                      modelType,
                      ansatz: config.ansatz,
                      nQubits: (inspection as any)?.quantum_components?.n_qubits || (inspection as any)?.quantum_component?.n_qubits || config.n_qubits || 2,
                      reps: config.reps,
                      entanglement: config.entanglement,
                    });
                  } else {
                    onNavigateTab('barrenplateau');
                  }
                }}
              >
                <TrendingDown size={14} /><span>Analyze trainability</span>
              </button>
              <button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('experiments')}><Grid size={14} /><span>Open Runs & Lineage</span><ArrowRight size={14} /></button>
            </div>
          </div>
          <div style={{ ...mutedSm, borderTop: '1px solid var(--color-border)', paddingTop: '0.6rem' }}>
            Trainability analysis checks whether the quantum circuit can be trained at all as it gets bigger.
          </div>
        </div>
      )}
    </div>
  );
};