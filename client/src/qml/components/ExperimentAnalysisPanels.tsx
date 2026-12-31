import React, { useState } from 'react';
import { ExperimentEntity } from '../types';
import { api } from '../services/api';
import { CheckCircle2, AlertTriangle, Play, TrendingDown, Target, HelpCircle } from 'lucide-react';

const num = (v: any, d = 1) => (v == null || Number.isNaN(Number(v)) ? '—' : Number(v).toFixed(d));

/* 1. Experiment Configuration Comparison */
export const ConfigComparisonDiff: React.FC<{ runs: ExperimentEntity[] }> = ({ runs }) => {
  if (runs.length < 2) return null;
  const rows = [
    {
      label: 'Dataset & Version',
      vals: runs.map((r) => `${r.dataset_name || '—'} (${r.dataset_version_id ? r.dataset_version_id.slice(0, 8) : 'default'})`),
    },
    {
      label: 'Preprocessing & Encoding',
      vals: runs.map((r) => {
        const mc = (r as any).model_config || (r as any).config || {};
        const enc = mc.encoding || mc.feature_map || 'default';
        const norm = (r as any).preprocessing?.normalization || 'minmax';
        return `${norm} / ${enc}`;
      }),
    },
    {
      label: 'Model Architecture',
      vals: runs.map((r) => {
        const mc = (r as any).model_config || (r as any).config || {};
        return `${mc.model_type || r.model_family || '—'} (${mc.ansatz || '—'}, ${mc.n_qubits ?? '—'}q)`;
      }),
    },
    {
      label: 'Hyperparameters',
      vals: runs.map((r) => {
        const mc = (r as any).model_config || (r as any).config || {};
        return `reps=${mc.reps ?? '—'}, opt=${mc.optimizer || '—'}, lr=${mc.learning_rate ?? '—'}`;
      }),
    },
    {
      label: 'Split & Random Seed',
      vals: runs.map((r) => `seed=${r.split_seed ?? r.random_seed ?? '—'}`),
    },
  ];

  const sameDataset = new Set(runs.map((r) => r.dataset_version_id || r.dataset_name)).size === 1;
  const sameSeed = new Set(runs.map((r) => r.split_seed ?? r.random_seed)).size === 1;
  const fair = sameDataset && sameSeed;

  return (
    <div style={{ marginTop: '0.85rem', padding: '0.85rem', borderRadius: 10, background: 'var(--color-surface-soft)', border: '1px solid var(--color-border)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.55rem', flexWrap: 'wrap', gap: '0.5rem' }}>
        <strong style={{ fontSize: '0.86rem' }}>Configuration Diff & Fairness Check</strong>
        <span className={`tag-chip ${fair ? 'primary' : ''}`} style={{ fontSize: '0.74rem' }}>
          {fair ? 'Fair Comparison ✓ (Same data & seed)' : 'Unfair Comparison ⚠ (Data or seed differs)'}
        </span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--color-border)', textAlign: 'left' }}>
              <th style={{ padding: '0.35rem 0.5rem' }}>Setting</th>
              {runs.map((r) => <th key={r.id} style={{ padding: '0.35rem 0.5rem' }}>{r.name}</th>)}
              <th style={{ padding: '0.35rem 0.5rem' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const allSame = new Set(row.vals).size === 1;
              return (
                <tr key={row.label} style={{ borderBottom: '1px solid var(--color-border)' }}>
                  <td style={{ padding: '0.35rem 0.5rem', fontWeight: 600 }}>{row.label}</td>
                  {row.vals.map((v, i) => (
                    <td key={i} style={{ padding: '0.35rem 0.5rem', fontFamily: 'var(--font-mono)', color: allSame ? 'var(--color-text-secondary)' : 'var(--color-text-primary)' }}>{v}</td>
                  ))}
                  <td style={{ padding: '0.35rem 0.5rem' }}>
                    <span className="tag-chip" style={{ fontSize: '0.7rem' }}>{allSame ? 'Identical' : 'Differs'}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

/* 2. Reproducibility Analysis */
export const ReproducibilityCard: React.FC<{
  repro: { name: string; same: boolean; orig: number; now: number; origF1?: number; nowF1?: number };
  onDismiss: () => void;
}> = ({ repro, onDismiss }) => {
  const accDiff = repro.now - repro.orig;
  const f1Diff = repro.origF1 != null && repro.nowF1 != null ? repro.nowF1 - repro.origF1 : null;
  return (
    <div className="glass-panel" style={{ borderLeft: `4px solid ${repro.same ? 'var(--color-success)' : 'var(--color-warning)'}` }}>
      <div className="panel-header">
        <div className="panel-title">
          {repro.same ? <CheckCircle2 size={18} style={{ color: 'var(--color-success)' }} /> : <AlertTriangle size={18} style={{ color: 'var(--color-warning)' }} />}
          <span>Reproducibility Analysis — {repro.name}</span>
          <span className={`tag-chip ${repro.same ? 'primary' : ''}`} style={{ fontSize: '0.74rem' }}>
            {repro.same ? 'Reproduced ✓' : 'Variance Detected'}
          </span>
        </div>
        <button className="btn btn-secondary btn-sm" onClick={onDismiss}>Dismiss</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.65rem', marginBottom: '0.6rem', fontSize: '0.82rem' }}>
        <div className="metric-card"><span className="metric-card-label">Original Accuracy</span><span className="metric-card-value">{num(repro.orig)}%</span></div>
        <div className="metric-card"><span className="metric-card-label">Reproduced Accuracy</span><span className="metric-card-value">{num(repro.now)}%</span></div>
        <div className="metric-card"><span className="metric-card-label">Accuracy Δ</span><span className="metric-card-value">{accDiff >= 0 ? '+' : ''}{num(accDiff, 2)}%</span></div>
        {f1Diff != null && <div className="metric-card"><span className="metric-card-label">F1 Δ</span><span className="metric-card-value">{f1Diff >= 0 ? '+' : ''}{num(f1Diff, 3)}</span></div>}
      </div>
      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
        {repro.same
          ? 'Configuration, dataset split, and seed matched. Results reproduced within expected tolerance.'
          : 'Small differences can occur due to quantum shot noise, hardware/simulator floating-point order, or stochastic optimizer initialization.'}
      </div>
    </div>
  );
};

/* 3. Parameter Sweep Manager */
export const ParameterSweepManager: React.FC<{ onSweepComplete?: () => void }> = ({ onSweepComplete }) => {
  const [model, setModel] = useState<'vqc' | 'qke' | 'hybrid'>('vqc');
  const [param, setParam] = useState<'reps' | 'n_qubits' | 'learning_rate'>('reps');
  const [valuesStr, setValuesStr] = useState<string>('1, 2, 3');
  const [running, setRunning] = useState<boolean>(false);
  const [results, setResults] = useState<{ val: string; acc: number; f1: number; loss: number; timeMs: number }[]>([]);

  const handleRunSweep = async () => {
    const vals = valuesStr.split(',').map((s) => s.trim()).filter(Boolean);
    if (vals.length === 0) return;
    setRunning(true);
    const out: { val: string; acc: number; f1: number; loss: number; timeMs: number }[] = [];
    for (const v of vals) {
      const numVal = Number(v);
      try {
        const res = await api.trainHybridModel({
          model_type: model,
          [param]: Number.isNaN(numVal) ? v : numVal,
          max_iter: 15,
        } as any);
        out.push({
          val: v,
          acc: (res as any).test_accuracy ?? 0,
          f1: (res as any).f1_score ?? 0,
          loss: (res as any).final_loss ?? 0,
          timeMs: (res as any).execution_time_ms ?? 0,
        });
      } catch {
        out.push({ val: v, acc: 0, f1: 0, loss: 0, timeMs: 0 });
      }
    }
    setResults(out);
    setRunning(false);
    onSweepComplete?.();
  };

  return (
    <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div className="panel-title"><Play size={16} /><span>Parameter Sweep Manager</span></div>
      <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ fontSize: '0.78rem' }}>Model
          <select className="form-select" value={model} onChange={(e) => setModel(e.target.value as any)}>
            <option value="vqc">VQC</option>
            <option value="qke">QSVC (QKE)</option>
            <option value="hybrid">Hybrid QNN</option>
          </select>
        </label>
        <label style={{ fontSize: '0.78rem' }}>Parameter
          <select className="form-select" value={param} onChange={(e) => setParam(e.target.value as any)}>
            <option value="reps">Circuit layers (reps)</option>
            <option value="n_qubits">Qubits (n_qubits)</option>
            <option value="learning_rate">Learning rate</option>
          </select>
        </label>
        <label style={{ fontSize: '0.78rem', flex: '1 1 160px' }}>Values (comma-separated)
          <input className="form-control" value={valuesStr} onChange={(e) => setValuesStr(e.target.value)} placeholder="1, 2, 3" />
        </label>
        <button className="btn btn-primary btn-sm" onClick={handleRunSweep} disabled={running}>
          <Play size={13} /><span>{running ? 'Running sweep…' : 'Run Sweep'}</span>
        </button>
      </div>
      {results.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--color-border)', textAlign: 'left' }}>
                <th style={{ padding: '0.35rem 0.5rem' }}>{param}</th>
                <th style={{ padding: '0.35rem 0.5rem' }}>Test Acc</th>
                <th style={{ padding: '0.35rem 0.5rem' }}>F1</th>
                <th style={{ padding: '0.35rem 0.5rem' }}>Loss</th>
                <th style={{ padding: '0.35rem 0.5rem' }}>Runtime</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.val} style={{ borderBottom: '1px solid var(--color-border)' }}>
                  <td style={{ padding: '0.35rem 0.5rem', fontWeight: 600 }}>{r.val}</td>
                  <td style={{ padding: '0.35rem 0.5rem' }}>{num(r.acc * 100)}%</td>
                  <td style={{ padding: '0.35rem 0.5rem' }}>{num(r.f1, 3)}</td>
                  <td style={{ padding: '0.35rem 0.5rem' }}>{num(r.loss, 3)}</td>
                  <td style={{ padding: '0.35rem 0.5rem', fontFamily: 'var(--font-mono)' }}>{num(r.timeMs, 0)} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

/* 4. Detailed Experiment Analysis */
export const DetailedExperimentAnalysis: React.FC<{ exp: ExperimentEntity }> = ({ exp }) => {
  const trainAcc = exp.metrics?.train_accuracy ?? 0;
  const testAcc = exp.metrics?.test_accuracy ?? 0;
  const gap = trainAcc - testAcc;
  const overfit = gap > 10;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', fontSize: '0.82rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600 }}>
        <HelpCircle size={15} /><span>Detailed Experiment Analysis</span>
      </div>
      <div style={{ padding: '0.6rem', borderRadius: 8, background: 'var(--color-surface-soft)', border: '1px solid var(--color-border)' }}>
        <strong>What happened during training:</strong> Ran <code>{((exp as any).model_config?.model_type) || exp.model_family}</code> on <strong>{exp.dataset_name}</strong> for {exp.metrics?.execution_time_ms ?? '—'} ms, reaching {num(testAcc)}% test accuracy (final loss {num(exp.metrics?.final_loss, 3)}).
      </div>
      <div style={{ padding: '0.6rem', borderRadius: 8, background: 'var(--color-surface-soft)', border: '1px solid var(--color-border)' }}>
        <strong>Overfitting check:</strong> Train accuracy ({num(trainAcc)}%) vs Test accuracy ({num(testAcc)}%) → gap of {num(gap, 1)}%. {overfit ? '⚠ Evidence of overfitting: model memorized training data.' : '✓ No significant overfitting detected.'}
      </div>
    </div>
  );
};

