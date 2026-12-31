import React, { useState, useEffect, useRef, useMemo } from 'react';
import { api } from '../services/api';
import { buildEncodingCircuit } from '../utils/encodingCircuit';
import { DatasetConfig, DatasetResponse, CSVParsedPreview, TabType, RegisteredDatasetVersion } from '../types';
import {
  Database, Sparkles, Sliders, Upload, FileText, CheckCircle, Table, BarChart2, Eye,
  Download, AlertTriangle, ShieldCheck, RefreshCw, X as CloseIcon, ArrowRight, Cpu, BookmarkPlus,
  GitBranch, HelpCircle, Lightbulb, Info,
} from 'lucide-react';
import { useToast } from '../context/ToastContext';

interface DataLabProps {
  dataset: DatasetResponse | null;
  setDataset: (ds: DatasetResponse) => void;
  config: DatasetConfig;
  setConfig: React.Dispatch<React.SetStateAction<DatasetConfig>>;
  onNavigateTab?: (tab: TabType) => void;
  advanced?: boolean;
}

/* ───────────────────────────── Constants & content ───────────────────────────── */

const PI = Math.PI;
const MAX_QUBITS = 6; // ModelLab caps qubits at 6
const CLASS_COLORS = ['var(--color-primary)', 'var(--color-purple-fill)', 'var(--color-gold-text)', 'var(--color-green-text)'];
const BEGINNER_ENCODINGS = ['angle', 'amplitude', 'zz_feature_map'];

const NORM_LABELS: Record<string, string> = {
  minmax: 'Min-Max [0, π]',
  minmax_1: 'Min-Max [0, 1]',
  minmax_symmetric: 'Min-Max [-1, 1]',
  zscore: 'Z-Score',
  norm2: 'L2 Unit Norm',
  none: 'Raw (unscaled)',
};

type EncodingInfo = {
  label: string; short: string; group: string; level: 'Beginner' | 'Intermediate' | 'Expert';
  qubits: string; depth: string; cnot: string; entangles: boolean; norm: string;
  formula: string; plain: string; steps: string[]; goodFor: string; watchOut: string;
};

const ENCODING_METADATA: Record<string, EncodingInfo> = {
  angle: {
    label: 'Angle Encoding (Ry)', short: 'One rotation per feature', group: 'Single-Qubit Rotations', level: 'Beginner',
    qubits: 'N qubits', depth: 'Depth 1', cnot: '0 CNOTs', entangles: false, norm: 'minmax',
    formula: '|ψ(x)⟩ = ⨂ (cos(xᵢ/2)|0⟩ + sin(xᵢ/2)|1⟩)',
    plain: 'Each feature turns one qubit by an angle equal to its value.',
    steps: ['Scale every feature into [0, π].', 'Start each qubit at |0⟩.', 'Rotate qubit i by feature i (an Ry gate).'],
    goodFor: 'First experiments, few features, fast training.',
    watchOut: 'Needs one qubit per feature. Values outside [0, π] wrap around, so different data can look identical.',
  },
  angle_rx: {
    label: 'Angle Encoding (Rx)', short: 'Rotation on a different axis', group: 'Single-Qubit Rotations', level: 'Intermediate',
    qubits: 'N qubits', depth: 'Depth 1', cnot: '0 CNOTs', entangles: false, norm: 'minmax',
    formula: '|ψ(x)⟩ = ⨂ (cos(xᵢ/2)|0⟩ − i·sin(xᵢ/2)|1⟩)',
    plain: 'Same idea as Ry, but the rotation is around the X axis, which adds a complex phase.',
    steps: ['Scale every feature into [0, π].', 'Start each qubit at |0⟩.', 'Rotate qubit i by feature i (an Rx gate).'],
    goodFor: 'Circuits that mix Rx with other gates.',
    watchOut: 'On its own it gives the same measurement odds as Ry. Differences only show after later gates.',
  },
  angle_rz: {
    label: 'Angle Encoding (Rz on |+⟩)', short: 'Spin a balanced qubit', group: 'Single-Qubit Rotations', level: 'Intermediate',
    qubits: 'N qubits', depth: 'Depth 2', cnot: '0 CNOTs', entangles: false, norm: 'minmax',
    formula: '|ψ(x)⟩ = ⨂ (1/√2)(e^{−i·xᵢ/2}|0⟩ + e^{i·xᵢ/2}|1⟩)',
    plain: 'Puts each qubit in an even mix of 0 and 1, then spins it by the feature value.',
    steps: ['Apply a Hadamard to every qubit (even 0/1 mix).', 'Rotate qubit i around Z by feature i.'],
    goodFor: 'Circuits followed by gates that can read phase information.',
    watchOut: 'Measured right away it always looks 50/50. The data hides in the phase.',
  },
  phase: {
    label: 'Phase Encoding (H + Rz)', short: 'Data stored as a timing offset', group: 'Single-Qubit Rotations', level: 'Intermediate',
    qubits: 'N qubits', depth: 'Depth 2', cnot: '0 CNOTs', entangles: false, norm: 'minmax',
    formula: '|ψ(x)⟩ = (1/√2ⁿ) ∑ e^{i·xₖ} |k⟩',
    plain: 'Stores each feature as a phase (a timing offset) on an equal superposition.',
    steps: ['Apply a Hadamard to every qubit.', 'Add a phase rotation equal to each feature value.'],
    goodFor: 'Interference-based or Fourier-style algorithms.',
    watchOut: 'Very close to Rz encoding. You need later gates to turn the phase into visible differences.',
  },
  amplitude: {
    label: 'Amplitude Encoding', short: 'Many features in few qubits', group: 'Compression & Discrete', level: 'Intermediate',
    qubits: 'log₂N qubits', depth: 'Deep (grows with N)', cnot: 'Many CNOTs', entangles: true, norm: 'norm2',
    formula: '|ψ(x)⟩ = (1/‖x‖) ∑ xᵢ |i⟩',
    plain: 'Packs the whole feature vector into the amplitudes of a few qubits.',
    steps: ['Scale the vector to length 1 (L2 norm).', 'Pad it to 2ⁿ values.', 'Build a state whose amplitudes equal those values.'],
    goodFor: 'Many features with very few qubits.',
    watchOut: 'Preparing the state needs a deep circuit, and the original vector length is lost.',
  },
  dense: {
    label: 'Dense Angle Encoding', short: 'Two features per qubit', group: 'Compression & Discrete', level: 'Intermediate',
    qubits: 'N/2 qubits', depth: 'Depth 2', cnot: '0 CNOTs', entangles: false, norm: 'minmax',
    formula: '|ψ(x)⟩ = ⨂ Rz(x₂ⱼ₊₁) Ry(x₂ⱼ) |0⟩',
    plain: 'Uses two angles on each qubit, so two features share one qubit.',
    steps: ['Pair up features (1st+2nd, 3rd+4th …).', 'Rotate with Ry by the first of each pair.', 'Rotate with Rz by the second.'],
    goodFor: 'Halving the number of qubits you need.',
    watchOut: 'With an odd feature count, one angle is unused.',
  },
  basis: {
    label: 'Basis Encoding', short: 'Features as 0/1 switches', group: 'Compression & Discrete', level: 'Beginner',
    qubits: 'N qubits', depth: 'Depth 1', cnot: '0 CNOTs', entangles: false, norm: 'minmax_1',
    formula: '|ψ(x)⟩ = |b₁ b₂ … bₙ⟩',
    plain: 'Turns each feature into a 0 or 1 bit and writes those bits onto the qubits.',
    steps: ['Scale features into [0, 1].', 'Round each one to 0 or 1.', 'Flip qubit i to |1⟩ where the bit is 1 (an X gate).'],
    goodFor: 'Data that is already binary or can be thresholded.',
    watchOut: 'Throws away detail: 0.49 and 0.51 become different bits. Poor for smooth, continuous data.',
  },
  zz_feature_map: {
    label: 'ZZ Feature Map (Entangled)', short: 'Rotations plus feature interactions', group: 'Entangled Feature Maps & Kernels', level: 'Intermediate',
    qubits: 'N qubits', depth: 'Grows with N × reps', cnot: 'Grows with N² × reps', entangles: true, norm: 'minmax',
    formula: 'U_Φ(x) = exp(i ∑ xⱼ Zⱼ + i ∑ (π−xⱼ)(π−xₖ) ZⱼZₖ) H^{⊗n}',
    plain: 'Rotates each qubit, then links pairs of qubits so features can interact.',
    steps: ['Hadamard on every qubit.', 'Rotate each qubit by its feature.', 'Entangle pairs with a phase built from feature products.', 'Repeat for the chosen number of reps.'],
    goodFor: 'Quantum kernels (QSVC) and curved data like moons or circles.',
    watchOut: 'More entangling gates means slower runs and more noise on real hardware.',
  },
  z_feature_map: {
    label: 'Z Feature Map (First-Order)', short: 'Rotations only, no linking', group: 'Entangled Feature Maps & Kernels', level: 'Beginner',
    qubits: 'N qubits', depth: 'Grows with reps', cnot: '0 CNOTs', entangles: false, norm: 'minmax',
    formula: 'U_Φ(x) = exp(i ∑ xⱼ Zⱼ) H^{⊗n}',
    plain: 'Like the ZZ map but without linking qubits, so features stay independent.',
    steps: ['Hadamard on every qubit.', 'Rotate each qubit by its feature.', 'Repeat for the chosen number of reps.'],
    goodFor: 'A cheap baseline to compare against the ZZ map.',
    watchOut: 'With no entanglement a classical computer can imitate it, so expect little quantum advantage.',
  },
  pauli_feature_map: {
    label: 'Pauli Feature Map (Multi-Basis)', short: 'Flexible mix of rotation types', group: 'Entangled Feature Maps & Kernels', level: 'Expert',
    qubits: 'N qubits', depth: 'Grows with N × reps', cnot: 'Grows with N² × reps', entangles: true, norm: 'minmax',
    formula: 'U_Φ(x) = exp(i ∑ θ_S ⨂_{j∈S} P_j) H^{⊗n}',
    plain: 'A flexible version that mixes X, Y and Z style rotations and links qubits.',
    steps: ['Hadamard on every qubit.', 'Apply chosen Pauli rotations by feature value.', 'Link qubits with Pauli products.', 'Repeat for the chosen number of reps.'],
    goodFor: 'Experimenting with richer feature interactions.',
    watchOut: 'More settings to tune and larger circuits.',
  },
  iqp: {
    label: 'IQP Feature Map', short: 'Hard-to-simulate phase pattern', group: 'Entangled Feature Maps & Kernels', level: 'Expert',
    qubits: 'N qubits', depth: 'Grows with N', cnot: 'Grows with N²', entangles: true, norm: 'minmax',
    formula: 'H^{⊗n} exp(i ∑ xᵢ Zᵢ + i ∑ xᵢxⱼ ZᵢZⱼ) H^{⊗n}',
    plain: 'Phase gates that commute, wrapped between two layers of Hadamards. The result is believed hard for classical computers to simulate.',
    steps: ['Hadamard on every qubit.', 'Add single-qubit phases from each feature.', 'Add pair phases from feature products.', 'Hadamard on every qubit again.'],
    goodFor: 'Kernel research that needs hard-to-simulate states.',
    watchOut: 'Entangling gates grow fast as you add features.',
  },
  hamiltonian: {
    label: 'Hamiltonian Evolution', short: 'Physics-style time evolution', group: 'Entangled Feature Maps & Kernels', level: 'Expert',
    qubits: 'N qubits', depth: 'Grows with N × steps', cnot: 'Grows with N² × steps', entangles: true, norm: 'minmax',
    formula: 'U(x, t) = exp(−i [∑ xᵢ Xᵢ + ∑ xᵢxⱼ ZᵢZⱼ] t)',
    plain: 'Lets a physics-style "energy rule" built from your data run for some time.',
    steps: ['Build an energy rule (Hamiltonian) from the features.', 'Let the qubits evolve under it for time t.', 'Approximate that evolution with small steps (Trotter steps).'],
    goodFor: 'Physics-inspired problems.',
    watchOut: 'Slowest option. Results depend on how many steps you use.',
  },
};

