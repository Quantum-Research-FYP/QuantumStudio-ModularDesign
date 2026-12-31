import React, { useState, useEffect, useRef } from 'react';
import { api } from '../services/api';
import { DatasetResponse, TabType, TuningStudy } from '../types';
import {
  Sliders, Play, RefreshCw, Award, ArrowRight, CheckCircle2, HelpCircle, Info, AlertTriangle,
  CheckCircle, Lightbulb, Database, X as CloseIcon, Cpu,
} from 'lucide-react';
import { DatasetRequiredBanner } from './DatasetRequiredBanner';
import { useToast } from '../context/ToastContext';

export interface TunedConfig {
  model_type: 'vqc' | 'qke';
  ansatz?: string;
  feature_map?: string;
  reps?: number;
  entanglement?: string;
  learning_rate?: number;
  shots?: number;
  max_iter?: number;
}

interface TuningLabProps {
  dataset: DatasetResponse | null;
  dataEncoding?: string;
  onSendToModelLab?: (config: TunedConfig) => void;
  onQuickLoadDataset?: () => void;
  onNavigateTab?: (tab: TabType) => void;
  onPromoted?: (runId: string) => void;
  advanced?: boolean;
}

/* ───────────── Content ───────────── */

const PI = Math.PI;
const PRIMARY = 'var(--primary, var(--color-primary))';
const GREEN = 'var(--emerald, var(--color-green-text))';
const VQC_ITERATIONS = 25;

type CostKey = 'circuit_depth' | 'shots' | 'execution_time_ms';

const COSTS: Record<CostKey, { label: string; help: string }> = {
  circuit_depth: { label: 'Circuit depth', help: 'Shorter circuits pick up less noise on real quantum hardware.' },
  shots: { label: 'Shots per trial', help: 'Fewer shots cost less on paid quantum hardware.' },
  execution_time_ms: { label: 'Run time (ms)', help: 'Faster settings save waiting time.' },
};

const MODELS: Record<string, { label: string; help: string }> = {
  vqc: { label: 'Quantum classifier (VQC)', help: 'A quantum circuit that learns by adjusting its angles.' },
  qke: { label: 'Quantum kernel (QSVC)', help: 'Uses a quantum circuit to measure how similar two samples are. It ignores circuit type, entanglement and learning rate.' },
};

const PRESETS = [
  { label: 'Quick', hint: 'A fast first look.', trials: 4, shots: 6000 },
  { label: 'Balanced', hint: 'A sensible default.', trials: 6, shots: 10000 },
  { label: 'Thorough', hint: 'Tries more settings and takes longer.', trials: 12, shots: 24000 },
];

const SPACE: Record<string, { label: string; options: (string | number)[] }> = {
  feature_map: { label: 'Feature map (how data enters the circuit)', options: ['ZZFeatureMap', 'ZFeatureMap'] },
  reps: { label: 'Circuit layers', options: [1, 2, 3] },
  entanglement: { label: 'Qubit links (entanglement)', options: ['linear', 'full'] },
  learning_rate: { label: 'Learning rate (step size)', options: [0.1, 0.2, 0.3] },
  shots: { label: 'Shots per trial', options: [512, 1024, 2048] },
};

const TIPS: Record<string, string> = {
  study: 'One search is called a study. Each combination of settings it tests is a trial.',
  presets: 'Sets the number of trials and the shot budget in one click.',
  models: 'Which quantum models the search may try.',
  ansatz: 'The adjustable circuit pattern that gets trained.',
  objective: 'What you want to keep small while accuracy stays high.',
  trials: 'How many setting combinations to test. More trials take longer.',
  shotBudget: 'The most circuit runs all trials may use together.',
  space: 'The values the search is allowed to choose from.',
  pareto: 'A best trade-off means no other trial is both more accurate and cheaper.',
  recommended: 'The cheapest trial within 2 accuracy points of the most accurate one.',
  accuracy: 'Measured on validation data held out from your training set. Your test data is kept for the final check.',
  baseline: 'A standard (non-quantum) SVM scored on the same validation data.',
  depth: 'The number of gate layers, one after another.',
  twoq: 'Two-qubit gates. They cause the most errors on real hardware.',
  shots: 'The number of times a circuit is run and measured.',
  save: 'Trains these settings on all training data, scores them on the test data and saves the run.',
};

/* ───────────── Helpers ───────────── */

const num = (v: any, d = 1) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? String(+Number(v).toFixed(d)) : '—');
const accOf = (t: any) => Number(t?.val_accuracy) || 0;
const costOf = (t: any, k: CostKey) => Number(t?.[k]) || 0;