/* 5. Prediction Analysis (Confusion Matrix & Per-Class) */
export const PredictionAnalysisPanel: React.FC<{ exp: ExperimentEntity }> = ({ exp }) => {
  const cm: number[][] | undefined = (exp.metrics as any)?.confusion_matrix;
  const precision = (exp.metrics as any)?.precision;
  const recall = (exp.metrics as any)?.recall;
  const f1 = exp.metrics?.f1_score;
  const total = cm ? cm.flat().reduce((a, b) => a + b, 0) : 0;
  const correct = cm ? cm.reduce((acc, row, i) => acc + (row[i] ?? 0), 0) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', fontSize: '0.82rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600 }}>
        <Target size={15} /><span>Prediction Analysis</span>
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <span className="tag-chip">F1: {num(f1, 3)}</span>
        {precision != null && <span className="tag-chip">Precision: {num(precision, 3)}</span>}
        {recall != null && <span className="tag-chip">Recall: {num(recall, 3)}</span>}
        {cm && <span className="tag-chip primary">Correct: {correct}/{total} ({total ? num((correct / total) * 100) : 0}%)</span>}
      </div>
      {cm ? (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: '0.78rem' }}>
            <thead>
              <tr>
                <th style={{ padding: '0.3rem 0.5rem' }}>Actual \ Pred</th>
                {cm[0]?.map((_, c) => <th key={c} style={{ padding: '0.3rem 0.5rem' }}>Class {c}</th>)}
              </tr>
            </thead>
            <tbody>
              {cm.map((row, r) => (
                <tr key={r}>
                  <td style={{ padding: '0.3rem 0.5rem', fontWeight: 600 }}>Class {r}</td>
                  {row.map((val, c) => (
                    <td key={c} style={{ padding: '0.35rem 0.65rem', textAlign: 'center', fontFamily: 'var(--font-mono)', background: r === c ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.1)', border: '1px solid var(--color-border)' }}>
                      {val}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ color: 'var(--color-text-secondary)' }}>Confusion matrix is available for runs that return per-sample predictions.</div>
      )}
    </div>
  );
};

/* 6. Quantum Trainability Analysis (Backend-calculated metrics only) */
export const QuantumTrainabilityPanel: React.FC<{ exp: ExperimentEntity }> = ({ exp }) => {
  const gradNorm = (exp.metrics as any)?.gradient_norm ?? (exp.metrics as any)?.grad_norm;
  const gradVar = (exp.metrics as any)?.gradient_variance;
  const depth = ((exp as any).model_config?.circuit_depth) ?? (exp.metrics as any)?.circuit_depth;
  const params = exp.metrics?.parameter_count;
  const lossHistory: number[] | undefined = (exp.metrics as any)?.loss_history;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', fontSize: '0.82rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600 }}>
        <TrendingDown size={15} /><span>Quantum Trainability Evidence</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.5rem' }}>
        <div className="metric-card"><span className="metric-card-label">Parameter Count</span><span className="metric-card-value" style={{ fontSize: '1.05rem' }}>{params ?? '—'}</span></div>
        <div className="metric-card"><span className="metric-card-label">Circuit Depth</span><span className="metric-card-value" style={{ fontSize: '1.05rem' }}>{depth ?? '—'}</span></div>
        {gradNorm != null && <div className="metric-card"><span className="metric-card-label">Gradient Norm</span><span className="metric-card-value" style={{ fontSize: '1.05rem' }}>{num(gradNorm, 4)}</span></div>}
        {gradVar != null && <div className="metric-card"><span className="metric-card-label">Gradient Variance</span><span className="metric-card-value" style={{ fontSize: '1.05rem' }}>{num(gradVar, 5)}</span></div>}
      </div>
      {lossHistory && lossHistory.length > 1 && (
        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
          Loss progression ({lossHistory.length} steps): {num(lossHistory[0], 3)} → {num(lossHistory[lossHistory.length - 1], 3)}
        </div>
      )}
      {gradNorm == null && gradVar == null && (
        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
          Gradient statistics were not recorded for this run. Run Trainability Check (Barren Plateaus) for full gradient variance sweeps.
        </div>
      )}
    </div>
  );
};
