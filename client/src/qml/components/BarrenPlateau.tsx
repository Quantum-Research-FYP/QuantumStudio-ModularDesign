import React, { useState, useEffect, useRef } from 'react';
import { api } from '../services/api';
import { BarrenPlateauPoint, TabType } from '../types';
import {
  TrendingDown, AlertTriangle, ShieldCheck, RefreshCw, Info, HelpCircle, CheckCircle, Lightbulb,
  X as CloseIcon, ArrowRight, Cpu,
} from 'lucide-react';

interface BarrenPlateauProps {
  /** Optional: the number of qubits in the user's own model, so the page can show where it sits on the curve. */
  modelQubits?: number;
  trainabilityTarget?: {
    modelType: string;
    ansatz?: string;
    nQubits: number;
    reps?: number;
    entanglement?: string;
  } | null;
  onClearTarget?: () => void;
  onNavigateTab?: (tab: TabType) => void;
  advanced?: boolean;
}

/* ───────────────────────────── Content ───────────────────────────── */

const PRIMARY = 'var(--primary, var(--color-primary))';
const MUTED = 'var(--text-muted, var(--color-text-muted))';
const CORAL = 'var(--coral, var(--color-red-text))';
const GREEN = 'var(--emerald, var(--color-green-text))';
const AMBER = 'var(--amber, var(--color-gold-text))';
const SHOT_NOISE_GUIDE = 0.03;

const PRESETS: Record<string, { label: string; hint: string; qubits: number; samples: number }> = {
  quick: { label: 'Quick', hint: 'Up to 6 qubits with few parameter samples. Fast but rough.', qubits: 6, samples: 20 },
  standard: { label: 'Standard', hint: 'Up to 8 qubits with a fair number of parameter samples.', qubits: 8, samples: 30 },
  thorough: { label: 'Thorough', hint: 'Up to 10 qubits with many parameter samples. Slower but smoother.', qubits: 10, samples: 50 },
};

const TIPS: Record<string, string> = {
  mode: 'Beginner shows the key result and advice. Advanced also shows the number of samples, the full data table and reference formulas.',
  plateau: 'A barren plateau is a flat area in the training landscape. The circuit\'s score barely changes when you adjust its angles, so training cannot tell which direction is better.',
  variance: 'The server returns one variance series for a single-qubit Z cost. It does not return separate local- and global-cost series.',
  typicalGradient: 'The square root of the variance. The 0.05 and 0.01 bands are rough signal-size guides, not trainability limits; actual training also depends on the circuit, optimizer, data and shot budget.',
  shotNoise: `For scale, 1,000 shots can produce gradient-estimation noise around ${SHOT_NOISE_GUIDE} in a simple estimate. The server does not simulate finite-shot noise here, so this is only a comparison guide.`,
  qubits: 'The largest number of qubits to test. The sweep starts small and goes up to this number. Bigger sweeps take longer.',
  samples: 'How many random parameter settings are sampled for each qubit count. More samples can smooth the estimate but take longer.',
  precision: 'This is a rough relative sampling-error estimate for the Qiskit calculation, assuming gradient samples are approximately bell-shaped. It is not a confidence interval.',
  reference: 'Dashed lines are illustrative global- and local-cost trend references anchored at the first returned point. They are not additional server measurements.',
  global: 'The global-cost curve is a theoretical reference only. The server calculates the variance for a single-qubit Z cost.',
  local: 'The server uses a single-qubit Z cost. The dashed local-cost curve is only a slow-decline reference, not a separate returned result.',
  decay: 'This is the fitted variance ratio per added qubit across the returned points. It is descriptive and does not by itself prove a barren plateau.',
};

/* ───────────────────────────── Helpers ───────────────────────────── */

const SUP: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻' };
const supNum = (n: number) => String(n).split('').map((c) => SUP[c] || c).join('');
const sci = (v: number) => (Number.isFinite(v) ? v.toExponential(2) : '—');
const fix = (v: number, d = 3) => (Number.isFinite(v) ? String(+v.toFixed(d)) : '—');