const ENCODING_GROUPS: { label: string; ids: string[] }[] = [
  { label: 'Single-Qubit Angle Rotations', ids: ['angle', 'angle_rx', 'angle_rz', 'phase'] },
  { label: 'Compression & Discrete Mappings', ids: ['amplitude', 'dense', 'basis'] },
  { label: 'Entangled Feature Maps & Quantum Kernels', ids: ['zz_feature_map', 'z_feature_map', 'pauli_feature_map', 'iqp', 'hamiltonian'] },
];

const ANGLE_RANGE_ENCODINGS = ['angle', 'angle_rx', 'angle_rz', 'phase', 'dense', 'zz_feature_map', 'z_feature_map', 'pauli_feature_map', 'iqp', 'hamiltonian'];

const DATASET_INFO: Record<string, { title: string; plain: string; difficulty: 'Easy' | 'Medium' | 'Hard' }> = {
  moons: { title: 'Two Moons', plain: 'Two curved crescents that interlock. A straight line cannot separate them.', difficulty: 'Medium' },
  circles: { title: 'Concentric Circles', plain: 'One class forms a ring around the other.', difficulty: 'Medium' },
  xor: { title: 'Quantum XOR', plain: 'Classes sit in opposite corners (diagonals). Simple models struggle.', difficulty: 'Hard' },
  blobs: { title: 'Gaussian Blobs', plain: 'Two round clusters of points.', difficulty: 'Easy' },
  linear: { title: 'Linearly Separable', plain: 'A straight line can split the classes. Every model should do well.', difficulty: 'Easy' },
  iris: { title: "Fisher's Iris", plain: 'Real flower measurements. Setosa vs Versicolor is an easy split.', difficulty: 'Easy' },
  breast_cancer: { title: 'Wisconsin Breast Cancer', plain: 'Real cell measurements labelled malignant or benign, reduced with PCA.', difficulty: 'Medium' },
  wine: { title: 'Wine Recognition', plain: 'Chemical measurements of Italian wines from different growers.', difficulty: 'Medium' },
  digits: { title: 'Optical Digits (0 vs 1)', plain: 'Small images of handwritten 0 and 1, squeezed with PCA.', difficulty: 'Medium' },
  digits_38: { title: 'Optical Digits (3 vs 8)', plain: 'Harder handwritten digit pair (3 vs 8) with overlapping strokes, reduced with PCA.', difficulty: 'Hard' },
  diabetes: { title: 'Diabetes Progression (Clinical)', plain: '10 real clinical & blood serum measurements predicting disease progression (High vs Low).', difficulty: 'Hard' },
  custom_csv: { title: 'Your CSV', plain: 'Your own table: pick the label column and the feature columns.', difficulty: 'Medium' },
};

const TIPS: Record<string, { text: string }> = {
  mode: { text: 'Beginner hides expert settings (seed, dataset name, registry, extra encodings). Advanced shows everything.' },
  source: { text: 'Choose where your data comes from: generated shapes, a real-world benchmark, or your own file.' },
  topology: { text: 'The shape the generated points follow. It controls how hard the classification problem is.' },
  samples: { text: 'How many data points to generate. More points give more reliable results but slower training.' },
  noise: { text: 'How much the points are scattered. Higher noise mixes the classes and makes learning harder.' },
  benchmark: { text: 'Well-known real datasets that researchers use to compare models fairly.' },
  target: { text: 'The column the model should learn to predict (the answer or label).' },
  dimred: { text: 'Quantum circuits can only handle a few features. This shrinks many columns down to a few.' },
  components: { text: 'How many features to keep. Each one usually needs one qubit, so keep it small (up to 6).' },
  features: { text: 'The columns the model is allowed to look at. Untick anything that should not be used.' },
  norm: { text: 'Rescales values so they fit what the quantum circuit expects. Angle-style encodings want [0, π].' },
  split: { text: 'Part of the data is hidden during training and used later to test the model honestly.' },
  name: { text: 'A label for this dataset in your saved list. It does not affect the data.' },
  seed: { text: 'The same seed always gives the same train/test split, so comparisons between models stay fair.' },
  encoding: { text: 'How your numbers are loaded into qubits. Different encodings suit different data.' },
  qubits: { text: 'A qubit is the quantum version of a bit. More qubits means a bigger circuit and slower simulation.' },
  range: { text: 'Angle-style encodings read each value as an angle. If values leave [0, π], different numbers can look the same.' },
  balance: { text: 'Checks that each class has a similar number of samples.' },
  snapshot: { text: 'Saves this exact data and split so you can reload or reproduce it later. Saved snapshots never change.' },
  version: { text: 'The version number and fingerprint (hash) identify exactly which data was used in a run.' },
  scatter: { text: 'Each dot is a sample. Colours and shapes show the class, hollow dots are test data. Click one to inspect it.' },
  stats: { text: 'Histograms show how values are spread for each feature and class. Good separation means the colours barely overlap.' },
  registry: { text: 'All snapshots you saved. Load one to continue exactly where you left off.' },
  selected: { text: 'Shows what one data point looks like after it is loaded into the circuit with the chosen encoding.' },
};

const SAMPLE_CSV = 'feature_1,feature_2,feature_3,label\n0.2,1.1,0.5,0\n0.4,0.9,0.7,0\n0.1,1.3,0.4,0\n0.3,1.0,0.6,0\n0.5,1.2,0.8,0\n0.2,0.8,0.3,0\n1.8,0.3,1.5,1\n2.1,0.2,1.7,1\n1.9,0.5,1.4,1\n2.3,0.1,1.9,1\n2.0,0.4,1.6,1\n1.7,0.6,1.3,1\n';

/* ───────────────────────────── Helpers ───────────────────────────── */

const fmt = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const tickFmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2));

const qubitsFor = (enc: string, n: number): number => {
  if (n <= 0) return 0;
  if (enc === 'amplitude') return Math.max(1, Math.ceil(Math.log2(Math.max(n, 2))));
  if (enc === 'dense') return Math.ceil(n / 2);
  return n;
};

const makeSig = (mode: string, c: DatasetConfig): string =>
  [mode, c.dataset_type, c.n_samples, c.noise, c.normalization, c.test_split, c.split_seed].join('|');

const downloadText = (filename: string, text: string, mime = 'text/csv;charset=utf-8;') => {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 500);
};

type PreviewRow = { label: string; value: string; pct?: number };

const previewEncoding = (enc: string, x: number[], range: { min: number; max: number }): { rows: PreviewRow[]; note: string } => {
  const n = x.length;
  const p1 = (v: number) => Math.sin(v / 2) ** 2;
  switch (enc) {
    case 'angle':
    case 'angle_rx':
      return {
        rows: x.map((v, i) => ({ label: `Qubit ${i}: turned by ${fmt(v, 2)} rad (${fmt((v * 180) / PI, 0)}°)`, value: `chance of 1 = ${fmt(p1(v), 2)}`, pct: p1(v) * 100 })),
        note: 'Each bar shows how likely the qubit is to read 1. A bigger feature value tilts the qubit further.',
      };
    case 'angle_rz':
    case 'phase':
      return {
        rows: x.map((v, i) => ({ label: `Qubit ${i}: phase ${fmt(v, 2)} rad`, value: 'chance of 1 = 0.50', pct: 50 })),
        note: 'Measured right away, every qubit looks 50/50. The data is stored in the phase and shows up after later gates.',
      };
    case 'amplitude': {
      const q = qubitsFor(enc, n);
      const dim = 2 ** q;
      const vec = Array.from({ length: dim }, (_, k) => x[k] ?? 0);
      const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
      return {
        rows: vec.slice(0, 8).map((v, k) => ({ label: `State |${k.toString(2).padStart(q, '0')}⟩`, value: `amplitude ${fmt(v / norm, 3)}`, pct: (v / norm) ** 2 * 100 })),
        note: `${n} features are padded to ${dim} values and scaled to length 1. Bars show each state's probability.`,
      };
    }
    case 'dense': {
      const rows: PreviewRow[] = [];
      for (let j = 0; j < Math.ceil(n / 2); j++) {
        const a = x[2 * j];
        const b = x[2 * j + 1] ?? 0;
        rows.push({ label: `Qubit ${j}: tilt ${fmt(a, 2)} rad, spin ${fmt(b, 2)} rad`, value: `chance of 1 = ${fmt(p1(a), 2)}`, pct: p1(a) * 100 });
      }
      return { rows, note: 'The first feature of each pair sets the tilt, the second sets the spin. Two features share one qubit.' };
    }
    case 'basis': {
      const span = range.max - range.min || 1;
      const bits = x.map((v) => ((v - range.min) / span > 0.5 ? 1 : 0));
      return {
        rows: [
          ...x.map((v, i) => ({ label: `Feature ${i} = ${fmt(v, 2)}`, value: `bit ${bits[i]}`, pct: bits[i] * 100 })),
          { label: 'Final state', value: `|${bits.join('')}⟩` },
        ],
        note: 'Each value is rounded to 0 or 1 (above or below the middle of the range). Detail is lost.',
      };
    }
    default: {
      const rows: PreviewRow[] = x.map((v, i) => ({ label: `Qubit ${i}: mix 0/1, then phase ${fmt(enc === 'hamiltonian' ? v : 2 * v, 2)} rad`, value: 'even superposition', pct: 50 }));
      if (n >= 2 && enc !== 'z_feature_map') {
        const link = enc === 'zz_feature_map' ? 2 * (PI - x[0]) * (PI - x[1]) : x[0] * x[1];
        rows.push({ label: 'Link between qubit 0 and qubit 1', value: `extra phase ${fmt(link, 2)} rad` });
      }
      return { rows, note: 'First layer only. Repeated layers (reps) and the links between qubits are what make this a quantum kernel.' };
    }
  }
};

/* ───────────────────────────── Small UI components ───────────────────────────── */