/** Holds out every 4th training sample of each class for comparing trials. */
const splitValidation = (X: any[], y: any[]) => {
  const seen: Record<string, number> = {};
  const out = { fitX: [] as any[], fitY: [] as any[], valX: [] as any[], valY: [] as any[] };
  X.forEach((row, i) => {
    const key = String(y[i]);
    seen[key] = (seen[key] || 0) + 1;
    const isVal = seen[key] % 4 === 0;
    (isVal ? out.valX : out.fitX).push(row);
    (isVal ? out.valY : out.fitY).push(y[i]);
  });
  return out;
};

/* ───────────── Small UI components ───────────── */

const InfoTip: React.FC<{ tip: string }> = ({ tip }) => {
  const [open, setOpen] = useState(false);
  return (
    <span style={{ position: 'relative', display: 'inline-flex', marginLeft: '0.3rem', verticalAlign: 'middle' }} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" aria-label="Help" aria-expanded={open} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'help', display: 'inline-flex', color: 'var(--color-text-muted)' }}>
        <HelpCircle size={14} />
      </button>
      {open && (
        <span role="tooltip" style={{ position: 'absolute', top: '135%', left: '50%', transform: 'translateX(-50%)', zIndex: 60, width: 230, maxWidth: '70vw', padding: '0.55rem 0.7rem', borderRadius: 8, background: 'var(--color-surface)', border: '1px solid var(--color-border-strong)', boxShadow: '0 6px 24px var(--color-shadow)', fontSize: '0.78rem', lineHeight: 1.45, color: 'var(--color-text-primary)', fontWeight: 400, textAlign: 'left' }}>
          {TIPS[tip]}
        </span>
      )}
    </span>
  );
};

const Notice: React.FC<{ tone?: 'warn' | 'ok' | 'info'; children: React.ReactNode; action?: React.ReactNode }> = ({ tone = 'warn', children, action }) => {
  const color = tone === 'warn' ? 'var(--color-gold-text)' : tone === 'ok' ? GREEN : PRIMARY;
  const Icon = tone === 'warn' ? AlertTriangle : tone === 'ok' ? CheckCircle : Info;
  return (
    <div role={tone === 'warn' ? 'alert' : 'status'} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', padding: '0.55rem 0.75rem', borderRadius: 8, border: `1px solid ${color}`, background: 'var(--color-surface-soft)', fontSize: '0.82rem' }}>
      <Icon size={16} style={{ color, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 160 }}>{children}</div>
      {action}
    </div>
  );
};

