import React, { useState } from 'react';

interface Props {
  model: 'classical' | 'qke' | 'vqc' | 'hybrid';
  nTrain: number; nTest: number; features: number; qubits: number;
  reps: number; iterations: number; algorithm: string; featureMap: string;
  ansatz: string; encoding: string; params?: number;
}

/* One qubit, Ry(x) on |0⟩: the chance of reading 1 is sin²(x/2) */
const AngleDemo: React.FC = () => {
  const [x, setX] = useState(1.57);
  const p = Math.round(Math.sin(x / 2) ** 2 * 100);
  return (
    <div style={{ marginTop: '0.8rem' }}>
      <label style={{ display: 'block' }}>Try it: move one data value (x = {x.toFixed(2)})</label>
      <input type="range" className="range-slider" min={0} max={3.14} step={0.01} value={x} onChange={(e) => setX(Number(e.target.value))} />
      <div style={{ height: 8, borderRadius: 4, background: 'var(--color-border)' }} aria-hidden="true">
        <div style={{ width: `${p}%`, height: '100%', borderRadius: 4, background: 'var(--color-primary)' }} />
      </div>
      <div>With an Ry rotation, this qubit now reads 1 with {p}% probability.</div>
    </div>
  );
};

export const ModelExplainer: React.FC<Props> = (p) => {
  const [step, setStep] = useState(0);
  const pairs = (p.nTrain * (p.nTrain - 1)) / 2;
  const load = { title: 'Take your data', text: `${p.nTrain} samples are used for learning. ${p.nTest} are hidden until the final test. Each sample has ${p.features} feature(s).` };
  const test = { title: 'Test it', text: `The model predicts the ${p.nTest} hidden samples. The share it gets right is the test accuracy.` };
  const encode = { title: 'Put data into qubits', demo: true, text: `Each number becomes a rotation angle on a qubit (${p.qubits} qubits here).` };

  const flows: Record<Props['model'], { title: string; text: string; demo?: boolean }[]> = {
    classical: [
      load,
      { title: 'Scale the values', text: 'Features are put on a similar scale so that large numbers do not dominate.' },
      { title: 'Learn a boundary', text: `${p.algorithm} looks for a rule that separates the classes. No quantum circuit is used.` },
      test,
    ],
    qke: [
      load,
      { ...encode, text: `${encode.text} The ${p.featureMap} circuit does this.` },
      { title: 'Compare samples', text: `The circuit measures how similar two quantum states are (0 to 1). Training has ${pairs.toLocaleString()} different pairs to compare.` },
      { title: 'Draw the boundary', text: 'A normal SVM uses the similarity table to separate the classes. The circuit itself is not trained.' },
      test,
    ],
    vqc: [
      load,
      { ...encode, text: `${encode.text} The ${p.featureMap} circuit does this.` },
      { title: 'Apply adjustable gates', text: `The ${p.ansatz} circuit repeats ${p.reps} time(s). Its angles are the model's "knobs".` },
      { title: 'Measure', text: 'Reading the qubits gives probabilities, which are turned into a class prediction.' },
      { title: 'Adjust and repeat', text: `The SPSA optimizer nudges the angles to reduce the error, for up to ${p.iterations} iterations.` },
      test,
    ],
    hybrid: [
      load,
      { title: 'Classical layer', text: 'A small neural network layer mixes your features and prepares values for the qubits.' },
      { ...encode, text: `${encode.text} Encoding: ${p.encoding}.` },
      { title: 'Quantum layer', text: `The ${p.ansatz} circuit (${p.reps} layer(s)) transforms the state, then the qubits are measured.` },
      { title: 'Predict', text: 'A classical output layer turns the measurements into a class.' },
      { title: 'Learn from mistakes', text: `The error is sent backwards to update both parts, over ${p.iterations} epochs.` },
      test,
    ],
  };

  const steps = flows[p.model];
  const i = Math.min(step, steps.length - 1);
  const s = steps[i];

  return (
    <div className="glass-panel" style={{ minWidth: 0 }}>
      <div className="panel-header">
        <div className="panel-title"><span>How this model works</span></div>
        {p.params !== undefined && <span className="tag-chip">{p.params} adjustable parameters</span>}
      </div>
      <ol style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', listStyle: 'none', margin: 0, padding: 0 }}>
        {steps.map((st, n) => (
          <li key={st.title}>
            <button type="button" aria-current={n === i ? 'step' : undefined} className={`btn btn-sm ${n === i ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setStep(n)}>
              {n + 1}. {st.title}
            </button>
          </li>
        ))}
      </ol>
      <div aria-live="polite" style={{ marginTop: '0.8rem', maxWidth: '70ch', fontSize: '0.88rem', lineHeight: 1.6 }}>
        {s.text}
        {s.demo && <AngleDemo />}
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.8rem' }}>
        <button type="button" className="btn btn-secondary btn-sm" disabled={i === 0} onClick={() => setStep(i - 1)}>Back</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setStep(i === steps.length - 1 ? 0 : i + 1)}>{i === steps.length - 1 ? 'Start again' : 'Next step'}</button>
      </div>
    </div>
  );
};