const InfoTip: React.FC<{ tip: string; label?: string }> = ({ tip, label }) => {
  const [open, setOpen] = useState(false);
  const t = TIPS[tip];
  if (!t) return null;
  return (
    <span
      style={{ position: 'relative', display: 'inline-flex', marginLeft: '0.35rem', verticalAlign: 'middle' }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={`Help${label ? `: ${label}` : ''}`}
        aria-expanded={open}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
        style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'help', display: 'inline-flex', color: 'var(--color-text-muted)' }}
      >
        <HelpCircle size={14} />
      </button>
      {open && (
        <span
          role="tooltip"
          style={{
            position: 'absolute', top: '135%', left: '50%', transform: 'translateX(-50%)', zIndex: 60,
            width: 250, maxWidth: '70vw', padding: '0.6rem 0.75rem', borderRadius: 8, textAlign: 'left',
            background: 'var(--color-surface)', border: '1px solid var(--color-border-strong)',
            boxShadow: '0 6px 24px var(--color-shadow)', fontSize: '0.78rem', lineHeight: 1.45,
            color: 'var(--color-text-primary)', fontWeight: 400, textTransform: 'none',
          }}
        >
          <span style={{ display: 'block' }}>{t.text}</span>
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
    <div role={tone === 'warn' ? 'alert' : 'status'} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', padding: '0.6rem 0.8rem', borderRadius: 8, border: `1px solid ${color}`, background: 'var(--color-surface-soft)', fontSize: '0.8rem' }}>
      <Icon size={16} style={{ color, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 180, color: 'var(--color-text-primary)' }}>{children}</div>
      {action}
    </div>
  );
};

const ClassMarker: React.FC<{ cls: number; cx: number; cy: number; r: number; hollow: boolean; color: string; onClick: () => void; title: string }> = ({ cls, cx, cy, r, hollow, color, onClick, title }) => {
  const common = {
    fill: hollow ? 'var(--color-surface)' : color, fillOpacity: hollow ? 0.9 : 0.85, stroke: color,
    strokeWidth: hollow ? 2 : 1, style: { cursor: 'pointer' } as React.CSSProperties, onClick,
  };
  if (cls === 0) return <circle cx={cx} cy={cy} r={r} {...common}><title>{title}</title></circle>;
  if (cls === 1) return <rect x={cx - r} y={cy - r} width={r * 2} height={r * 2} {...common}><title>{title}</title></rect>;
  const pts = `${cx},${cy - r * 1.2} ${cx - r * 1.1},${cy + r * 0.9} ${cx + r * 1.1},${cy + r * 0.9}`;
  return <polygon points={pts} {...common}><title>{title}</title></polygon>;
};

/* ───────────────────────────── Component ───────────────────────────── */

const DEFAULT_DATASET_NAMES: Record<string, string> = {
  moons: 'Moons Benchmark',
  circles: 'Circles Dataset',
  blobs: 'Gaussian Blobs',
  spiral: 'Spiral Dataset',
  xor: 'XOR Dataset',
  iris: 'Iris Flower',
  breast_cancer: 'Breast Cancer',
  wine: 'Wine Dataset',
  digits: 'Optical Digits (0 vs 1)',
  digits_38: 'Optical Digits (3 vs 8)',
  diabetes: 'Diabetes Clinical',
  custom_csv: 'Custom CSV',
};

const getDefaultDatasetName = (datasetType: string) =>
  DEFAULT_DATASET_NAMES[datasetType] || `${datasetType} Dataset`;

export const DataLab: React.FC<DataLabProps> = ({ dataset, setDataset, config, setConfig, onNavigateTab, advanced = false }) => {
  const { showToast } = useToast();
  const [loading, setLoading] = useState<boolean>(false);
  const [selectedPointIndex, setSelectedPointIndex] = useState<number>(0);
  const [showGuide, setShowGuide] = useState<boolean>(true);
  const [offlineMode, setOfflineMode] = useState<boolean>(false);

  // Encoding lives in the shared config so other screens can read `config.encoding`.
  const encoding: string = (config as any).encoding || 'angle';
  const setEncoding = (enc: string) => setConfig((prev) => ({ ...(prev as any), encoding: enc } as DatasetConfig));
  const encMeta = ENCODING_METADATA[encoding] || ENCODING_METADATA.angle;

  const [sourceMode, setSourceMode] = useState<'synthetic' | 'benchmark' | 'upload'>('synthetic');
  const [activeViewTab, setActiveViewTab] = useState<'scatter' | 'table' | 'statistics' | 'registry'>('scatter');
  const [registryName, setRegistryName] = useState<string>(
    () => dataset?.name || getDefaultDatasetName(config.dataset_type)
  );
  const [registryNameEdited, setRegistryNameEdited] = useState<boolean>(false);
  const [registeredVersions, setRegisteredVersions] = useState<RegisteredDatasetVersion[]>([]);
  const [registryLoading, setRegistryLoading] = useState<boolean>(false);
  const [registrySearch, setRegistrySearch] = useState<string>('');
  const [deriveConfirm, setDeriveConfirm] = useState<string | null>(null);

  // CSV ingestion
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [csvRawText, setCsvRawText] = useState<string>('');
  const [csvPreview, setCsvPreview] = useState<CSVParsedPreview | null>(null);
  const [selectedTargetCol, setSelectedTargetCol] = useState<string>('');
  const [selectedFeatureCols, setSelectedFeatureCols] = useState<string[]>([]);
  const [dimReduction, setDimReduction] = useState<'pca' | 'select' | 'none'>('pca');
  const [nComponents, setNComponents] = useState<number>(2);
  const [showPasteModal, setShowPasteModal] = useState<boolean>(false);
  const [pasteInputText, setPasteInputText] = useState<string>('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);

  // Scatter axes & table
  const [axisX, setAxisX] = useState<number>(0);
  const [axisY, setAxisY] = useState<number>(1);
  const [tablePage, setTablePage] = useState<number>(0);
  const [classFilter, setClassFilter] = useState<string>('all');
  const [splitFilter, setSplitFilter] = useState<'all' | 'train' | 'test'>('all');
  const rowsPerPage = 10;

  const fileInputRef = useRef<HTMLInputElement>(null);

  // "Settings changed" tracking
  const currentSig = makeSig(sourceMode, config);
  const [appliedSig, setAppliedSig] = useState<string | null>(() => (dataset ? makeSig('synthetic', config) : null));
  const syncRef = useRef<boolean>(false);
  useEffect(() => {
    if (syncRef.current) { setAppliedSig(currentSig); syncRef.current = false; }
  }, [currentSig]);
  const markApplied = (sig: string) => { setAppliedSig(sig); };
  const isStale = sourceMode !== 'upload' && appliedSig !== null && appliedSig !== currentSig;

  /* ── Derived data ── */
  const X = dataset?.X || [];
  const y = dataset?.y || [];
  const totalSamples = X.length;
  const featureCount = dataset?.feature_names?.length || X[0]?.length || 0;
  const featureNames: string[] = dataset?.feature_names || Array.from({ length: featureCount }, (_, i) => `x${i + 1}`);
  const selIdx = totalSamples ? Math.min(selectedPointIndex, totalSamples - 1) : 0;

  const classes = useMemo(() => Array.from(new Set(y)).sort((a, b) => a - b), [dataset?.y]);
  const classCounts = classes.map((c) => y.filter((v) => v === c).length);
  const minClassRatio = totalSamples && classCounts.length ? Math.min(...classCounts) / totalSamples : 1;
  const isImbalanced = classes.length > 1 && minClassRatio < 0.25;

  const testSet = useMemo(() => {
    const idx = (dataset as any)?.split_config?.test_indices as number[] | undefined;
    if (Array.isArray(idx) && idx.length > 0) return new Set<number>(idx);
    const testCount = dataset?.test_X?.length || 0;
    const s = new Set<number>();
    for (let i = X.length - testCount; i < X.length; i++) if (i >= 0) s.add(i);
    return s;
  }, [dataset]);
  const isTestIdx = (i: number) => testSet.has(i);

  const dataRange = useMemo(() => {
    let min = Infinity; let max = -Infinity;
    for (const r of X) for (const v of r) { if (v < min) min = v; if (v > max) max = v; }
    return totalSamples ? { min, max } : null;
  }, [dataset?.X]);

  const qubitsNeeded = qubitsFor(encoding, featureCount);
  const usesAngleRange = ANGLE_RANGE_ENCODINGS.includes(encoding);
  const rangeOk = dataRange ? dataRange.min >= -1e-6 && dataRange.max <= PI + 1e-6 : null;
  const recommendedNorm = encMeta.norm;
  const normMismatch = (config.normalization || 'minmax') !== recommendedNorm;
  const hasData = totalSamples > 0;

  const featStats = useMemo(() => {
    if (!X.length) return [];
    const bins = 10;
    return Array.from({ length: X[0].length }, (_, f) => {
      const vals = X.map((r) => r[f]);
      const min = Math.min(...vals); const max = Math.max(...vals);
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      const std = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
      const span = max - min || 1;
      const hist: Record<number, number[]> = {};
      classes.forEach((c) => { hist[c] = new Array(bins).fill(0); });
      vals.forEach((v, i) => {
        const b = Math.min(bins - 1, Math.floor(((v - min) / span) * bins));
        const c = y[i] ?? 0;
        if (hist[c]) hist[c][b] += 1;
      });
      return { min, max, mean, std, hist };
    });
  }, [dataset?.X, dataset?.y]);

  const scatterRange = useMemo(() => {
    if (!X.length) return null;
    const ax = Math.min(axisX, X[0].length - 1); const ay = Math.min(axisY, X[0].length - 1);
    const xs = X.map((r) => r[ax] ?? 0); const ys = X.map((r) => r[ay] ?? 0);
    const pad = (a: number, b: number) => { const s = (b - a) || 1; return [a - s * 0.08, b + s * 0.08]; };
    const [x0, x1] = pad(Math.min(...xs), Math.max(...xs));
    const [y0, y1] = pad(Math.min(...ys), Math.max(...ys));
    return { ax, ay, x0, x1, y0, y1 };
  }, [dataset?.X, axisX, axisY]);

  const filteredIdx = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < X.length; i++) {
      if (classFilter !== 'all' && String(y[i] ?? 0) !== classFilter) continue;
      if (splitFilter !== 'all' && (isTestIdx(i) ? 'test' : 'train') !== splitFilter) continue;
      out.push(i);
    }
    return out;
  }, [dataset, classFilter, splitFilter, testSet]);

  /* ── Data actions ── */
  const loadRegistry = async () => {
    setRegistryLoading(true);
    try {
      const list = await api.listDatasetVersions();
      setRegisteredVersions(list || []);
    } catch {
      // Backend offline: keep current list
    } finally {
      setRegistryLoading(false);
    }
  };

  useEffect(() => {
    if (!registryNameEdited) {
      setRegistryName(getDefaultDatasetName(config.dataset_type));
    }
  }, [config.dataset_type, registryNameEdited]);

  const resetViews = () => { setSelectedPointIndex(0); setTablePage(0); setAxisX(0); setAxisY(1); };

  const handleGenerate = async (cfgOverride?: DatasetConfig) => {
    const cfg = cfgOverride || config;
    const sigNow = makeSig(sourceMode, cfg);
    setLoading(true);
    setUploadError(null);
    try {
      const dsName = (registryNameEdited ? registryName.trim() : '') || getDefaultDatasetName(cfg.dataset_type);
      try {
        const reg = await api.registerDataset({
          name: dsName,
          source_type: sourceMode === 'benchmark' ? 'benchmark' : 'synthetic',
          dataset_type: cfg.dataset_type,
          n_samples: cfg.n_samples,
          noise: cfg.noise,
          n_features: cfg.n_features,
          normalization: cfg.normalization || 'minmax',
          test_split: cfg.test_split ?? 0.3,
          split_seed: cfg.split_seed ?? 42,
          stratify: cfg.stratify ?? true,
        });
        setDataset(reg);
        setOfflineMode(false);
        await loadRegistry();
        showToast(`Saved ${reg.name} v${reg.version} (seed ${reg.split_config?.split_seed ?? 42}).`, 'success', 'Data ready');
      } catch (regErr: any) {
        const { encoding: _enc, ...apiCfg } = cfg as any; // keep the UI-only field away from the generator API
        const res = await api.generateDataset(apiCfg as DatasetConfig);
        setDataset(res);
        setOfflineMode(true);
        showToast(`Data generated locally (${res.X?.length || 0} samples), but it could not be saved to the registry${regErr?.message ? `: ${regErr.message}` : ''}.`, 'info', 'Offline mode');
      }
      markApplied(sigNow);
      resetViews();
    } catch (err: any) {
      console.error(err);
      showToast(err.message || 'Could not generate data. Check your settings and try again.', 'error', 'Data error');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveCurrentToRegistry = async () => {
    if (!dataset?.X || dataset.X.length === 0) return;
    setRegistryLoading(true);
    try {
      const dsName = registryName.trim() || dataset.name || `${config.dataset_type} Dataset`;
      const reg = await api.registerDataset({
        name: dsName,
        source_type: config.dataset_type === 'custom_csv' ? 'csv' : 'sdk_import',
        X: dataset.X,
        y: dataset.y,
        normalization: config.normalization || 'none',
        test_split: config.test_split ?? 0.3,
        split_seed: config.split_seed ?? 42,
        stratify: config.stratify ?? true,
        feature_names: dataset.feature_names,
      });
      setDataset(reg);
      setOfflineMode(false);
      await loadRegistry();
      showToast(`Saved snapshot ${reg.name} v${reg.version} (${reg.data_hash}).`, 'success', 'Snapshot saved');
    } catch (err: any) {
      showToast(err.message || 'Could not save the snapshot.', 'error', 'Save failed');
    } finally {
      setRegistryLoading(false);
    }
  };

  const handleLoadRegisteredVersion = async (datasetVersionId: string) => {
    setRegistryLoading(true);
    try {
      const loaded = await api.getDatasetVersion(datasetVersionId);
      setDataset(loaded);
      setRegistryName(loaded.name);
      syncRef.current = true;
      if (loaded.preprocessing_config?.normalization) {
        setConfig((prev) => ({
          ...prev,
          normalization: loaded.preprocessing_config.normalization,
          test_split: loaded.split_config?.test_split ?? prev.test_split,
          split_seed: loaded.split_config?.split_seed ?? prev.split_seed,
          stratify: loaded.split_config?.stratify ?? prev.stratify,
        }));
      }
      markApplied(currentSig);
      resetViews();
      showToast(`Loaded ${loaded.name} v${loaded.version} (seed ${loaded.split_config?.split_seed ?? 42}).`, 'success', 'Snapshot loaded');
    } catch (err: any) {
      showToast(err.message || 'Could not load this snapshot.', 'error', 'Load failed');
    } finally {
      setRegistryLoading(false);
    }
  };

  const handleRepreprocessVersion = async (datasetVersionId: string) => {
    setDeriveConfirm(null);
    setRegistryLoading(true);
    try {
      const nextVer = await api.repreprocessDataset(datasetVersionId, {
        normalization: config.normalization || 'minmax',
        test_split: config.test_split ?? 0.3,
        split_seed: config.split_seed ?? 42,
      });
      setDataset(nextVer);
      await loadRegistry();
      showToast(`Created v${nextVer.version} (${nextVer.data_hash}).`, 'success', 'New version created');
    } catch (err: any) {
      showToast(err.message || 'Could not create a new version.', 'error', 'Error');
    } finally {
      setRegistryLoading(false);
    }
  };

  const inspectCSVText = async (text: string, fileName?: string) => {
    setLoading(true);
    setUploadError(null);
    try {
      const preview = await api.previewCSV(text);
      setCsvRawText(text);
      setCsvPreview(preview);
      if (fileName) setUploadedFileName(fileName);
      const target = preview.suggested_target || (preview.columns.length > 0 ? preview.columns[preview.columns.length - 1] : '');
      setSelectedTargetCol(target);
      const features = (preview.numeric_columns || preview.columns).filter((c: string) => c !== target);
      setSelectedFeatureCols(features.slice(0, 8));
    } catch (err: any) {
      setUploadError(err.message || 'Could not read this file. Make sure it has a header row and comma-separated numbers.');
    } finally {
      setLoading(false);
    }
  };

  const handleFile = (file: File) => {
    if (!file) return;
    setUploadedFileName(file.name);
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      if (text) inspectCSVText(text, file.name);
    };
    reader.readAsText(file);
  };
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; if (f) handleFile(f); };
  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragOver(true); };
  const handleDragLeave = () => setIsDragOver(false);
  const handleDrop = (e: React.DragEvent) => { e.preventDefault(); setIsDragOver(false); const f = e.dataTransfer.files?.[0]; if (f) handleFile(f); };

  const handleIngestCustomCSV = async (normOverride?: string) => {
    if (!csvRawText) return;
    setLoading(true);
    setUploadError(null);
    try {
      const res = await api.uploadCSV(
        csvRawText,
        selectedTargetCol || undefined,
        selectedFeatureCols.length > 0 ? selectedFeatureCols : undefined,
        normOverride || config.normalization || 'minmax',
        dimReduction,
        nComponents,
        config.test_split ?? 0.3,
      );
      setDataset(res);
      setConfig((prev) => ({ ...prev, dataset_type: 'custom_csv', ...(normOverride ? { normalization: normOverride as any } : {}) }));
      resetViews();
      showToast(`Imported ${res.X?.length || 0} rows. Use "Save snapshot" to keep this exact split.`, 'success', 'CSV ready');
    } catch (err: any) {
      setUploadError(err.message || 'Could not import this CSV. Check that the label and feature columns are numeric.');
    } finally {
      setLoading(false);
    }
  };

  const handleExportCSV = () => {
    if (!dataset || !dataset.X) return;
    const headerRow = [...featureNames, 'label', 'split'].join(',');
    const rows = dataset.X.map((pt, idx) => [...pt.map((v) => v.toFixed(5)), dataset.y[idx] ?? 0, isTestIdx(idx) ? 'test' : 'train'].join(','));
    downloadText(`qml_${config.dataset_type}_dataset.csv`, [headerRow, ...rows].join('\n'));
  };

  const fixRange = () => {
    const rec = 'minmax';
    if (sourceMode === 'upload') {
      if (csvRawText) handleIngestCustomCSV(rec);
      else setConfig((p) => ({ ...p, normalization: rec as any }));
      return;
    }
    const next = { ...config, normalization: rec } as DatasetConfig;
    setConfig(next);
    handleGenerate(next);
  };

  const switchSource = (mode: 'synthetic' | 'benchmark' | 'upload') => {
    setSourceMode(mode);
    if (mode === 'synthetic') setConfig((p) => ({ ...p, dataset_type: 'moons' }));
    if (mode === 'benchmark') setConfig((p) => ({ ...p, dataset_type: 'iris' }));
    if (mode === 'upload') setConfig((p) => ({ ...p, dataset_type: 'custom_csv' as any }));
  };

  /* ── Effects ── */
  useEffect(() => {
    loadRegistry();
    if (!dataset) handleGenerate();
  }, []);

  useEffect(() => {
    if (!showPasteModal) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowPasteModal(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showPasteModal]);

  const effectiveTab = !advanced && activeViewTab === 'registry' ? 'scatter' : activeViewTab;
  const mutedSm: React.CSSProperties = { fontSize: '0.78rem', color: 'var(--color-text-muted)' };
  const dsInfo = DATASET_INFO[config.dataset_type] || DATASET_INFO.custom_csv;

  const csvPreviewRows: any[] | null = (() => {
    const p: any = csvPreview;
    const rows = p?.preview_rows || p?.rows || p?.head || p?.sample_rows;
    return Array.isArray(rows) ? rows.slice(0, 5) : null;
  })();

  const selectedPoint = hasData ? X[selIdx] : null;
  const selectedPreview = selectedPoint && dataRange ? previewEncoding(encoding, selectedPoint, dataRange) : null;
  const encodingCircuit = selectedPoint && dataRange ? buildEncodingCircuit(encoding, selectedPoint, dataRange) : null;

  const filteredRegistry = registeredVersions.filter((v) => {
    const q = registrySearch.trim().toLowerCase();
    return !q || v.name.toLowerCase().includes(q) || String(v.dataset_version_id).toLowerCase().includes(q) || (v.data_hash || '').toLowerCase().includes(q);
  });

  const tabBtn = (id: 'scatter' | 'table' | 'statistics' | 'registry', icon: React.ReactNode, label: string, onExtra?: () => void) => (
    <button
      role="tab"
      aria-selected={effectiveTab === id}
      className={`btn btn-sm ${effectiveTab === id ? 'btn-primary' : 'btn-secondary'}`}
      style={{ padding: '0.3rem 0.6rem', fontSize: '0.8rem' }}
      onClick={() => { setActiveViewTab(id); onExtra?.(); }}
    >
      {icon}<span>{label}</span>
    </button>
  );

  /* ───────────────────────────── Render ───────────────────────────── */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Top Banner */}
      <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <h2 style={{ fontSize: '1.25rem', color: 'var(--color-text-primary)' }}>Dataset Lab</h2>
            <span className="tag-chip primary">{dsInfo.title}</span>
            {advanced && dataset?.dataset_version_id && (
              <span className="tag-chip primary" title={`Fingerprint: ${dataset.data_hash || ''}`}>
                <GitBranch size={12} />
                <span>v{dataset.version || 1} · {dataset.data_hash?.slice(0, 8)}</span>
              </span>
            )}
          </div>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
            Get your data ready for a quantum model: pick data, prepare it, then check it looks right.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>

          <span style={{ display: 'inline-flex', alignItems: 'center' }}>
            <button className="btn btn-secondary btn-sm" onClick={handleSaveCurrentToRegistry} disabled={!hasData || registryLoading}>
              <BookmarkPlus size={14} /><span>Save snapshot</span>
            </button>
            <InfoTip tip="snapshot" label="Save snapshot" />
          </span>
          <button className="btn btn-secondary btn-sm" onClick={handleExportCSV} disabled={!hasData} title="Download the prepared dataset as a CSV file">
            <Download size={14} /><span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Quick start guide */}
      {showGuide && (
        <div className="glass-panel" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Lightbulb size={18} style={{ color: 'var(--color-gold-text)', flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1, fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-text-primary)' }}>New here?</strong> Do three things: (1) choose data on the left, (2) pick how it is prepared and encoded, then press <strong>Generate data</strong>, (3) check the plots on the right. Hover any <HelpCircle size={12} style={{ verticalAlign: 'middle' }} /> icon for a plain-language explanation.
          </div>
          <button className="btn btn-secondary btn-sm" aria-label="Dismiss guide" style={{ padding: '0.2rem' }} onClick={() => setShowGuide(false)}><CloseIcon size={14} /></button>
        </div>
      )}

      {/* Status notices */}
      {(isStale || offlineMode) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
          {isStale && (
            <Notice tone="warn" action={<button className="btn btn-primary btn-sm" onClick={() => handleGenerate()} disabled={loading}>{loading ? 'Working…' : 'Generate data'}</button>}>
              Settings changed. The data and plots still show the old settings until you generate again.
            </Notice>
          )}
          {offlineMode && (
            <Notice tone="info">Offline mode: this data was created locally and is not saved to the registry. Experiments can still use it, but it can't be reloaded later.</Notice>
          )}
        </div>
      )}

      {/* Summary cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
        <div className="metric-card" style={{ borderLeft: '3px solid var(--color-primary)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="metric-card-label">Samples & balance<InfoTip tip="balance" label="Balance" /></span>
            {hasData && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{dataset?.train_X?.length || 0} train / {dataset?.test_X?.length || 0} test</span>}
          </div>
          <div className="metric-card-value" style={{ fontSize: '1.4rem' }}>
            {hasData ? totalSamples : '—'} <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', fontWeight: 500 }}>samples</span>
          </div>
          {hasData ? (
            <div style={{ marginTop: '0.5rem' }}>
              <div style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', background: 'var(--color-border)' }} aria-hidden="true">
                {classCounts.map((c, i) => <div key={i} style={{ width: `${(c / totalSamples) * 100}%`, background: CLASS_COLORS[i % CLASS_COLORS.length] }} />)}
              </div>
              <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', fontSize: '0.78rem', color: 'var(--color-text-secondary)', marginTop: '0.3rem' }}>
                {classes.map((c, i) => <span key={c}>Class {c}: {Math.round((classCounts[i] / totalSamples) * 100)}%</span>)}
              </div>
              <div style={{ fontSize: '0.78rem', marginTop: '0.3rem', color: isImbalanced ? 'var(--color-gold-text)' : 'var(--color-green-text)' }}>
                {isImbalanced ? `A class makes up only ${Math.round(minClassRatio * 100)}% of the data. Accuracy can be misleading.` : 'Classes are balanced ✓'}
              </div>
            </div>
          ) : <div style={mutedSm}>No data yet. Press Generate data.</div>}
        </div>

        <div className="metric-card" style={{ borderLeft: '3px solid var(--color-purple-fill)' }}>
          <span className="metric-card-label">Qubits needed<InfoTip tip="qubits" label="Qubits" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.4rem', color: 'var(--color-purple-text)' }}>{hasData ? qubitsNeeded : '—'}</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)', marginTop: '0.4rem' }}>
            {hasData ? (
              <>
                {featureCount} feature{featureCount === 1 ? '' : 's'} with <strong>{encMeta.label}</strong> → {qubitsNeeded} qubit{qubitsNeeded === 1 ? '' : 's'}.
                {advanced && <> The circuit works in a space of 2<sup>{qubitsNeeded}</sup> = {2 ** Math.min(qubitsNeeded, 30)} states.</>}
              </>
            ) : 'Appears once data is loaded.'}
          </div>
          {hasData && qubitsNeeded > MAX_QUBITS && (
            <div style={{ fontSize: '0.78rem', marginTop: '0.35rem', color: 'var(--color-gold-text)' }}>
              Model Lab uses at most {MAX_QUBITS} qubits, so extra features will be ignored. Reduce features with PCA or try Amplitude / Dense encoding.
            </div>
          )}
        </div>

        <div className="metric-card" style={{ borderLeft: `3px solid ${usesAngleRange && rangeOk === false ? 'var(--color-gold-text)' : 'var(--color-green-text)'}` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="metric-card-label">Value range<InfoTip tip="range" label="Value range" /></span>
            {dataRange && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{fmt(dataRange.min, 2)} to {fmt(dataRange.max, 2)}</span>}
          </div>
          {!dataRange ? <div style={mutedSm}>Appears once data is loaded.</div> : usesAngleRange ? (
            rangeOk ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginTop: '0.25rem' }}>
                  <ShieldCheck size={18} style={{ color: 'var(--color-green-text)' }} />
                  <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>Fits the rotation range [0, π]</span>
                </div>
                <div style={{ ...mutedSm, marginTop: '0.35rem' }}>Every value maps to a different angle, so nothing gets mixed up.</div>
              </>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginTop: '0.25rem' }}>
                  <AlertTriangle size={18} style={{ color: 'var(--color-gold-text)' }} />
                  <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>Values leave [0, π]</span>
                </div>
                <div style={{ ...mutedSm, marginTop: '0.35rem' }}>Angles wrap around, so different values can look the same to the circuit.</div>
                <button className="btn btn-primary btn-sm" style={{ marginTop: '0.5rem' }} onClick={fixRange} disabled={loading}>
                  <Sparkles size={13} /><span>Fix: scale to [0, π]</span>
                </button>
              </>
            )
          ) : (
            <div style={{ ...mutedSm, marginTop: '0.4rem' }}>{encMeta.label} does not read values as angles, so this range check does not apply. Recommended scaling: <strong>{NORM_LABELS[recommendedNorm]}</strong>.</div>
          )}
        </div>
      </div>

      {/* Main workspace */}
      <div className="grid-sidebar">
        {/* Left column */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          {/* 1. Source */}
          <div className="glass-panel">
            <div className="panel-header">
              <div className="panel-title">
                <Sliders size={18} style={{ color: 'var(--color-primary)' }} />
                <span>1. Choose your data</span>
                <InfoTip tip="source" label="Data source" />
              </div>
            </div>

            <div role="group" aria-label="Data source" style={{ display: 'flex', gap: '0.35rem', marginBottom: '1.25rem' }}>
              {([
                { id: 'synthetic', label: 'Generated shapes' },
                { id: 'benchmark', label: 'Real datasets' },
                { id: 'upload', label: 'My CSV file' },
              ] as const).map((m) => (
                <button key={m.id} aria-pressed={sourceMode === m.id} className={`btn btn-sm ${sourceMode === m.id ? 'btn-primary' : 'btn-secondary'}`} style={{ flex: 1, fontSize: '0.78rem', padding: '0.45rem 0.2rem' }} onClick={() => switchSource(m.id)}>
                  {m.label}
                </button>
              ))}
            </div>

            {sourceMode !== 'upload' && (
              <div className="form-group">
                <FieldLabel tip={sourceMode === 'synthetic' ? 'topology' : 'benchmark'}>{sourceMode === 'synthetic' ? 'Data shape' : 'Real dataset'}</FieldLabel>
                <select className="form-select" value={config.dataset_type} onChange={(e) => setConfig((prev) => ({ ...prev, dataset_type: e.target.value as any }))}>
                  {sourceMode === 'synthetic' ? (
                    <>
                      <option value="moons">Two Moons (recommended for beginners)</option>
                      <option value="circles">Concentric Circles</option>
                      <option value="xor">Quantum XOR</option>
                      <option value="blobs">Gaussian Blobs</option>
                      <option value="linear">Linearly Separable</option>
                    </>
                  ) : (
                    <>
                      <option value="iris">Fisher's Iris (Setosa vs Versicolor)</option>
                      <option value="breast_cancer">Wisconsin Breast Cancer</option>
                      <option value="wine">Wine Recognition</option>
                      <option value="digits">Optical Digits (0 vs 1)</option>
                      <option value="digits_38">Optical Digits (3 vs 8)</option>
                      <option value="diabetes">Diabetes Progression (Clinical)</option>
                    </>
                  )}
                </select>
                <div style={{ marginTop: '0.5rem', padding: '0.5rem 0.75rem', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-surface-soft)', fontSize: '0.78rem', lineHeight: 1.45 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.2rem' }}>
                    <strong>{dsInfo.title}</strong>
                    <span className="tag-chip" style={{ fontSize: '0.72rem' }}>{dsInfo.difficulty}</span>
                  </div>
                  <div style={{ color: 'var(--color-text-secondary)' }}>{dsInfo.plain}</div>
                </div>
                {sourceMode === 'benchmark' && (
                  <div style={{ ...mutedSm, marginTop: '0.5rem', lineHeight: 1.4 }}>
                    Real datasets have many columns, so they are squeezed to {config.n_features || 2} features with PCA (it keeps the most informative directions) to fit a {config.n_features || 2}-qubit circuit.
                  </div>
                )}

                {['iris', 'breast_cancer', 'wine', 'digits', 'digits_38', 'diabetes', 'blobs', 'linear'].includes(config.dataset_type) && (
                  <div className="form-group" style={{ marginTop: '0.75rem' }}>
                    <SliderLabel
                      tip="features"
                      title="Features (PCA components / qubits)"
                      value={`${config.n_features || 2} features`}
                    />
                    <input
                      type="range"
                      min="2"
                      max={config.dataset_type === 'iris' ? 4 : 8}
                      step="1"
                      className="range-slider"
                      aria-label="Number of features"
                      value={Math.min(config.n_features || 2, config.dataset_type === 'iris' ? 4 : 8)}
                      onChange={(e) => setConfig((prev) => ({ ...prev, n_features: Number(e.target.value) }))}
                    />
                  </div>
                )}
              </div>
            )}

            {sourceMode === 'synthetic' && (
              <>
                <div className="form-group">
                  <SliderLabel tip="samples" title="Number of samples" value={`${config.n_samples} samples`} />
                  <input type="range" min="40" max="300" step="20" className="range-slider" aria-label="Number of samples" value={config.n_samples} onChange={(e) => setConfig((prev) => ({ ...prev, n_samples: Number(e.target.value) }))} />
                </div>
                <div className="form-group">
                  <SliderLabel tip="noise" title="Noise (scatter)" value={config.noise.toFixed(2)} />
                  <input type="range" min="0.0" max="0.35" step="0.02" className="range-slider" aria-label="Noise" value={config.noise} onChange={(e) => setConfig((prev) => ({ ...prev, noise: Number(e.target.value) }))} />
                </div>
              </>
            )}

            {sourceMode === 'upload' && (
              <div>
                <input type="file" ref={fileInputRef} accept=".csv,.txt" style={{ display: 'none' }} onChange={handleFileUpload} />
                <div
                  role="button" tabIndex={0} aria-label="Upload a CSV file"
                  style={{ border: isDragOver ? '2px dashed var(--color-primary)' : '2px dashed var(--color-border-strong)', borderRadius: 10, padding: '1.5rem 1rem', textAlign: 'center', cursor: 'pointer', background: isDragOver ? 'var(--color-primary-soft)' : 'var(--color-surface-soft)', transition: 'all 0.2s ease' }}
                  onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputRef.current?.click(); } }}
                >
                  <Upload size={28} style={{ color: 'var(--color-primary)', margin: '0 auto 0.4rem auto' }} />
                  <div style={{ fontSize: '0.88rem', fontWeight: 600 }}>Drop a CSV file here or click to browse</div>
                  <div style={{ ...mutedSm, marginTop: '0.2rem' }}>{uploadedFileName || 'Needs a header row, numeric columns, and one label column.'}</div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.6rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.78rem' }} onClick={() => downloadText('sample_dataset.csv', SAMPLE_CSV)}>
                    <Download size={12} /><span>Download sample CSV</span>
                  </button>
                  <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.78rem' }} onClick={() => setShowPasteModal(true)}>
                    <FileText size={12} /><span>Paste CSV text</span>
                  </button>
                </div>

                {uploadError && (
                  <div role="alert" style={{ marginTop: '0.75rem', padding: '0.6rem', borderRadius: 6, background: 'var(--color-red-soft)', border: '1px solid var(--color-red-border)', color: 'var(--color-red-text)', fontSize: '0.8rem' }}>{uploadError}</div>
                )}

                {csvPreview && (
                  <div style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid var(--color-border)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--color-green-text)', fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.75rem' }}>
                      <CheckCircle size={15} /><span>Found {csvPreview.num_rows_estimated} rows and {csvPreview.columns.length} columns</span>
                    </div>

                    {csvPreviewRows && csvPreviewRows.length > 0 && (
                      <div style={{ overflowX: 'auto', border: '1px solid var(--color-border)', borderRadius: 8, marginBottom: '0.85rem' }}>
                        <table>
                          <thead><tr>{csvPreview.columns.map((c: string) => <th key={c}>{c}</th>)}</tr></thead>
                          <tbody>
                            {csvPreviewRows.map((row, ri) => (
                              <tr key={ri}>
                                {csvPreview.columns.map((c: string, ci: number) => (
                                  <td key={c} style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>{String(Array.isArray(row) ? row[ci] : row?.[c] ?? '')}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    <div className="form-group">
                      <FieldLabel tip="target">Label column (what to predict)</FieldLabel>
                      <select className="form-select" value={selectedTargetCol} onChange={(e) => { const t = e.target.value; setSelectedTargetCol(t); setSelectedFeatureCols((prev) => prev.filter((c) => c !== t)); }}>
                        {csvPreview.columns.map((col: string) => (
                          <option key={col} value={col}>{col}{col === csvPreview.suggested_target ? ' (detected label)' : ''}</option>
                        ))}
                      </select>
                    </div>

                    <div className="form-group">
                      <FieldLabel tip="features">Feature columns to use</FieldLabel>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem 0.9rem', maxHeight: 110, overflowY: 'auto', padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: 6 }}>
                        {(csvPreview.numeric_columns || csvPreview.columns).filter((c: string) => c !== selectedTargetCol).map((c: string) => (
                          <label key={c} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.8rem', cursor: 'pointer' }}>
                            <input type="checkbox" checked={selectedFeatureCols.includes(c)} onChange={(e) => setSelectedFeatureCols((prev) => (e.target.checked ? [...prev, c] : prev.filter((x) => x !== c)))} />
                            {c}
                          </label>
                        ))}
                      </div>
                      {selectedFeatureCols.length === 0 && <div style={{ ...mutedSm, color: 'var(--color-gold-text)', marginTop: '0.3rem' }}>No feature selected. All numeric columns will be used.</div>}
                    </div>

                    <div className="form-group">
                      <FieldLabel tip="dimred">Reduce number of features</FieldLabel>
                      <select className="form-select" value={dimReduction} onChange={(e) => setDimReduction(e.target.value as any)}>
                        <option value="pca">PCA: keep the most informative directions</option>
                        <option value="select">Keep the first features as they are</option>
                        <option value="none">Keep all features (needs more qubits)</option>
                      </select>
                    </div>

                    {dimReduction !== 'none' && (
                      <div className="form-group">
                        <FieldLabel tip="components">Features to keep (≈ qubits)</FieldLabel>
                        <input type="number" min={1} max={MAX_QUBITS} className="form-control" value={nComponents} onChange={(e) => setNComponents(Math.min(MAX_QUBITS, Math.max(1, Number(e.target.value) || 2)))} />
                      </div>
                    )}

                    <button className="btn btn-primary" style={{ width: '100%', marginTop: '0.5rem' }} onClick={() => handleIngestCustomCSV()} disabled={loading}>
                      <Sparkles size={16} /><span>{loading ? 'Importing…' : 'Import & prepare data'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 2. Preprocessing & encoding */}
          <div className="glass-panel">
            <div className="panel-header">
              <div className="panel-title">
                <Sliders size={18} style={{ color: 'var(--color-primary)' }} />
                <span>2. Prepare & encode</span>
              </div>
            </div>

            <div className="form-group">
              <FieldLabel tip="norm" right={<span className="tag-chip primary" style={{ fontSize: '0.72rem' }}>Recommended: {NORM_LABELS[recommendedNorm]}</span>}>Scale the values</FieldLabel>
              <select className="form-select" value={config.normalization} onChange={(e) => setConfig((prev) => ({ ...prev, normalization: e.target.value as any }))}>
                <option value="minmax">Min-Max [0, π]: safe for angle encodings</option>
                <option value="minmax_1">Min-Max [0, 1]</option>
                <option value="minmax_symmetric">Min-Max [-1, 1]</option>
                <option value="zscore">Z-Score (zero mean, unit spread)</option>
                <option value="norm2">L2 Unit Norm (needed for Amplitude)</option>
                <option value="none">Raw (unscaled)</option>
              </select>
            </div>

            <div className="form-group">
              <SliderLabel tip="split" title="Train / test split" value={`${Math.round((1 - (config.test_split ?? 0.3)) * 100)}% train / ${Math.round((config.test_split ?? 0.3) * 100)}% test`} />
              <input type="range" min="0.1" max="0.5" step="0.05" className="range-slider" aria-label="Test split" value={config.test_split ?? 0.3} onChange={(e) => setConfig((prev) => ({ ...prev, test_split: Number(e.target.value) }))} />
            </div>

            {advanced && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', marginBottom: '1rem' }}>
                <div>
                  <FieldLabel tip="name">Dataset name</FieldLabel>
                  <input type="text" className="form-control" value={registryName} onChange={(e) => { setRegistryName(e.target.value); setRegistryNameEdited(true); }} placeholder={getDefaultDatasetName(config.dataset_type)} />
                </div>
                <div>
                  <FieldLabel tip="seed">Split seed</FieldLabel>
                  <input type="number" className="form-control" value={config.split_seed ?? 42} onChange={(e) => setConfig((prev) => ({ ...prev, split_seed: Number(e.target.value) || 42 }))} />
                </div>
              </div>
            )}

            {/* Encoding picker */}
            <div className="form-group">
              <FieldLabel tip="encoding" right={<span className="tag-chip primary" style={{ fontSize: '0.72rem' }}>{advanced ? '12 encodings' : '3 beginner picks'}</span>}>How to load data into qubits (encoding)</FieldLabel>
              <select className="form-select" value={encoding} onChange={(e) => setEncoding(e.target.value)}>
                {advanced
                  ? ENCODING_GROUPS.map((g) => (
                      <optgroup key={g.label} label={g.label}>
                        {g.ids.map((id) => <option key={id} value={id}>{ENCODING_METADATA[id].label}: {ENCODING_METADATA[id].short}</option>)}
                      </optgroup>
                    ))
                  : Array.from(new Set([...BEGINNER_ENCODINGS, encoding])).map((id) => (
                      <option key={id} value={id}>{ENCODING_METADATA[id].label}: {ENCODING_METADATA[id].short}{id === 'angle' ? ' (start here)' : ''}</option>
                    ))}
              </select>
              {!advanced && <div style={{ ...mutedSm, marginTop: '0.35rem' }}>Switch to Advanced to see all 12 encodings.</div>}
            </div>

            {normMismatch && hasData && (
              <div style={{ marginBottom: '1rem' }}>
                <Notice tone="warn" action={<button className="btn btn-secondary btn-sm" onClick={() => setConfig((p) => ({ ...p, normalization: recommendedNorm as any }))}>Use {NORM_LABELS[recommendedNorm]}</button>}>
                  {encMeta.label} works best with <strong>{NORM_LABELS[recommendedNorm]}</strong> scaling, but you chose <strong>{NORM_LABELS[config.normalization || 'minmax']}</strong>.
                </Notice>
              </div>
            )}

            {sourceMode !== 'upload' && (
              <button className="btn btn-primary" style={{ width: '100%', marginTop: '0.4rem' }} onClick={() => handleGenerate()} disabled={loading}>
                <Sparkles size={16} /><span>{loading ? 'Generating…' : 'Generate data'}</span>
              </button>
            )}
          </div>

          {/* 3. Encoding guide */}
          <div className="glass-panel">
            <div className="panel-header">
              <div className="panel-title">
                <Lightbulb size={18} style={{ color: 'var(--color-gold-text)' }} />
                <span>Understand this encoding</span>
              </div>
              <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{encMeta.level}</span>
            </div>

            <div style={{ fontWeight: 600, fontSize: '0.95rem', marginBottom: '0.3rem' }}>{encMeta.label}</div>
            <p style={{ margin: '0 0 0.75rem', fontSize: '0.85rem', lineHeight: 1.5 }}>{encMeta.plain}</p>

            <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.25rem' }}>How it works</div>
            <ol style={{ margin: '0 0 0.75rem', paddingLeft: '1.2rem', fontSize: '0.82rem', lineHeight: 1.55, color: 'var(--color-text-secondary)' }}>
              {encMeta.steps.map((s, i) => <li key={i}>{s}</li>)}
            </ol>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.6rem', marginBottom: '0.75rem' }}>
              <div style={{ padding: '0.55rem 0.7rem', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-surface-soft)', fontSize: '0.8rem', lineHeight: 1.45 }}>
                <strong style={{ color: 'var(--color-green-text)' }}>Good for</strong><div style={{ color: 'var(--color-text-secondary)' }}>{encMeta.goodFor}</div>
              </div>
              <div style={{ padding: '0.55rem 0.7rem', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-surface-soft)', fontSize: '0.8rem', lineHeight: 1.45 }}>
                <strong style={{ color: 'var(--color-gold-text)' }}>Watch out</strong><div style={{ color: 'var(--color-text-secondary)' }}>{encMeta.watchOut}</div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
              <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Uses {encMeta.qubits}</span>
              <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{encMeta.depth}</span>
              <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{encMeta.cnot}</span>
              <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{encMeta.entangles ? 'Entangles qubits' : 'No entanglement'}</span>
              <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Scaling: {NORM_LABELS[encMeta.norm]}</span>
            </div>
            {hasData && <div style={{ ...mutedSm, marginBottom: '0.5rem' }}>With your data ({featureCount} features) this needs <strong>{qubitsNeeded} qubit{qubitsNeeded === 1 ? '' : 's'}</strong>.</div>}

            <details style={{ marginBottom: '0.5rem' }}>
              <summary style={{ cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600 }}>Show the math</summary>
              <div style={{ marginTop: '0.4rem', padding: '0.5rem 0.7rem', borderRadius: 6, background: 'var(--color-surface-soft)', fontFamily: 'var(--font-mono)', fontSize: '0.78rem', overflowX: 'auto' }}>{encMeta.formula}</div>
            </details>

            <details>
              <summary style={{ cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600 }}>Compare all encodings</summary>
              <div style={{ overflowX: 'auto', marginTop: '0.5rem', border: '1px solid var(--color-border)', borderRadius: 8 }}>
                <table>
                  <thead><tr><th>Encoding</th><th>Qubits</th><th>Entangles</th><th>Level</th></tr></thead>
                  <tbody>
                    {ENCODING_GROUPS.flatMap((g) => g.ids).map((id) => {
                      const m = ENCODING_METADATA[id];
                      return (
                        <tr key={id} style={{ background: id === encoding ? 'var(--color-primary-soft)' : 'transparent', cursor: 'pointer' }} onClick={() => setEncoding(id)}>
                          <td style={{ fontWeight: id === encoding ? 700 : 500 }}>{m.label}</td>
                          <td>{m.qubits}</td>
                          <td>{m.entangles ? 'Yes' : 'No'}</td>
                          <td>{m.level}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div style={{ ...mutedSm, marginTop: '0.3rem' }}>Click a row to select it.</div>
            </details>
          </div>
        </div>

        {/* Right column */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <div className="glass-panel">
            <div className="panel-header" style={{ marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <div className="panel-title">
                  <Database size={18} style={{ color: 'var(--color-primary)' }} />
                  <span>Look at your data</span>
                </div>
                <div role="tablist" aria-label="Data views" style={{ display: 'flex', gap: '0.25rem', background: 'var(--color-surface-soft)', padding: '0.2rem', borderRadius: 8, border: '1px solid var(--color-border)', flexWrap: 'wrap' }}>
                  {tabBtn('scatter', <Eye size={13} />, 'Plot')}
                  {tabBtn('table', <Table size={13} />, 'Table')}
                  {tabBtn('statistics', <BarChart2 size={13} />, 'Distributions')}
                  {advanced && tabBtn('registry', <GitBranch size={13} />, `Snapshots (${registeredVersions.length})`, loadRegistry)}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                {classes.map((c, i) => (
                  <span key={c} className="tag-chip" style={{ fontSize: '0.78rem', color: CLASS_COLORS[i % CLASS_COLORS.length] }}>
                    {i === 0 ? '●' : i === 1 ? '■' : '▲'} Class {c} ({classCounts[i]})
                  </span>
                ))}
              </div>
            </div>

            {!hasData && effectiveTab !== 'registry' && (
              <div style={{ padding: '2.5rem 1rem', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>
                No data yet. Choose a data source on the left and press <strong>Generate data</strong>.
              </div>
            )}

            {/* Plot */}
            {hasData && effectiveTab === 'scatter' && scatterRange && (() => {
              const L = 55; const R = 480; const T = 15; const B = 290;
              const sx = (v: number) => L + ((v - scatterRange.x0) / (scatterRange.x1 - scatterRange.x0)) * (R - L);
              const sy = (v: number) => B - ((v - scatterRange.y0) / (scatterRange.y1 - scatterRange.y0)) * (B - T);
              const ticks = [0, 1, 2, 3, 4];
              return (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.4rem', flexWrap: 'wrap' }}>
                    <span style={mutedSm}>Each dot is one sample. Click a dot to inspect it below.</span>
                    <InfoTip tip="scatter" label="Plot" />
                    {featureCount > 2 && (
                      <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: '0.4rem', alignItems: 'center', fontSize: '0.78rem' }}>
                        X <select className="form-select" style={{ width: 'auto', padding: '0.15rem 0.4rem' }} value={axisX} onChange={(e) => setAxisX(Number(e.target.value))} aria-label="X axis feature">{featureNames.map((n, i) => <option key={n + i} value={i}>{n}</option>)}</select>
                        Y <select className="form-select" style={{ width: 'auto', padding: '0.15rem 0.4rem' }} value={axisY} onChange={(e) => setAxisY(Number(e.target.value))} aria-label="Y axis feature">{featureNames.map((n, i) => <option key={n + i} value={i}>{n}</option>)}</select>
                      </span>
                    )}
                  </div>
                  <div style={{ background: 'var(--color-surface-soft)', borderRadius: 12, border: '1px solid var(--color-border)' }}>
                    <svg viewBox="0 0 500 340" style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label={`Scatter plot of ${featureNames[scatterRange.ax]} against ${featureNames[scatterRange.ay]}`}>
                      {ticks.map((t) => {
                        const vx = scatterRange.x0 + ((scatterRange.x1 - scatterRange.x0) * t) / 4;
                        const vy = scatterRange.y0 + ((scatterRange.y1 - scatterRange.y0) * t) / 4;
                        return (
                          <g key={t}>
                            <line x1={sx(vx)} y1={T} x2={sx(vx)} y2={B} stroke="var(--color-border)" strokeDasharray="3 3" />
                            <line x1={L} y1={sy(vy)} x2={R} y2={sy(vy)} stroke="var(--color-border)" strokeDasharray="3 3" />
                            <text x={sx(vx)} y={B + 14} textAnchor="middle" fill="var(--color-text-secondary)" fontSize="10" fontFamily="var(--font-mono)">{tickFmt(vx)}</text>
                            <text x={L - 6} y={sy(vy) + 3} textAnchor="end" fill="var(--color-text-secondary)" fontSize="10" fontFamily="var(--font-mono)">{tickFmt(vy)}</text>
                          </g>
                        );
                      })}
                      <text x={(L + R) / 2} y={332} textAnchor="middle" fill="var(--color-text-secondary)" fontSize="11">{featureNames[scatterRange.ax]}</text>
                      <text x={12} y={(T + B) / 2} textAnchor="middle" fill="var(--color-text-secondary)" fontSize="11" transform={`rotate(-90 12 ${(T + B) / 2})`}>{featureNames[scatterRange.ay]}</text>

                      {X.map((pt, idx) => {
                        const label = y[idx] ?? 0;
                        const ci = Math.max(0, classes.indexOf(label));
                        const cx = sx(pt[scatterRange.ax] ?? 0); const cy = sy(pt[scatterRange.ay] ?? 0);
                        const sel = idx === selIdx;
                        const test = isTestIdx(idx);
                        return (
                          <g key={idx}>
                            {sel && <circle cx={cx} cy={cy} r={13} fill="none" stroke="var(--color-primary)" strokeWidth={2} opacity={0.7} />}
                            <ClassMarker cls={ci} cx={cx} cy={cy} r={sel ? 6.5 : 4} hollow={test} color={CLASS_COLORS[ci % CLASS_COLORS.length]} onClick={() => setSelectedPointIndex(idx)}
                              title={`Sample #${idx} | ${featureNames[scatterRange.ax]}=${fmt(pt[scatterRange.ax], 2)}, ${featureNames[scatterRange.ay]}=${fmt(pt[scatterRange.ay], 2)} | Class ${label} (${test ? 'test' : 'train'})`} />
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                  <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', marginTop: '0.5rem', fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
                    <span>Filled = training data</span>
                    <span>Hollow = test data (hidden while training)</span>
                  </div>
                </div>
              );
            })()}

            {/* Table */}
            {hasData && effectiveTab === 'table' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center', fontSize: '0.8rem' }}>
                  <label style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center' }}>Class
                    <select className="form-select" style={{ width: 'auto', padding: '0.2rem 0.5rem' }} value={classFilter} onChange={(e) => { setClassFilter(e.target.value); setTablePage(0); }}>
                      <option value="all">All</option>
                      {classes.map((c) => <option key={c} value={String(c)}>Class {c}</option>)}
                    </select>
                  </label>
                  <label style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center' }}>Set
                    <select className="form-select" style={{ width: 'auto', padding: '0.2rem 0.5rem' }} value={splitFilter} onChange={(e) => { setSplitFilter(e.target.value as any); setTablePage(0); }}>
                      <option value="all">Train + test</option>
                      <option value="train">Train only</option>
                      <option value="test">Test only</option>
                    </select>
                  </label>
                </div>
                <div style={{ maxHeight: 340, overflow: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
                  <table>
                    <thead>
                      <tr>
                        <th>#</th>
                        {featureNames.slice(0, 8).map((n) => <th key={n}>{n}</th>)}
                        {featureNames.length > 8 && <th>+{featureNames.length - 8} more</th>}
                        <th>Class</th>
                        <th>Set</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredIdx.slice(tablePage * rowsPerPage, (tablePage + 1) * rowsPerPage).map((actualIdx) => {
                        const pt = X[actualIdx]; const label = y[actualIdx] ?? 0; const sel = actualIdx === selIdx;
                        const ci = Math.max(0, classes.indexOf(label));
                        return (
                          <tr key={actualIdx} style={{ background: sel ? 'var(--color-primary-soft)' : 'transparent', cursor: 'pointer' }} onClick={() => setSelectedPointIndex(actualIdx)} aria-selected={sel}>
                            <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{actualIdx}{sel && ' ★'}</td>
                            {pt.slice(0, 8).map((v, i) => <td key={i} style={{ fontFamily: 'var(--font-mono)' }}>{fmt(v, 4)}</td>)}
                            {featureNames.length > 8 && <td>…</td>}
                            <td><span className="tag-chip" style={{ fontSize: '0.75rem', color: CLASS_COLORS[ci % CLASS_COLORS.length] }}>Class {label}</span></td>
                            <td><span className="tag-chip" style={{ fontSize: '0.75rem' }}>{isTestIdx(actualIdx) ? 'Test' : 'Train'}</span></td>
                          </tr>
                        );
                      })}
                      {filteredIdx.length === 0 && <tr><td colSpan={featureNames.length + 3} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--color-text-muted)' }}>No samples match these filters.</td></tr>}
                    </tbody>
                  </table>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: 'var(--color-text-secondary)', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <span>Showing {filteredIdx.length ? tablePage * rowsPerPage + 1 : 0} – {Math.min(filteredIdx.length, (tablePage + 1) * rowsPerPage)} of {filteredIdx.length}. Click a row to inspect it below.</span>
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    <button className="btn btn-secondary btn-sm" disabled={tablePage === 0} onClick={() => setTablePage((p) => Math.max(0, p - 1))}>Previous</button>
                    <button className="btn btn-secondary btn-sm" disabled={(tablePage + 1) * rowsPerPage >= filteredIdx.length} onClick={() => setTablePage((p) => p + 1)}>Next</button>
                  </div>
                </div>
              </div>
            )}

            {/* Distributions */}
            {hasData && effectiveTab === 'statistics' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div style={{ ...mutedSm, display: 'flex', alignItems: 'center' }}>Each chart shows how a feature's values are spread, one colour per class.<InfoTip tip="stats" label="Distributions" /></div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
                  {featStats.slice(0, 8).map((s, f) => {
                    const maxCount = Math.max(1, ...classes.flatMap((c) => s.hist[c] || []));
                    const bw = 220 / 10;
                    const fits = s.min >= -1e-6 && s.max <= PI + 1e-6;
                    return (
                      <div key={f} className="metric-card" style={{ borderLeft: `3px solid ${CLASS_COLORS[f % CLASS_COLORS.length]}` }}>
                        <span className="metric-card-label">{featureNames[f]}</span>
                        <svg viewBox="0 0 220 76" style={{ width: '100%', height: 'auto', marginTop: '0.4rem' }} role="img" aria-label={`Histogram of ${featureNames[f]}`}>
                          {classes.map((c, ci) => (s.hist[c] || []).map((cnt, b) => (
                            <rect key={`${c}-${b}`} x={b * bw + 1} y={70 - (cnt / maxCount) * 64} width={bw - 2} height={(cnt / maxCount) * 64} fill={CLASS_COLORS[ci % CLASS_COLORS.length]} fillOpacity={0.5} />
                          )))}
                          <line x1="0" y1="70" x2="220" y2="70" stroke="var(--color-border-strong)" />
                          <text x="0" y="76" fontSize="7" fill="var(--color-text-secondary)">{tickFmt(s.min)}</text>
                          <text x="220" y="76" fontSize="7" textAnchor="end" fill="var(--color-text-secondary)">{tickFmt(s.max)}</text>
                        </svg>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.3rem 0.75rem', marginTop: '0.5rem', fontSize: '0.8rem' }}>
                          <span style={mutedSm}>Min <strong style={{ color: 'var(--color-text-primary)', fontFamily: 'var(--font-mono)' }}>{fmt(s.min)}</strong></span>
                          <span style={mutedSm}>Max <strong style={{ color: 'var(--color-text-primary)', fontFamily: 'var(--font-mono)' }}>{fmt(s.max)}</strong></span>
                          <span style={mutedSm}>Mean <strong style={{ color: 'var(--color-text-primary)', fontFamily: 'var(--font-mono)' }}>{fmt(s.mean)}</strong></span>
                          <span style={mutedSm}>Spread <strong style={{ color: 'var(--color-text-primary)', fontFamily: 'var(--font-mono)' }}>{fmt(s.std)}</strong></span>
                        </div>
                        {usesAngleRange && (
                          <div style={{ fontSize: '0.78rem', marginTop: '0.4rem', color: fits ? 'var(--color-green-text)' : 'var(--color-gold-text)' }}>
                            {fits ? 'Fits [0, π] ✓' : 'Outside [0, π]. Rescale before using an angle encoding.'}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {featStats.length > 8 && <div style={mutedSm}>Showing the first 8 of {featStats.length} features.</div>}
              </div>
            )}

            {/* Snapshots */}
            {effectiveTab === 'registry' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.82rem', color: 'var(--color-text-secondary)', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>Saved snapshots keep the data, scaling and split exactly as they were.<InfoTip tip="registry" label="Snapshots" /></span>
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    <input type="search" className="form-control" style={{ width: 160, padding: '0.25rem 0.5rem' }} placeholder="Search…" aria-label="Search snapshots" value={registrySearch} onChange={(e) => setRegistrySearch(e.target.value)} />
                    <button className="btn btn-secondary btn-sm" onClick={loadRegistry} disabled={registryLoading}>
                      <RefreshCw size={12} className={registryLoading ? 'animate-spin' : ''} /><span>Refresh</span>
                    </button>
                  </div>
                </div>
                <div style={{ maxHeight: 340, overflow: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
                  <table>
                    <thead><tr><th>Name</th><th>Fingerprint & seed</th><th>Split & scaling</th><th>Runs</th><th>Actions</th></tr></thead>
                    <tbody>
                      {filteredRegistry.map((ver) => {
                        const isActive = dataset?.dataset_version_id === ver.dataset_version_id;
                        const trN = ver.split_config?.train_indices?.length; const teN = ver.split_config?.test_indices?.length;
                        return (
                          <tr key={ver.dataset_version_id} style={{ background: isActive ? 'var(--color-primary-soft)' : 'transparent' }}>
                            <td>
                              <div style={{ fontWeight: 600 }}>{ver.name} <span className="tag-chip primary" style={{ fontSize: '0.72rem' }}>v{ver.version}</span></div>
                              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', fontFamily: 'var(--font-mono)' }} title={String(ver.dataset_version_id)}>…{String(ver.dataset_version_id).slice(-8)}</div>
                            </td>
                            <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
                              <div>#{ver.data_hash?.slice(0, 10)}</div>
                              <div style={{ color: 'var(--color-text-muted)' }}>seed {ver.split_config?.split_seed ?? '—'}</div>
                            </td>
                            <td style={{ fontSize: '0.78rem' }}>
                              <div>{trN != null && teN != null ? `${trN} train / ${teN} test` : '—'}</div>
                              <div style={{ color: 'var(--color-text-muted)' }}>{ver.preprocessing_config?.normalization ? NORM_LABELS[ver.preprocessing_config.normalization] || ver.preprocessing_config.normalization : '—'}</div>
                            </td>
                            <td><span className="tag-chip">{ver.run_count}</span></td>
                            <td>
                              {deriveConfirm === ver.dataset_version_id ? (
                                <div style={{ fontSize: '0.78rem', maxWidth: 220 }}>
                                  <div style={{ marginBottom: '0.3rem' }}>New version will use: {NORM_LABELS[config.normalization || 'minmax']}, {Math.round((config.test_split ?? 0.3) * 100)}% test, seed {config.split_seed ?? 42}.</div>
                                  <div style={{ display: 'flex', gap: '0.3rem' }}>
                                    <button className="btn btn-primary btn-sm" style={{ fontSize: '0.75rem' }} onClick={() => handleRepreprocessVersion(ver.dataset_version_id)}>Confirm</button>
                                    <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem' }} onClick={() => setDeriveConfirm(null)}>Cancel</button>
                                  </div>
                                </div>
                              ) : (
                                <div style={{ display: 'flex', gap: '0.35rem' }}>
                                  <button className={`btn btn-sm ${isActive ? 'btn-primary' : 'btn-secondary'}`} style={{ padding: '0.2rem 0.5rem', fontSize: '0.78rem' }} onClick={() => handleLoadRegisteredVersion(ver.dataset_version_id)}>{isActive ? 'Active' : 'Load'}</button>
                                  <button className="btn btn-secondary btn-sm" style={{ padding: '0.2rem 0.5rem', fontSize: '0.78rem' }} onClick={() => setDeriveConfirm(ver.dataset_version_id)} title="Create a new version with your current scaling and split settings">New version…</button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {filteredRegistry.length === 0 && (
                        <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: '1.5rem' }}>{registeredVersions.length === 0 ? 'No snapshots yet. Press Generate data or Save snapshot to create your first one.' : 'No snapshots match your search.'}</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Selected sample inspector */}
          {hasData && selectedPoint && (
            <div className="glass-panel">
              <div className="panel-header">
                <div className="panel-title">
                  <Cpu size={18} style={{ color: 'var(--color-purple-fill)' }} />
                  <span>Sample #{selIdx}: how it is encoded</span>
                  <InfoTip tip="selected" label="Selected sample" />
                </div>
                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                  <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Class {y[selIdx] ?? 0}</span>
                  <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{isTestIdx(selIdx) ? 'Test' : 'Train'}</span>
                  <button className="btn btn-secondary btn-sm" aria-label="Previous sample" disabled={selIdx === 0} onClick={() => setSelectedPointIndex(selIdx - 1)}>←</button>
                  <button className="btn btn-secondary btn-sm" aria-label="Next sample" disabled={selIdx >= totalSamples - 1} onClick={() => setSelectedPointIndex(selIdx + 1)}>→</button>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.4rem 1rem', flexWrap: 'wrap', fontSize: '0.82rem', marginBottom: '0.75rem' }}>
                {selectedPoint.slice(0, 8).map((v, i) => <span key={i} style={{ color: 'var(--color-text-secondary)' }}>{featureNames[i]} = <strong style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text-primary)' }}>{fmt(v, 3)}</strong></span>)}
              </div>
              <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.4rem' }}>Using {encMeta.label}</div>
              {selectedPreview && (
                <>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    {selectedPreview.rows.map((r, i) => (
                      <div key={i} style={{ fontSize: '0.8rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <span style={{ color: 'var(--color-text-secondary)' }}>{r.label}</span>
                          <span style={{ fontFamily: 'var(--font-mono)' }}>{r.value}</span>
                        </div>
                        {r.pct != null && (
                          <div style={{ height: 6, borderRadius: 3, background: 'var(--color-border)', marginTop: 3 }} aria-hidden="true">
                            <div style={{ width: `${Math.max(0, Math.min(100, r.pct))}%`, height: '100%', borderRadius: 3, background: 'var(--color-purple-fill)' }} />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  <p style={{ ...mutedSm, marginTop: '0.6rem', lineHeight: 1.45 }}>{selectedPreview.note}</p>
                </>
              )}

              {encodingCircuit && (
                <div style={{ marginTop: '0.9rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                  {/* Graphically Rich SVG Quantum Circuit */}
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem', flexWrap: 'wrap', gap: '0.4rem' }}>
                      <span style={{ fontSize: '0.82rem', fontWeight: 600 }}>
                        Quantum Circuit ({encodingCircuit.nQubits} qubit{encodingCircuit.nQubits > 1 ? 's' : ''})
                      </span>
                      <span style={{ ...mutedSm }}>Left → Right: |0⟩ → Gates → |ψ⟩</span>
                    </div>
                    {(() => {
                      const nQ = encodingCircuit.nQubits;
                      const cols = encodingCircuit.columns;
                      const colW = 86;
                      const leftPad = 56;
                      const rightPad = 42;
                      const rowH = 40;
                      const topPad = 16;
                      const svgW = Math.max(260, leftPad + cols.length * colW + rightPad);
                      const svgH = topPad * 2 + Math.max(1, nQ - 1) * rowH + 16;
                      const gateStyle = (lbl: string) => {
                        if (lbl.startsWith('RY') || lbl.startsWith('RX') || lbl.startsWith('RZ') || lbl.startsWith('P(') || lbl.startsWith('H·RY')) {
                          return { fill: 'rgba(139, 92, 246, 0.16)', stroke: '#8b5cf6', text: 'var(--color-text-primary)' };
                        }
                        if (lbl === 'H') return { fill: 'rgba(59, 130, 246, 0.16)', stroke: '#3b82f6', text: 'var(--color-text-primary)' };
                        if (lbl === 'X') return { fill: 'rgba(245, 158, 11, 0.18)', stroke: '#f59e0b', text: 'var(--color-text-primary)' };
                        if (lbl.startsWith('Amp')) return { fill: 'rgba(16, 185, 129, 0.16)', stroke: '#10b981', text: 'var(--color-text-primary)' };
                        return { fill: 'rgba(236, 72, 153, 0.15)', stroke: '#ec4899', text: 'var(--color-text-primary)' };
                      };
                      return (
                        <div style={{ overflowX: 'auto', padding: '0.5rem', borderRadius: 10, background: 'var(--color-surface-soft)', border: '1px solid var(--color-border)' }}>
                          <svg width={svgW} height={svgH} viewBox={`0 0 ${svgW} ${svgH}`} style={{ display: 'block', minWidth: svgW }} role="img" aria-label="Quantum encoding circuit diagram">
                            {/* Qubit wires & labels */}
                            {Array.from({ length: nQ }).map((_, q) => {
                              const yPos = topPad + 8 + q * rowH;
                              return (
                                <g key={`wire-${q}`}>
                                  <text x={8} y={yPos + 4} fontSize="11" fontFamily="var(--font-mono)" fill="var(--color-text-secondary)">
                                    q[{q}] |0⟩
                                  </text>
                                  <line x1={leftPad} y1={yPos} x2={svgW - rightPad + 10} y2={yPos} stroke="var(--color-border-strong)" strokeWidth={1.6} />
                                  <text x={svgW - rightPad + 14} y={yPos + 4} fontSize="11" fontFamily="var(--font-mono)" fill="var(--color-text-secondary)">
                                    |ψ⟩
                                  </text>
                                </g>
                              );
                            })}

                            {/* Gate columns */}
                            {cols.map((col, ci) => {
                              const cx = leftPad + ci * colW + colW / 2;
                              return (
                                <g key={`col-${ci}`}>
                                  {/* Entangling vertical connectors */}
                                  {col.filter((g) => g.target != null).map((g, gi) => {
                                    const y1 = topPad + 8 + g.qubit * rowH;
                                    const y2 = topPad + 8 + (g.target as number) * rowH;
                                    return <line key={`link-${gi}`} x1={cx} y1={y1} x2={cx} y2={y2} stroke="#ec4899" strokeWidth={2} />;
                                  })}
                                  {/* Gate boxes / control dots */}
                                  {col.map((g, gi) => {
                                    const cy = topPad + 8 + g.qubit * rowH;
                                    if (g.label === '●') {
                                      return <circle key={`g-${gi}`} cx={cx} cy={cy} r={5} fill="#ec4899" />;
                                    }
                                    const boxW = Math.max(36, Math.min(76, g.label.length * 7 + 14));
                                    const boxH = 26;
                                    const st = gateStyle(g.label);
                                    return (
                                      <g key={`g-${gi}`}>
                                        <rect x={cx - boxW / 2} y={cy - boxH / 2} width={boxW} height={boxH} rx={6} fill={st.fill} stroke={st.stroke} strokeWidth={1.5} />
                                        <text x={cx} y={cy + 4} textAnchor="middle" fontSize="10.5" fontWeight="600" fontFamily="var(--font-mono)" fill={st.text}>
                                          {g.label}
                                        </text>
                                      </g>
                                    );
                                  })}
                                </g>
                              );
                            })}
                          </svg>
                        </div>
                      );
                    })()}
                    <div style={{ ...mutedSm, marginTop: '0.4rem', lineHeight: 1.45 }}>
                      Each horizontal line is a qubit starting in <strong>|0⟩</strong>. Colored boxes are quantum gates applied left-to-right to turn your classical numbers into the quantum state <strong>|ψ⟩</strong>.
                    </div>
                    {advanced && (
                      <details style={{ marginTop: '0.4rem' }}>
                        <summary style={{ ...mutedSm, cursor: 'pointer' }}>OpenQASM 2.0 circuit</summary>
                        <pre style={{ marginTop: '0.35rem', padding: '0.5rem', borderRadius: 6, background: 'var(--color-surface-soft)', border: '1px solid var(--color-border)', fontSize: '0.72rem', overflowX: 'auto' }}>{encodingCircuit.qasm}</pre>
                      </details>
                    )}
                  </div>

                  {/* Quantum State Probabilities */}
                  <div>
                    <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.4rem' }}>
                      Quantum State |ψ⟩ (Top Basis Probabilities)
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                      {encodingCircuit.probabilities.map((sp) => (
                        <div key={sp.basis} style={{ fontSize: '0.78rem' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--font-mono)' }}>
                            <span>{sp.basis}</span>
                            <span>{(sp.prob * 100).toFixed(1)}%</span>
                          </div>
                          <div style={{ height: 5, borderRadius: 3, background: 'var(--color-border)', marginTop: 2 }}>
                            <div style={{ width: `${Math.max(0, Math.min(100, sp.prob * 100))}%`, height: '100%', borderRadius: 3, background: 'var(--color-primary)' }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Paste modal */}
      {showPasteModal && (
        <div
          style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'var(--color-scrim)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, backdropFilter: 'blur(4px)' }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) setShowPasteModal(false); }}
        >
          <div role="dialog" aria-modal="true" aria-label="Paste CSV text" className="glass-panel" style={{ width: '90%', maxWidth: 600, background: 'var(--color-surface)', boxShadow: '0 10px 40px var(--color-shadow)' }}>
            <div className="panel-header">
              <div className="panel-title"><FileText size={18} style={{ color: 'var(--color-primary)' }} /><span>Paste CSV text</span></div>
              <button className="btn btn-secondary btn-sm" aria-label="Close" style={{ padding: '0.2rem' }} onClick={() => setShowPasteModal(false)}><CloseIcon size={16} /></button>
            </div>
            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', marginBottom: '0.75rem' }}>Paste comma-separated rows with a header line (for example from Excel or a paper).</p>
            <textarea
              autoFocus rows={8} className="form-control" aria-label="CSV text"
              style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}
              placeholder={'feature1,feature2,feature3,label\n1.2,0.4,2.1,0\n2.3,1.8,0.9,1\n0.8,0.2,1.5,0'}
              value={pasteInputText} onChange={(e) => setPasteInputText(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                <span style={mutedSm}>{pasteInputText.trim() ? `${Math.max(0, pasteInputText.trim().split('\n').length - 1)} data rows` : 'Nothing pasted yet'}</span>
                <button className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem' }} onClick={() => setPasteInputText(SAMPLE_CSV)}>Use sample</button>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button className="btn btn-secondary btn-sm" onClick={() => setShowPasteModal(false)}>Cancel</button>
                <button className="btn btn-primary btn-sm" disabled={!pasteInputText.trim()} onClick={() => { const t = pasteInputText; setShowPasteModal(false); setPasteInputText(''); inspectCSVText(t, 'pasted_dataset.csv'); }}>Preview</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Next steps with readiness checklist */}
      {hasData && onNavigateTab && (() => {
        const checks = [
          { ok: !isStale, text: isStale ? 'Settings changed since the data was generated' : 'Data matches your settings' },
          { ok: !isImbalanced, text: isImbalanced ? 'Classes are imbalanced' : 'Classes are balanced' },
          { ok: !usesAngleRange || rangeOk === true, text: !usesAngleRange ? `Scaling: ${NORM_LABELS[config.normalization || 'minmax']}` : rangeOk ? 'Values fit the rotation range [0, π]' : 'Values leave [0, π]' },
          { ok: qubitsNeeded <= MAX_QUBITS, text: qubitsNeeded <= MAX_QUBITS ? `${qubitsNeeded} qubit${qubitsNeeded === 1 ? '' : 's'} needed` : `${qubitsNeeded} qubits needed (Model Lab uses at most ${MAX_QUBITS})` },
          { ok: !!dataset?.dataset_version_id && !offlineMode, text: dataset?.dataset_version_id && !offlineMode ? 'Split is saved as a snapshot' : 'Not saved as a snapshot' },
        ];
        const passed = checks.filter((c) => c.ok).length;
        const allGood = passed === checks.length;
        return (
          <div className="workflow-next-steps-card glass-panel" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1rem 1.25rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div>
                <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 600 }}>Readiness check</h4>
                <p style={{ margin: '0.2rem 0 0', ...mutedSm }}>
                  {totalSamples} samples, {featureCount} features · {passed} of {checks.length} checks passed
                </p>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {usesAngleRange && rangeOk === false && (
                  <button className="btn btn-secondary btn-sm" onClick={fixRange} disabled={loading}><Sparkles size={14} /><span>Fix range</span></button>
                )}
                {isStale && (
                  <button className="btn btn-secondary btn-sm" onClick={() => handleGenerate()} disabled={loading}><RefreshCw size={14} /><span>Generate data</span></button>
                )}
                {!offlineMode && !dataset?.dataset_version_id && (
                  <button className="btn btn-secondary btn-sm" onClick={handleSaveCurrentToRegistry} disabled={registryLoading}><BookmarkPlus size={14} /><span>Save snapshot</span></button>
                )}
                <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('tuninglab')}>
                  <Sliders size={14} /><span>Find best settings</span>
                </button>
                <button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('modellab')}>
                  <Cpu size={14} /><span>Continue to Model Lab</span><ArrowRight size={14} />
                </button>
              </div>
            </div>

            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.5rem' }}>
              {checks.map((c, i) => (
                <li
                  key={i}
                  style={{
                    display: 'flex', gap: '0.5rem', alignItems: 'center', padding: '0.5rem 0.7rem', borderRadius: 8,
                    border: `1px solid ${c.ok ? 'var(--color-border)' : 'var(--color-gold-text)'}`,
                    background: 'var(--color-surface-soft)', fontSize: '0.82rem',
                    color: c.ok ? 'var(--color-text-secondary)' : 'var(--color-text-primary)',
                  }}
                >
                  {c.ok
                    ? <CheckCircle size={15} style={{ color: 'var(--color-green-text)', flexShrink: 0 }} />
                    : <AlertTriangle size={15} style={{ color: 'var(--color-gold-text)', flexShrink: 0 }} />}
                  <span>{c.text}</span>
                </li>
              ))}
            </ul>

            <div style={{ ...mutedSm, borderTop: '1px solid var(--color-border)', paddingTop: '0.6rem' }}>
              Encoding: <strong>{encMeta.label}</strong>. {allGood ? 'Everything looks ready.' : 'You can still continue if something above is flagged.'}
            </div>
          </div>
        );
      })()}
    </div>
  );
};