const Chips: React.FC<{ options: (string | number)[]; selected: (string | number)[]; onToggle: (v: any) => void; names?: Record<string, { label: string }> }> = ({ options, selected, onToggle, names }) => (
  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
    {options.map((o) => (
      <button key={o} aria-pressed={selected.includes(o)} className={`btn btn-sm ${selected.includes(o) ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '0.78rem' }} onClick={() => onToggle(o)}>
        {names?.[o]?.label || o}
      </button>
    ))}
  </div>
);

const Label: React.FC<{ tip: string; children: React.ReactNode }> = ({ tip, children }) => (
  <div style={{ display: 'flex', alignItems: 'center', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.3rem' }}>{children}<InfoTip tip={tip} /></div>
);

const ParetoChart: React.FC<{ trials: any[]; cost: CostKey; selectedId?: string; bestId?: string; baseline: number | null; showLine: boolean; onSelect: (id: string) => void }> = ({ trials, cost, selectedId, bestId, baseline, showLine, onSelect }) => {
  const L = 52, R = 500, T = 14, B = 224;
  const costs = trials.map((t) => costOf(t, cost));
  const pad = (Math.max(...costs) - Math.min(...costs)) * 0.08 || Math.max(1, costs[0] * 0.1);
  const x0 = Math.min(...costs) - pad, x1 = Math.max(...costs) + pad;
  const accs = [...trials.map(accOf), ...(baseline === null ? [] : [baseline])];
  const y0 = Math.max(0, Math.floor((Math.min(...accs) - 5) / 5) * 5);
  const y1 = Math.max(y0 + 10, Math.min(100, Math.ceil((Math.max(...accs) + 2) / 5) * 5));
  const sx = (v: number) => L + ((v - x0) / (x1 - x0)) * (R - L);
  const sy = (v: number) => B - ((v - y0) / (y1 - y0)) * (B - T);
  const frontier = trials.filter((t) => t.is_pareto).sort((a, b) => costOf(a, cost) - costOf(b, cost));
  return (
    <svg viewBox="0 0 520 260" style={{ width: '100%', height: 'auto', background: 'var(--color-surface-soft)', borderRadius: 10, border: '1px solid var(--color-border)' }} role="img" aria-label={`Accuracy against ${COSTS[cost].label}`}>
      {[0, 1, 2, 3, 4].map((i) => {
        const xv = x0 + ((x1 - x0) * i) / 4, yv = y0 + ((y1 - y0) * i) / 4;
        return (
          <g key={i} fontSize="10" fill="var(--color-text-secondary)">
            <line x1={L} y1={sy(yv)} x2={R} y2={sy(yv)} stroke="var(--color-border)" strokeDasharray="3 3" />
            <text x={L - 6} y={sy(yv) + 3} textAnchor="end">{num(yv, 0)}%</text>
            <text x={sx(xv)} y={B + 14} textAnchor="middle">{num(xv, 0)}</text>
          </g>
        );
      })}
      <text x={(L + R) / 2} y={252} textAnchor="middle" fontSize="11" fill="var(--color-text-secondary)">{COSTS[cost].label} (further left is cheaper)</text>
      <text x={12} y={(T + B) / 2} textAnchor="middle" fontSize="11" fill="var(--color-text-secondary)" transform={`rotate(-90 12 ${(T + B) / 2})`}>Accuracy (higher is better)</text>
      {baseline !== null && (
        <g>
          <line x1={L} y1={sy(baseline)} x2={R} y2={sy(baseline)} stroke="var(--color-gold-text)" strokeWidth="1.5" strokeDasharray="6 4" />
          <text x={R} y={sy(baseline) - 4} textAnchor="end" fontSize="10" fill="var(--color-gold-text)">Classical {num(baseline)}%</text>
        </g>
      )}
      {showLine && frontier.length > 1 && <polyline points={frontier.map((t) => `${sx(costOf(t, cost))},${sy(accOf(t))}`).join(' ')} fill="none" stroke={PRIMARY} strokeDasharray="4 3" />}
      {trials.map((t) => {
        const cx = sx(costOf(t, cost)), cy = sy(accOf(t)), best = t.trial_id === bestId;
        return (
          <g key={t.trial_id} style={{ cursor: 'pointer' }} onClick={() => onSelect(t.trial_id)}>
            {t.trial_id === selectedId && <circle cx={cx} cy={cy} r={12} fill="none" stroke={PRIMARY} strokeWidth={2} />}
            <circle cx={cx} cy={cy} r={best ? 8 : t.is_pareto ? 6.5 : 4.5} fill={best ? GREEN : t.is_pareto ? PRIMARY : 'var(--color-text-muted)'}>
              <title>{`Trial #${t.trial_number}: ${num(accOf(t))}%, ${COSTS[cost].label} ${costOf(t, cost)}`}</title>
            </circle>
            {(best || t.is_pareto) && <text x={cx + 10} y={cy + 3} fontSize="10" fill="var(--color-text-primary)">#{t.trial_number}{best ? ' ★' : ''}</text>}
          </g>
        );
      })}
    </svg>
  );
};

/* ───────────── Component ───────────── */

