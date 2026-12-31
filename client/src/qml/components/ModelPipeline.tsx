import React from 'react';

type Model = 'classical' | 'qke' | 'vqc' | 'hybrid';
// [step name, what comes out, type: c = classical, q = quantum, T suffix = trained]
type Stage = [string, string, 'c' | 'q' | 'cT' | 'qT'];

const PIPELINES: Record<Model, Stage[]> = {
  classical: [['Input features', 'x', 'c'], ['Scaling', 'x scaled', 'c'], ['Learning algorithm', 'decision rule', 'cT'], ['Prediction', 'class', 'c']],
  qke: [['Input features', 'x', 'c'], ['Quantum feature map', 'state |φ(x)⟩', 'q'], ['Compare two states', 'K(a,b) = |⟨φ(a)|φ(b)⟩|²', 'q'], ['SVM', 'decision rule', 'cT'], ['Prediction', 'class', 'c']],
  vqc: [['Input features', 'x', 'c'], ['Quantum feature map', 'state |φ(x)⟩', 'q'], ['Adjustable circuit', 'state W(θ)|φ(x)⟩', 'qT'], ['Measurement', 'probability p', 'q'], ['Prediction', 'class', 'c']],
  hybrid: [['Input features', 'x', 'c'], ['Neural network layer', 'angles', 'cT'], ['Quantum circuit', 'measured values', 'qT'], ['Output layer', 'class scores', 'cT'], ['Prediction', 'class', 'c']],
};

export const ModelPipeline: React.FC<{ model: Model }> = ({ model }) => (
  <div className="glass-panel" style={{ minWidth: 0 }}>
    <h3 style={{ margin: '0 0 0.8rem', fontSize: '1rem' }}>How data moves through this model</h3>
    <ol style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', listStyle: 'none', margin: 0, padding: 0 }}>
      {PIPELINES[model].map(([name, out, type], i) => (
        <li key={name} style={{ flex: '1 1 150px', padding: '0.6rem 0.75rem', borderRadius: 8, background: 'var(--color-surface-soft)', border: `2px ${type.startsWith('q') ? 'solid var(--color-primary)' : 'solid var(--color-border-strong)'}` }}>
          <div style={{ fontWeight: 600 }}>{i + 1}. {name}</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>Gives: {out}</div>
          <div style={{ fontSize: '0.75rem', marginTop: '0.3rem' }}>{type.startsWith('q') ? 'Quantum' : 'Classical'}{type.endsWith('T') ? ', learns during training' : ''}</div>
        </li>
      ))}
    </ol>
  </div>
);