const estimateDecay = (pts: BarrenPlateauPoint[]): number | null => {
  const valid = pts.filter((p) => p.variance > 0 && Number.isFinite(p.variance));
  if (valid.length < 3) return null;
  const xs = valid.map((p) => p.qubits); const ys = valid.map((p) => Math.log(p.variance));
  const n = xs.length; const mx = xs.reduce((a, b) => a + b, 0) / n; const my = ys.reduce((a, b) => a + b, 0) / n;
  const num = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0); const den = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
  return den === 0 ? null : Math.exp(num / den);
};

const classify = (typical: number): { tone: 'ok' | 'mid' | 'bad'; label: string } => {
  if (typical >= 0.05) return { tone: 'ok', label: 'Larger gradient signal' };
  if (typical >= 0.01) return { tone: 'mid', label: 'Weaker gradient signal' };
  return { tone: 'bad', label: 'Very small gradient signal' };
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
        <span role="tooltip" style={{ position: 'absolute', top: '135%', left: '50%', transform: 'translateX(-50%)', zIndex: 60, width: 250, maxWidth: '70vw', padding: '0.55rem 0.75rem', borderRadius: 8, textAlign: 'left', background: 'var(--color-surface)', border: '1px solid var(--color-border-strong)', boxShadow: '0 6px 24px var(--color-shadow)', fontSize: '0.78rem', lineHeight: 1.45, color: 'var(--color-text-primary)', fontWeight: 400, textTransform: 'none' }}>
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

const VariancePlot: React.FC<{ points: BarrenPlateauPoint[]; showGlobalRef: boolean; showLocalRef: boolean; modelQubits?: number }> = ({ points, showGlobalRef, showLocalRef, modelQubits }) => {
  const [hover, setHover] = useState<number | null>(null);
  const analysisLabel = points.some((point) => point.real_qiskit === false)
    ? 'Includes approximate fallback'
    : points.every((point) => point.real_qiskit === true)
      ? 'Qiskit statevector result'
      : 'Server result';
  const W = 560; const H = 300; const L = 62; const R = 540; const T = 14; const B = 252;
  const qs = points.map((p) => p.qubits);
  const qMin = Math.min(...qs); const qMax = Math.max(...qs);
  const p0 = points[0];
  const globalRef = (q: number) => p0.variance * Math.pow(2, -(q - p0.qubits));
  const localRef = (q: number) => p0.variance * (p0.qubits / q);
  const allVals = [
    ...points.map((p) => Math.max(p.variance, 1e-12)),
    ...(showGlobalRef ? points.map((p) => globalRef(p.qubits)) : []),
    ...(showLocalRef ? points.map((p) => localRef(p.qubits)) : []),
  ].filter((v) => v > 0);
  const logMax = Math.ceil(Math.log10(Math.max(...allVals)));
  const logMin = Math.floor(Math.log10(Math.min(...allVals)));
  const span = Math.max(1, logMax - logMin);
  const step = span > 8 ? 2 : 1;
  const sx = (q: number) => L + (qMax === qMin ? 0.5 : (q - qMin) / (qMax - qMin)) * (R - L);
  const sy = (v: number) => T + ((logMax - Math.log10(Math.max(v, 1e-12))) / span) * (B - T);
  const line = (f: (p: BarrenPlateauPoint) => number) => points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.qubits).toFixed(1)} ${sy(f(p)).toFixed(1)}`).join(' ');
  const decades: number[] = [];
  for (let e = logMax; e >= logMin; e -= step) decades.push(e);
  const shown = hover !== null ? points[hover] : null;
  return (
    <div>
      <div style={{ minHeight: '1.4rem', fontSize: '0.8rem', fontFamily: 'var(--font-mono)', color: 'var(--color-text-secondary)', marginBottom: '0.3rem' }}>
        {shown ? `${shown.qubits} qubits: variance ${sci(shown.variance)}, typical gradient ${fix(Math.sqrt(shown.variance))}` : 'Hover over the chart to read exact values.'}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block', background: 'var(--color-surface-soft)', borderRadius: 12, border: '1px solid var(--color-border)' }}
        role="img" aria-label={`Gradient variance against qubit count from ${qMin} to ${qMax} qubits, on a logarithmic scale. Variance falls from ${sci(points[0].variance)} to ${sci(points[points.length - 1].variance)}.`}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - rect.left) / rect.width) * W;
          let best = 0; let bd = Infinity;
          points.forEach((p, i) => { const d = Math.abs(sx(p.qubits) - px); if (d < bd) { bd = d; best = i; } });
          setHover(best);
        }}
        onMouseLeave={() => setHover(null)}
      >
        {decades.map((e) => (
          <g key={e}>
            <line x1={L} y1={sy(Math.pow(10, e))} x2={R} y2={sy(Math.pow(10, e))} stroke="var(--color-border)" strokeDasharray="3 3" />
            <text x={L - 8} y={sy(Math.pow(10, e)) + 4} textAnchor="end" fontSize="11" fill="var(--color-text-secondary)">{`10${supNum(e)}`}</text>
          </g>
        ))}
        {points.map((p) => <text key={p.qubits} x={sx(p.qubits)} y={B + 18} textAnchor="middle" fontSize="11" fill="var(--color-text-secondary)">{p.qubits}</text>)}
        <text x={(L + R) / 2} y={H - 6} textAnchor="middle" fontSize="12" fill="var(--color-text-secondary)">Number of qubits</text>
        <text x={14} y={(T + B) / 2} textAnchor="middle" fontSize="12" fill="var(--color-text-secondary)" transform={`rotate(-90 14 ${(T + B) / 2})`}>Gradient variance (log scale)</text>

        {typeof modelQubits === 'number' && modelQubits >= qMin && modelQubits <= qMax && (
          <g>
            <line x1={sx(modelQubits)} y1={T} x2={sx(modelQubits)} y2={B} stroke={GREEN} strokeWidth="1.5" strokeDasharray="5 4" />
            <text x={sx(modelQubits) + 5} y={T + 12} fontSize="11" fill={GREEN}>Your model</text>
          </g>
        )}

        {showGlobalRef && <path d={line((p) => globalRef(p.qubits))} fill="none" stroke={CORAL} strokeWidth="1.5" strokeDasharray="5 4" opacity="0.7" />}
        {showLocalRef && <path d={line((p) => localRef(p.qubits))} fill="none" stroke={PRIMARY} strokeWidth="1.5" strokeDasharray="5 4" opacity="0.7" />}
        <path d={line((p) => p.variance)} fill="none" stroke={CORAL} strokeWidth="3" />
        {points.map((p, i) => <circle key={p.qubits} cx={sx(p.qubits)} cy={sy(p.variance)} r={hover === i ? 7 : 5} fill={CORAL} stroke="var(--color-surface)" strokeWidth="2" />)}
      </svg>

      <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', marginTop: '0.6rem', fontSize: '0.8rem' }}>
        <span style={{ color: CORAL, display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}><span style={{ width: 16, height: 3, background: CORAL }} /> {analysisLabel} (single-qubit Z cost)<InfoTip tip="global" label="Cost details" /></span>
        {showGlobalRef && <span style={{ color: CORAL, opacity: 0.8 }}>┅ Reference: global-cost halving</span>}
        {showLocalRef && <span style={{ color: PRIMARY }}>┅ Reference: local-cost slow decline<InfoTip tip="local" label="Local-cost reference" /></span>}
        {typeof modelQubits === 'number' && modelQubits >= qMin && modelQubits <= qMax && <span style={{ color: GREEN }}>┅ Your model's size</span>}
      </div>
    </div>
  );
};

/* ───────────────────────────── Component ───────────────────────────── */

export const BarrenPlateau: React.FC<BarrenPlateauProps> = ({ modelQubits, trainabilityTarget, onClearTarget, onNavigateTab, advanced = false }) => {
  const [showGuide, setShowGuide] = useState<boolean>(true);
  const [maxQubits, setMaxQubits] = useState<number>(8);
  const [samples, setSamples] = useState<number>(30);
  const [loading, setLoading] = useState<boolean>(false);
  const [elapsed, setElapsed] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [points, setPoints] = useState<BarrenPlateauPoint[]>([]);
  const [ranWith, setRanWith] = useState<{ qubits: number; samples: number } | null>(null);
  const [showGlobalRef, setShowGlobalRef] = useState<boolean>(true);
  const [showLocalRef, setShowLocalRef] = useState<boolean>(true);
  const tokenRef = useRef<number>(0);

  const handleSweep = async () => {
    const token = ++tokenRef.current;
    const cfg = { qubits: maxQubits, samples };
    setLoading(true);
    setError(null);
    try {
      const res = await api.analyzeBarrenPlateau(cfg.qubits, cfg.samples);
      if (tokenRef.current !== token) return;
      const sorted = [...(res || [])].sort((a, b) => a.qubits - b.qubits);
      setPoints(sorted);
      setRanWith(cfg);
    } catch (err: any) {
      if (tokenRef.current === token) setError(err?.message || 'The sweep failed. Try fewer qubits or fewer samples.');
    } finally {
      if (tokenRef.current === token) setLoading(false);
    }
  };

  const stopWaiting = () => { tokenRef.current += 1; setLoading(false); };

  useEffect(() => { handleSweep(); }, []);

  useEffect(() => {
    if (!loading) { setElapsed(0); return; }
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [loading]);

  /* ── Derived ── */
  const stale = !!ranWith && (ranWith.qubits !== maxQubits || ranWith.samples !== samples);
  const last = points.length ? points[points.length - 1] : null;
  const first = points.length ? points[0] : null;
  const decay = estimateDecay(points);
  const lastTypical = last ? Math.sqrt(Math.max(last.variance, 0)) : null;
  const overall = lastTypical !== null ? classify(lastTypical) : null;
  const precisionPct = Math.round(Math.sqrt(2 / Math.max(1, (ranWith?.samples ?? samples) - 1)) * 100);
  const modelPoint = typeof modelQubits === 'number' ? points.find((p) => p.qubits === modelQubits) : undefined;
  const modelClass = modelPoint ? classify(Math.sqrt(Math.max(modelPoint.variance, 0))) : null;
  const toneColor = (t?: 'ok' | 'mid' | 'bad') => (t === 'ok' ? GREEN : t === 'mid' ? AMBER : CORAL);
  const activePreset = Object.entries(PRESETS).find(([, p]) => p.qubits === maxQubits && p.samples === samples)?.[0];
  const mutedSm: React.CSSProperties = { fontSize: '0.78rem', color: MUTED };

  /* ───────────────────────────── Render ───────────────────────────── */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Header */}
      <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ fontSize: '1.2rem', margin: 0 }}>Trainability Check (Barren Plateaus)</h2>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
            Find out how quickly training signals fade as quantum circuits get bigger, so you know how many qubits you can realistically train.
          </p>
        </div>
      </div>

      {trainabilityTarget ? (
        <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', borderLeft: '4px solid var(--color-primary)' }}>
          <div style={{ fontSize: '0.84rem' }}>
            <strong>Checking Model from Model Lab:</strong>{' '}
            <span className="tag-chip primary" style={{ fontSize: '0.74rem' }}>{trainabilityTarget.modelType.toUpperCase()}</span>{' '}
            {trainabilityTarget.ansatz && <span className="tag-chip" style={{ fontSize: '0.74rem' }}>{trainabilityTarget.ansatz}</span>}{' '}
            <span className="tag-chip" style={{ fontSize: '0.74rem' }}>{trainabilityTarget.nQubits} qubits</span>{' '}
            {trainabilityTarget.reps != null && <span className="tag-chip" style={{ fontSize: '0.74rem' }}>{trainabilityTarget.reps} layers</span>}{' '}
            {trainabilityTarget.entanglement && <span className="tag-chip" style={{ fontSize: '0.74rem' }}>{trainabilityTarget.entanglement}</span>}
          </div>
          {onClearTarget && (
            <button className="btn btn-secondary btn-sm" onClick={onClearTarget}>Use Default Check</button>
          )}
        </div>
      ) : (
        <div className="glass-panel" style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>
          <strong>Default Trainability Check:</strong> Scanning gradient variance across 2 to {maxQubits} qubits. (Click <em>Analyze trainability</em> in Model Lab to check a specific model.)
        </div>
      )}

      {showGuide && (
        <div className="glass-panel" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Lightbulb size={18} style={{ color: 'var(--color-gold-text)', flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1, fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-text-primary)' }}>What is a barren plateau?</strong> When a circuit is trained, the app looks at how its score changes as the angles change. In big, random circuits that change becomes almost zero everywhere, so training gets stuck on a flat area. This page examines gradient variance as the qubit count increases.<InfoTip tip="plateau" label="Barren plateau" />
            <div style={{ marginTop: '0.4rem' }}>When Qiskit is available, the server samples random parameter values for a fixed two-repetition EfficientSU2 ansatz, from 2 qubits to the selected maximum. It calculates gradients for a single-qubit Z cost; this is not a depth sweep or an analysis of your trained model. Otherwise, the server labels its approximate fallback results.</div>
          </div>
          <button className="btn btn-secondary btn-sm" aria-label="Dismiss guide" style={{ padding: '0.2rem' }} onClick={() => setShowGuide(false)}><CloseIcon size={14} /></button>
        </div>
      )}

      {points.some((point) => point.real_qiskit === false) && (
        <Notice tone="info">
          One or more qubit counts use approximate fallback values rather than Qiskit statevector calculations; sampling precision is not estimated for those points.
        </Notice>
      )}

      {error && <Notice tone="warn" action={<button className="btn btn-secondary btn-sm" onClick={handleSweep} disabled={loading}>Try again</button>}>{error}</Notice>}

      <div className="grid-sidebar">
        {/* Controls */}
        <div className="glass-panel" style={{ minWidth: 0 }}>
          <div className="panel-header">
            <div className="panel-title"><TrendingDown size={18} style={{ color: CORAL }} /><span>Sweep settings</span></div>
          </div>

          <div className="form-group">
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: '0.4rem' }}><label className="form-label" style={{ margin: 0 }}>Preset</label></div>
            <div role="group" aria-label="Preset" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.4rem' }}>
              {Object.entries(PRESETS).map(([id, p]) => (
                <button key={id} aria-pressed={activePreset === id} title={p.hint} className={`btn btn-sm ${activePreset === id ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '0.78rem', minWidth: 0 }} onClick={() => { setMaxQubits(p.qubits); setSamples(p.samples); }}>{p.label}</button>
              ))}
            </div>
            <div style={{ ...mutedSm, marginTop: '0.35rem' }}>{activePreset ? PRESETS[activePreset].hint : 'Custom settings.'}</div>
          </div>

          {advanced && (
            <>
              <div className="form-group">
                <div className="slider-label-row">
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>Largest qubit count to test<InfoTip tip="qubits" label="Qubit count" /></span>
                  <span className="slider-val-badge">{maxQubits} qubits</span>
                </div>
                <input type="range" min="4" max="12" step="1" className="range-slider" aria-label="Largest qubit count" value={maxQubits} onChange={(e) => setMaxQubits(Number(e.target.value))} />
              </div>
              <div className="form-group">
                <div className="slider-label-row">
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>Random parameter samples per qubit count<InfoTip tip="samples" label="Samples" /></span>
                  <span className="slider-val-badge">{samples}</span>
                </div>
                <input type="range" min="10" max="60" step="10" className="range-slider" aria-label="Samples per qubit count" value={samples} onChange={(e) => setSamples(Number(e.target.value))} />
                <div style={{ ...mutedSm, marginTop: '0.35rem', display: 'flex', alignItems: 'center' }}>
                  {points.length === 0
                    ? 'Run a Qiskit sweep to estimate sampling error.'
                    : points.every((point) => point.real_qiskit === true)
                      ? `Approx. sampling error: ±${precisionPct}% (Gaussian assumption).`
                      : 'Not estimated for fallback or unmarked results.'}
                  <InfoTip tip="precision" label="Precision" />
                </div>
              </div>
            </>
          )}

          {stale && <div style={{ margin: '0.5rem 0' }}><Notice tone="info">Settings changed. The chart still shows the previous sweep until you run it again.</Notice></div>}

          <button className="btn btn-primary" style={{ width: '100%', marginTop: '0.5rem' }} onClick={handleSweep} disabled={loading}>
            {loading ? <RefreshCw size={16} className="animate-spin" /> : <TrendingDown size={16} />}
            <span>{loading ? `Analyzing… ${elapsed}s` : 'Run the sweep'}</span>
          </button>
          {loading && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginTop: '0.5rem', flexWrap: 'wrap' }}>
              <span style={mutedSm}>Larger sweeps take longer.</span>
              <button className="btn btn-secondary btn-sm" onClick={stopWaiting}>Stop waiting</button>
            </div>
          )}

          {/* Signal guide from the returned variance */}
          {overall && last && lastTypical !== null && (
            <div style={{ marginTop: '1.25rem', padding: '1rem', borderRadius: 8, border: `1px solid ${toneColor(overall.tone)}`, background: 'var(--color-surface-soft)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: toneColor(overall.tone), fontWeight: 600, fontSize: '0.9rem', marginBottom: '0.4rem' }}>
                {overall.tone === 'ok' ? <ShieldCheck size={16} /> : <AlertTriangle size={16} />}
                <span>At {last.qubits} qubits: {overall.label}</span>
              </div>
              <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', lineHeight: 1.5, margin: 0 }}>
                The typical gradient is about <strong>{fix(lastTypical)}</strong>.<InfoTip tip="typicalGradient" label="Typical gradient" />{' '}
                {overall.tone === 'ok' && `This is above the rough noise reference for about 1,000 shots (${SHOT_NOISE_GUIDE}), but it does not guarantee successful training.`}
                {overall.tone === 'mid' && 'This falls between the guide bands; finite-shot noise and optimization choices may matter.'}
                {overall.tone === 'bad' && 'This is below the rough noise reference, so finite-shot gradient estimates may be noise-sensitive.'}
                <InfoTip tip="shotNoise" label="Measurement noise" />
              </p>
              {decay !== null && (
                <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', lineHeight: 1.5, margin: '0.5rem 0 0' }}>
                  Each extra qubit multiplies the variance by about <strong>{fix(decay, 2)}</strong>.<InfoTip tip="decay" label="Decay per qubit" />{' '}
                  {decay <= 0.7 ? 'That is a rapid decline across this sweep; it does not by itself establish a barren plateau.' : 'That is a slower decline across this sweep.'}
                </p>
              )}
              {typeof modelQubits === 'number' && (
                <p style={{ fontSize: '0.8rem', lineHeight: 1.5, margin: '0.5rem 0 0', color: modelClass ? toneColor(modelClass.tone) : MUTED }}>
                  {modelPoint && modelClass
                    ? `Your model uses ${modelQubits} qubits: ${modelClass.label.toLowerCase()} (typical gradient ${fix(Math.sqrt(modelPoint.variance))}).`
                    : `Your model uses ${modelQubits} qubits, which is outside this sweep (${first?.qubits} to ${last.qubits}).`}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Plot + advice */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', minWidth: 0 }}>
          <div className="glass-panel">
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <div className="panel-title"><TrendingDown size={18} style={{ color: CORAL }} /><span>Gradient variance as circuits grow</span><InfoTip tip="variance" label="Gradient variance" /></div>
              <span className="tag-chip purple" style={{ fontSize: '0.75rem' }}>Log scale</span>
            </div>

            {points.length > 1 ? (
              <>
                <VariancePlot points={points} showGlobalRef={showGlobalRef} showLocalRef={showLocalRef} modelQubits={modelQubits} />
                <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', marginTop: '0.75rem', fontSize: '0.8rem', alignItems: 'center' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>Reference lines<InfoTip tip="reference" label="Reference lines" />:</span>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}><input type="checkbox" checked={showGlobalRef} onChange={(e) => setShowGlobalRef(e.target.checked)} />Halves per qubit</label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}><input type="checkbox" checked={showLocalRef} onChange={(e) => setShowLocalRef(e.target.checked)} />Local cost (slow decline)</label>
                </div>
                <div style={{ ...mutedSm, marginTop: '0.5rem', lineHeight: 1.5 }}>
                  The solid line is measured. The dashed lines are what theory predicts, anchored at the first measured point. They are trends, not measurements.
                </div>
              </>
            ) : (
              <div style={{ padding: '2.5rem 1rem', textAlign: 'center', color: MUTED, lineHeight: 1.5 }}>
                {loading ? `Measuring… ${elapsed}s` : points.length === 1 ? 'The sweep returned only one point, so there is no curve to draw. Try a larger qubit count.' : <>No results yet. Press <strong>Run the sweep</strong>.</>}
              </div>
            )}
          </div>

          {advanced && points.length > 0 && (
            <div className="glass-panel">
              <div className="panel-header"><div className="panel-title"><span>Returned values</span></div></div>
              <div style={{ overflowX: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
                <table>
                  <thead><tr><th>Qubits</th><th>Variance</th><th>Typical gradient</th><th>Change from previous</th></tr></thead>
                  <tbody>
                    {points.map((p, i) => (
                      <tr key={p.qubits}>
                        <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{p.qubits}</td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{sci(p.variance)}</td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{fix(Math.sqrt(Math.max(p.variance, 0)))}</td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{i === 0 || points[i - 1].variance <= 0 ? '—' : `× ${fix(p.variance / points[i - 1].variance, 2)}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div style={{ ...mutedSm, marginTop: '0.5rem', lineHeight: 1.5 }}>The global-cost reference halves per added qubit, while the local-cost reference declines more slowly. Both are illustrative curves anchored to the first result; neither is a second server measurement.</div>
            </div>
          )}

          {/* Advice */}
          <div className="glass-panel">
            <div className="panel-header">
              <div className="panel-title"><ShieldCheck size={18} style={{ color: GREEN }} /><span>What you can do about it</span></div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
              <div className="metric-card">
                <span className="metric-card-label" style={{ color: PRIMARY }}>1. Use fewer qubits and layers</span>
                <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', marginTop: '0.4rem', lineHeight: 1.5 }}>The simplest fix. Keep the circuit as small and shallow as your data allows. Very deep random circuits behave like fully random ones, which is when gradients vanish.</p>
                {onNavigateTab && <div style={{ ...mutedSm, marginTop: '0.4rem' }}>In Model Lab: lower <strong>Circuit layers</strong> and use <strong>Linear</strong> entanglement.</div>}
              </div>
              <div className="metric-card">
                <span className="metric-card-label" style={{ color: 'var(--secondary, var(--color-purple-fill))' }}>2. Ask local questions</span>
                <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', marginTop: '0.4rem', lineHeight: 1.5 }}>Measure one or two qubits at a time instead of asking one question about all qubits. In shallow circuits this keeps gradients from shrinking exponentially. This is a circuit design choice, not a setting in Model Lab.</p>
              </div>
              <div className="metric-card">
                <span className="metric-card-label" style={{ color: 'var(--accent, var(--color-green-text))' }}>3. Start near zero</span>
                <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', marginTop: '0.4rem', lineHeight: 1.5 }}>Begin with the trainable angles close to zero so the circuit starts close to doing nothing, not as a random scramble. This is also a design choice made when building the circuit.</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {onNavigateTab && (
        <div className="workflow-next-steps-card glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', padding: '1rem 1.25rem' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 600 }}>What next?</h4>
            <p style={{ margin: '0.2rem 0 0', ...mutedSm }}>Apply what you learned: set up a smaller or shallower model, or review the results of runs you already made.</p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('experiments')}>Runs & Compare</button>
            <button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('modellab')}><Cpu size={14} /><span>Open Model Lab</span><ArrowRight size={14} /></button>
          </div>
        </div>
      )}
    </div>
  );
};