export const TuningLab: React.FC<TuningLabProps> = ({ dataset, dataEncoding, onSendToModelLab, onQuickLoadDataset, onNavigateTab, onPromoted, advanced = false }) => {
  const { showToast } = useToast();
  const [showGuide, setShowGuide] = useState(true);
  const [studyName, setStudyName] = useState('My quantum search');
  const [maxTrials, setMaxTrials] = useState(6);
  const [maxShots, setMaxShots] = useState(10000);
  const [costObjective, setCostObjective] = useState<CostKey>('circuit_depth');
  const [models, setModels] = useState<string[]>(['vqc', 'qke']);
  const [ansatze, setAnsatze] = useState<string[]>(['RealAmplitudes', 'EfficientSU2']);
  const [space, setSpace] = useState<Record<string, any[]>>(() => Object.fromEntries(Object.entries(SPACE).map(([k, s]) => [k, s.options])));

  const [studies, setStudies] = useState<TuningStudy[]>([]);
  const [study, setStudy] = useState<TuningStudy | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [baselines, setBaselines] = useState<Record<string, number>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [saved, setSaved] = useState<Record<string, { runId: string; acc: number; ok: boolean }>>({});
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [viewCost, setViewCost] = useState<CostKey>('circuit_depth');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('trial');
  const token = useRef(0);

  const loadStudies = async () => {
    setLoadError(null);
    try {
      const list = await api.listTuningStudies();
      setStudies(list);
      setStudy((prev) => prev ?? list[0] ?? null);
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load earlier searches.');
    }
  };
  useEffect(() => { loadStudies(); }, []);

  useEffect(() => {
    if (!running) { setElapsed(0); return; }
    const start = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(id);
  }, [running]);

  useEffect(() => {
    if (dataEncoding === 'zz_feature_map') setSpace((s) => ({ ...s, feature_map: ['ZZFeatureMap'] }));
    if (dataEncoding === 'z_feature_map') setSpace((s) => ({ ...s, feature_map: ['ZFeatureMap'] }));
  }, [dataEncoding]);

  const studyCost = (study?.objectives?.map((o) => o.split(' ')[0]).find((o) => o in COSTS) || null) as CostKey | null;
  useEffect(() => {
    setPickedId(null);
    setSaved({});
    if (studyCost) setViewCost(studyCost);
  }, [study?.study_id]);

  if (!dataset?.train_X?.length) {
    return <DatasetRequiredBanner labName="Quantum-Aware Tuning" onLoadDefaultDataset={onQuickLoadDataset || (() => {})} onGoToDataLab={() => onNavigateTab?.('datalab')} />;
  }

  /* Derived data */
  const trainX = dataset.train_X;
  const { fitX, fitY, valX, valY } = splitValidation(trainX, dataset.train_y || []);
  const nTest = dataset.test_X?.length || 0;
  const features = dataset.feature_names?.length || trainX[0].length;
  const seed = dataset.split_config?.split_seed ?? 42;
  const values: number[] = trainX.flat();
  const min = values.reduce((a, b) => Math.min(a, b), Infinity);
  const max = values.reduce((a, b) => Math.max(a, b), -Infinity);
  const counts: Record<string, number> = {};
  (dataset.train_y || []).forEach((v: any) => { counts[String(v)] = (counts[String(v)] || 0) + 1; });
  const smallestClass = Math.min(...Object.values(counts)) / trainX.length;
  const marker = `[val:${dataset.data_hash?.slice(0, 8) || `${trainX.length}-${Number(trainX[0][0]).toFixed(3)}`}]`;
  const matches = !!study?.name?.includes(marker);
  const cleanName = (n?: string) => (n || 'Search').replace(/\s*\[val:[^\]]*\]/, '');

  const trials: any[] = study && !study.is_legacy ? study.trials || [] : [];
  const rankCost = studyCost || costObjective;
  const topAcc = Math.max(0, ...trials.map(accOf));
  const best = trials.filter((t) => accOf(t) >= topAcc - 2).sort((a, b) => costOf(a, rankCost) - costOf(b, rankCost) || accOf(b) - accOf(a))[0];
  const chosen = trials.find((t) => t.trial_id === pickedId) || best;
  const baseline = study && baselines[study.study_id] !== undefined ? baselines[study.study_id] : null;
  const result = chosen ? saved[chosen.trial_id] : undefined;
  const used = Number(study?.budget?.shots_consumed ?? 0);
  const budget = Number((study as any)?.budget?.max_total_shots) || 0;
  const avgShots = space.shots.reduce((a, b) => a + b, 0) / space.shots.length;
  const affordable = Math.floor(maxShots / avgShots);

  let visible = trials.filter((t) => filter === 'all' || (filter === 'pareto' ? t.is_pareto : t === best));
  if (sort === 'accuracy') visible = [...visible].sort((a, b) => accOf(b) - accOf(a));
  if (sort === 'cost') visible = [...visible].sort((a, b) => costOf(a, viewCost) - costOf(b, viewCost));

  /* Actions */
  const toggle = (list: any[], v: any) => (list.includes(v) ? (list.length > 1 ? list.filter((x) => x !== v) : list) : [...list, v]);
  const toConfig = (t: any): TunedConfig => ({ ...t.params, max_iter: VQC_ITERATIONS });

  const runSearch = async () => {
    const mine = ++token.current;
    setRunning(true);
    // No dataset_version_id, so the search scores trials on the validation arrays.
    const data = { X_train: fitX, y_train: fitY, X_test: valX, y_test: valY, dataset_name: dataset.name || 'Workspace Split' };
    try {
      const res = await api.runTuningStudy({
        ...data,
        name: `${studyName.trim() || 'My quantum search'} ${marker}`,
        search_space: { ...space, model_type: models, ansatz: ansatze, optimizer: ['SPSA'] } as any,
        max_trials: maxTrials,
        max_total_shots: maxShots,
        cost_objective: costObjective,
        seed,
      });
      if (token.current !== mine) return;
      if (!Array.isArray(res?.trials)) throw new Error('The server returned incomplete results.');
      setStudy(res);
      setViewCost(costObjective);
      loadStudies();
      showToast(`Tested ${res.trials.length} settings.`, 'success', 'Search complete');
      try {
        const run = await api.executeRun({ ...data, model_family: 'classical', model_key: 'svm_rbf', config: { random_seed: seed } as any });
        setBaselines((b) => ({ ...b, [res.study_id]: Number(run.metrics?.test_accuracy) }));
      } catch {
        showToast('The classical comparison could not run.', 'info', 'No baseline');
      }
    } catch (err: any) {
      if (token.current === mine) showToast(err.message || 'Try fewer trials.', 'error', 'Search failed');
    } finally {
      if (token.current === mine) setRunning(false);
    }
  };

  const stopWaiting = () => {
    token.current += 1;
    setRunning(false);
    showToast('The server may still finish. Refresh the list later.', 'info', 'Stopped waiting');
  };

  const saveRun = async (t: any) => {
    setSavingId(t.trial_id);
    try {
      const { model_type, ...config } = toConfig(t);
      const run = await api.executeRun({
        dataset_version_id: dataset.dataset_version_id,
        X_train: dataset.train_X, y_train: dataset.train_y, X_test: dataset.test_X, y_test: dataset.test_y,
        dataset_name: dataset.name || 'Workspace Split',
        model_family: 'qml',
        model_key: model_type,
        config: { ...config, random_seed: seed } as any,
      });
      const runId = String(run.run_id || run.id);
      const ok = !run.status || run.status === 'COMPLETED';
      setSaved((s) => ({ ...s, [t.trial_id]: { runId, ok, acc: Number(run.metrics?.test_accuracy) } }));
      showToast(`Run ${runId} ${ok ? 'saved' : `has status ${run.status}`}.`, ok ? 'success' : 'error', 'Run');
    } catch (err: any) {
      showToast(err.message || 'Could not save this run.', 'error', 'Save failed');
    } finally {
      setSavingId(null);
    }
  };

  const muted: React.CSSProperties = { fontSize: '0.8rem', color: 'var(--color-text-muted)' };
  const row: React.CSSProperties = { display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' };
  const column: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 };
  const auto: React.CSSProperties = { width: 'auto' };

  const warnings: { text: string; fix?: boolean }[] = [];
  if (min < -1e-6 || max > PI + 1e-6) warnings.push({ text: `Your values run from ${num(min, 2)} to ${num(max, 2)}. Quantum circuits work best from 0 to π.`, fix: true });
  if (trainX.length < 40) warnings.push({ text: `Only ${trainX.length} training samples, so results may be unreliable.`, fix: true });
  if (smallestClass < 0.25) warnings.push({ text: 'Your classes are unbalanced, so accuracy can look better than it is.' });
  if (features > 6) warnings.push({ text: `${features} features need many qubits. Reduce them to 6 or fewer.`, fix: true });
  if (!dataset.dataset_version_id) warnings.push({ text: 'This data is not saved, so you may not be able to repeat the result.', fix: true });
  if (affordable < maxTrials) warnings.push({ text: `The shot budget covers only about ${affordable} of ${maxTrials} trials.` });

  const cards = [
    { label: 'Settings tested', value: String(trials.length), tip: 'study' },
    { label: 'Best accuracy', value: `${num(topAcc)}%`, tip: 'accuracy' },
    { label: 'Best trade-offs', value: String(trials.filter((t) => t.is_pareto).length), tip: 'pareto' },
    { label: 'Shots used', value: `${used.toLocaleString()}${budget ? ` of ${budget.toLocaleString()}` : ''}`, tip: 'shots' },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Header */}
      <div className="glass-panel" style={{ ...row, justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ fontSize: '1.2rem', margin: 0 }}>Tuning Lab: find the best quantum settings</h2>
          <p style={{ ...muted, margin: '0.25rem 0 0' }}>We try several settings on your data and recommend one. You don’t need to train a model first.</p>
        </div>
        {studies.length > 0 && (
          <span style={row}>
            <select className="form-select" style={auto} aria-label="Earlier searches" value={study?.study_id || ''} onChange={(e) => setStudy(studies.find((s) => s.study_id === e.target.value) || null)}>
              {studies.map((s) => {
                const ts = Number(s.created_at);
                const date = Number.isFinite(ts) ? `${new Date(ts < 1e12 ? ts * 1000 : ts).toLocaleDateString()} · ` : '';
                return <option key={s.study_id} value={s.study_id}>{cleanName(s.name)} · {date}{s.study_id.slice(-6)} ({s.is_legacy ? s.n_trials || 0 : s.trials?.length || 0} trials)</option>;
              })}
            </select>
            <InfoTip tip="study" />
          </span>
        )}
      </div>

      {showGuide && (
        <Notice tone="info" action={<button className="btn btn-secondary btn-sm" aria-label="Close guide" onClick={() => setShowGuide(false)}><CloseIcon size={14} /></button>}>
          <Lightbulb size={14} /> <strong>Three steps:</strong> 1. Choose a search size. 2. Press <strong>Run search</strong>. 3. Check the recommendation, then save it.
        </Notice>
      )}
      {loadError && <Notice action={<button className="btn btn-secondary btn-sm" onClick={loadStudies}>Try again</button>}>{loadError}</Notice>}
      {study?.is_legacy && <Notice tone="info">This older search can’t be displayed. Run a new one.</Notice>}
      {study && !study.is_legacy && !matches && <Notice>This search used different data or an older scoring method. You can view it, but run a new search before saving.</Notice>}

      {/* Data */}
      <div className="glass-panel">
        <div style={{ ...row, justifyContent: 'space-between' }}>
          <strong style={row}><Database size={16} />Your data from Data Lab: {dataset.name || 'Workspace Split'}{dataset.dataset_version_id ? ` v${dataset.version}` : ''}</strong>
          {onNavigateTab && <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('datalab')}>Change data</button>}
        </div>
        <div style={{ ...row, marginTop: '0.6rem' }}>
          {[`${fitX.length} to train`, `${valX.length} to compare trials`, `${nTest} for the final test`, `${features} features`, `Split seed ${seed}`, `Values ${num(min, 2)} to ${num(max, 2)}`].map((t) => <span key={t} className="tag-chip">{t}</span>)}
        </div>
      </div>

      <div className="grid-sidebar">
        {/* Settings */}
        <div className="glass-panel" style={column}>
          <strong style={row}><Sliders size={17} />Set up your search</strong>
          <div>
            <Label tip="presets">1. Search size</Label>
            <div style={row}>
              {PRESETS.map((p) => {
                const on = maxTrials === p.trials && maxShots === p.shots;
                return <button key={p.label} title={p.hint} aria-pressed={on} className={`btn btn-sm ${on ? 'btn-primary' : 'btn-secondary'}`} style={{ flex: 1 }} onClick={() => { setMaxTrials(p.trials); setMaxShots(p.shots); }}>{p.label}</button>;
              })}
            </div>
          </div>
          <div>
            <Label tip="objective">2. What should stay low?</Label>
            <select className="form-select" value={costObjective} onChange={(e) => setCostObjective(e.target.value as CostKey)}>
              {Object.entries(COSTS).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}
            </select>
            <div style={muted}>{COSTS[costObjective].help}</div>
          </div>
          <div>
            <Label tip="study">Search name</Label>
            <input className="form-control" value={studyName} onChange={(e) => setStudyName(e.target.value)} />
          </div>
          <div>
            <Label tip="models">Models to try</Label>
            <Chips options={['vqc', 'qke']} names={MODELS} selected={models} onToggle={(v) => setModels((m) => toggle(m, v))} />
            {models.map((m) => <div key={m} style={muted}>{MODELS[m].help}</div>)}
          </div>
          <div>
            <Label tip="ansatz">Circuit types to try</Label>
            <Chips options={['RealAmplitudes', 'EfficientSU2']} selected={ansatze} onToggle={(v) => setAnsatze((a) => toggle(a, v))} />
          </div>
          <div>
            <Label tip="trials">Number of trials: {maxTrials}</Label>
            <input type="range" min={3} max={16} className="range-slider" aria-label="Number of trials" value={maxTrials} onChange={(e) => setMaxTrials(Number(e.target.value))} />
          </div>
          <div>
            <Label tip="shotBudget">Total shot budget: {maxShots.toLocaleString()}</Label>
            <input type="range" min={2048} max={30000} step={16} className="range-slider" aria-label="Total shot budget" value={maxShots} onChange={(e) => setMaxShots(Number(e.target.value))} />
          </div>
          {advanced ? (
            <div>
              <Label tip="space">Values the search may pick</Label>
              {Object.entries(SPACE).map(([k, s]) => (
                <div key={k} style={{ marginBottom: '0.5rem' }}>
                  <div style={muted}>{s.label}</div>
                  <Chips options={s.options} selected={space[k]} onToggle={(v) => setSpace((sp) => ({ ...sp, [k]: toggle(sp[k], v) }))} />
                </div>
              ))}
              <span className="tag-chip">Optimizer: SPSA (fixed)</span>
            </div>
          ) : <div style={muted}>Other settings are varied automatically. Switch to Advanced to choose them.</div>}

          {warnings.map((w) => (
            <Notice key={w.text} action={w.fix && onNavigateTab ? <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('datalab')}>Fix in Data Lab</button> : undefined}>{w.text}</Notice>
          ))}
          <button className="btn btn-primary" onClick={runSearch} disabled={running || valX.length < 2}>
            {running ? <RefreshCw size={15} className="animate-spin" /> : <Play size={15} />}
            <span>{running ? `Searching… ${elapsed}s` : '3. Run search'}</span>
          </button>
          {valX.length < 2 && <div style={muted}>Add more training data to run a search.</div>}
          {running && <button className="btn btn-secondary btn-sm" onClick={stopWaiting}>Stop waiting</button>}
        </div>

        {/* Results */}
        <div style={column}>
          {!chosen && (
            <div className="glass-panel" style={{ textAlign: 'center', padding: '2rem', ...muted }}>
              {running ? 'Testing settings. This can take a few minutes.' : <>Your recommendation will appear here. Press <strong>Run search</strong> to start.</>}
            </div>
          )}

          {chosen && (
            <div className="glass-panel" style={{ borderLeft: `4px solid ${GREEN}` }}>
              <div style={row}>
                <Award size={18} style={{ color: GREEN }} />
                <strong>{chosen === best ? 'Recommended for your data' : 'Your selected trial'} (trial #{chosen.trial_number})</strong>
                <InfoTip tip="recommended" />
                {chosen !== best && <button className="btn btn-secondary btn-sm" onClick={() => setPickedId(null)}>Back to recommendation</button>}
              </div>
              <h3 style={{ margin: '0.5rem 0', fontSize: '1.1rem' }}>{MODELS[chosen.params?.model_type]?.label}, {chosen.params?.reps} layer(s)</h3>
              <div style={row}>
                <span className="tag-chip primary">{num(accOf(chosen))}% accuracy<InfoTip tip="accuracy" /></span>
                {baseline !== null && <span className="tag-chip">Classical: {num(baseline)}%<InfoTip tip="baseline" /></span>}
                <span className="tag-chip">Depth {chosen.circuit_depth}<InfoTip tip="depth" /></span>
                <span className="tag-chip">{chosen.two_qubit_gates} two-qubit gates<InfoTip tip="twoq" /></span>
                <span className="tag-chip">{chosen.shots} shots</span>
                <span className="tag-chip">{chosen.execution_time_ms} ms</span>
              </div>
              {baseline !== null && (
                <p style={{ fontSize: '0.85rem', margin: '0.6rem 0 0' }}>
                  {baseline >= accOf(chosen) ? 'The classical model does at least as well, so it may be the better choice here.' : 'The quantum model scored higher than the classical one on this validation data.'}
                </p>
              )}
              <details style={{ margin: '0.6rem 0' }}>
                <summary style={{ cursor: 'pointer', fontSize: '0.85rem' }}>Show all settings</summary>
                <div style={{ ...row, marginTop: '0.4rem' }}>
                  {Object.entries(chosen.params || {}).map(([k, v]) => <span key={k} className="tag-chip">{k.replace('_', ' ')}: {String(v)}</span>)}
                </div>
              </details>
              <div style={row}>
                <button className="btn btn-primary btn-sm" disabled={!matches || !!savingId} onClick={() => saveRun(chosen)}>{savingId === chosen.trial_id ? 'Testing…' : 'Test and save this run'}</button>
                <InfoTip tip="save" />
                {onSendToModelLab && (
                  <button className="btn btn-secondary btn-sm" disabled={!matches} onClick={() => { onSendToModelLab(toConfig(chosen)); onNavigateTab?.('modellab'); }}><Cpu size={14} /><span>Open in Model Lab</span></button>
                )}
              </div>
              {result && (
                <div style={{ marginTop: '0.6rem' }}>
                  <Notice tone={result.ok ? 'ok' : 'warn'} action={onNavigateTab ? <button className="btn btn-primary btn-sm" onClick={() => { onPromoted?.(result.runId); onNavigateTab('experiments'); }}>Open in Runs & Compare<ArrowRight size={13} /></button> : undefined}>
                    {result.ok ? <>Final test accuracy: <strong>{num(result.acc)}%</strong>. Saved as {result.runId}.</> : <>Run {result.runId} did not complete.</>}
                  </Notice>
                </div>
              )}
            </div>
          )}

          {trials.length > 0 && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.75rem' }}>
                {cards.map((c) => (
                  <div key={c.label} className="metric-card">
                    <span className="metric-card-label">{c.label}<InfoTip tip={c.tip} /></span>
                    <span className="metric-card-value" style={{ fontSize: '1.2rem' }}>{c.value}</span>
                  </div>
                ))}
              </div>

              <div className="glass-panel">
                <div style={{ ...row, justifyContent: 'space-between', marginBottom: '0.6rem' }}>
                  <strong>Accuracy against cost<InfoTip tip="pareto" /></strong>
                  <select className="form-select" style={auto} aria-label="Cost shown on chart" value={viewCost} onChange={(e) => setViewCost(e.target.value as CostKey)}>
                    {Object.entries(COSTS).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}
                  </select>
                </div>
                <ParetoChart trials={trials} cost={viewCost} selectedId={chosen?.trial_id} bestId={best?.trial_id} baseline={baseline} showLine={viewCost === studyCost} onSelect={setPickedId} />
                <div style={{ ...row, ...muted, marginTop: '0.4rem' }}>
                  <span style={{ color: GREEN }}>● Recommended ★</span>
                  <span style={{ color: PRIMARY }}>● Best trade-off</span>
                  <span>● Other</span>
                  <span>Click a dot to see its details above.</span>
                </div>
              </div>

              <div className="glass-panel">
                <div style={{ ...row, justifyContent: 'space-between', marginBottom: '0.6rem' }}>
                  <strong style={row}><CheckCircle2 size={16} />All trials ({visible.length})</strong>
                  <span style={row}>
                    <select className="form-select" style={auto} aria-label="Filter trials" value={filter} onChange={(e) => setFilter(e.target.value)}>
                      <option value="all">All trials</option>
                      <option value="pareto">Best trade-offs</option>
                      <option value="best">Recommended only</option>
                    </select>
                    <select className="form-select" style={auto} aria-label="Sort trials" value={sort} onChange={(e) => setSort(e.target.value)}>
                      <option value="trial">Trial order</option>
                      <option value="accuracy">Most accurate first</option>
                      <option value="cost">Cheapest first</option>
                    </select>
                  </span>
                </div>
                <div style={{ maxHeight: 320, overflow: 'auto' }}>
                  <table>
                    <thead><tr><th>Trial</th><th>Settings</th><th>Accuracy</th><th>Depth / CX</th><th>Shots</th><th>Time</th><th>Result</th></tr></thead>
                    <tbody>
                      {visible.map((t) => (
                        <tr key={t.trial_id} style={{ cursor: 'pointer', background: t === chosen ? 'var(--color-primary-soft)' : undefined }} onClick={() => setPickedId(t.trial_id)}>
                          <td><button className="btn btn-secondary btn-sm" aria-label={`View trial ${t.trial_number}`}>#{t.trial_number}</button></td>
                          <td style={{ fontSize: '0.8rem' }}>
                            <strong>{String(t.params?.model_type).toUpperCase()}</strong> · {t.params?.ansatz} · {t.params?.feature_map} (layers {t.params?.reps})
                            {advanced && <div style={muted}>{t.params?.entanglement} · {t.params?.optimizer} · lr {t.params?.learning_rate}</div>}
                          </td>
                          <td><strong>{num(accOf(t))}%</strong></td>
                          <td>{t.circuit_depth} / {t.two_qubit_gates}</td>
                          <td>{t.shots}</td>
                          <td>{t.execution_time_ms} ms</td>
                          <td><span className="tag-chip">{t === best ? 'Recommended ★' : t.is_pareto ? 'Best trade-off' : 'Tried'}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {onNavigateTab && (
        <div className="glass-panel" style={{ ...row, justifyContent: 'space-between' }}>
          <span><strong>What next?</strong> <span style={muted}>Check the settings in Model Lab or compare your saved runs.</span></span>
          <span style={row}>
            <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('experiments')}>Runs & Compare</button>
            <button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('modellab')}><Cpu size={14} /><span>Open Model Lab</span></button>
          </span>
        </div>
      )}
    </div>
  );
};