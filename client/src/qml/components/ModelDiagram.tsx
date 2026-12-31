import React, { useState } from 'react';
import { StepGuide } from './StepGuide';

type Model = 'classical' | 'qke' | 'vqc' | 'hybrid';
interface Props { model: Model; qubits: number; reps: number }

// Each step: [title, equation, explanation]. Step order matches the diagram blocks.
const STEPS: Record<Model, [string, string, string][]> = {
  vqc: [
    ['Data', 'x = (x₁ … xₙ)', 'One sample enters.'],
    ['Encoding', '|Φ(x)⟩ = U(x)|0⟩^⊗n', 'The numbers become rotation and phase angles.'],
    ['Ansatz', '|ψ⟩ = W(θ)|Φ(x)⟩', 'Trainable rotations turn each qubit. CX gates link them.'],
    ['Measure', 'p = ⟨ψ|M|ψ⟩', 'Repeated measurements give a probability.'],
    ['Optimizer', 'θₖ₊₁ = θₖ − aₖ ĝₖ', 'The loss is computed and SPSA moves θ downhill. Then the circuit runs again.'],
  ],
  qke: [
    ['Data', 'pair (a, b)', 'Two samples are picked.'],
    ['Encode a', '|Φ(a)⟩ = U(a)|0⟩', 'The first sample becomes a quantum state.'],
    ['Undo b', 'U†(b) U(a)|0⟩', 'The circuit for the second sample is run backwards.'],
    ['Measure', 'K(a,b) = |⟨Φ(b)|Φ(a)⟩|²', 'The chance of reading all zeros is the similarity. A simulator may calculate it directly.'],
    ['SVM', 'f(x) = Σ αᵢ yᵢ K(xᵢ,x) + c', 'All similarities fill a table. The SVM learns the weights α from it.'],
  ],
  hybrid: [
    ['Data', 'x', 'One sample enters.'],
    ['Neural layer', 'h = σ(Ax + b)', 'A classical layer turns features into angles.'],
    ['Quantum layer', '|ψ⟩ = W(θ) U(h)|0⟩', 'The circuit encodes h and applies trainable gates.'],
    ['Output', 'ŷ = softmax(Cz + d)', 'Measured values z become class probabilities.'],
    ['Optimizer', 'w ← w − η ∇L', 'Gradients update the neural weights and the circuit angles together.'],
  ],
  classical: [
    ['Data', 'x', 'One sample enters.'],
    ['Scaling', 'x′ = (x − μ) / s', 'Features are put on a similar scale.'],
    ['Algorithm', 'ŷ = f(x′; w)', 'The chosen algorithm applies its rule.'],
    ['Prediction', 'class = ŷ', 'A class comes out.'],
    ['Learning', 'choose w to reduce error', 'How w is found depends on the algorithm. No quantum circuit is used.'],
  ],
};

const INK = 'var(--color-text-primary)';

// Which zoomed drawing each step opens
const ZOOM: Record<Model, string[]> = {
  vqc: ['table', 'encode', 'circuit', 'counts', 'curve'],
  qke: ['table', 'encode', 'reverse', 'counts', 'margin'],
  hybrid: ['table', 'neuron', 'circuit', 'softmax', 'curve'],
  classical: ['table', 'scale', 'boundary', 'boundary', 'curve'],
};

const Zoom: React.FC<{ kind: string }> = ({ kind }) => {
  const txt = (x: number, y: number, t: string, size = 13) => <text key={`${x}-${y}`} x={x} y={y} textAnchor="middle" fontSize={size} fill={INK} stroke="none">{t}</text>;
  const box = (x: number, y: number, t: string, color = '#8b5cf6', w = 74) => (
    <g key={`b${x}-${y}`}>
      <rect x={x - w / 2} y={y - 16} width={w} height={32} rx={6} fill="var(--color-surface)" stroke={color} strokeWidth={2} />
      {txt(x, y + 4, t, 12)}
    </g>
  );
  const arrow = (x1: number, y1: number, x2: number, y2: number) => <path key={`a${x1}-${y1}-${x2}-${y2}`} d={`M ${x1} ${y1} L ${x2} ${y2}`} stroke={INK} strokeWidth={1.5} markerEnd="url(#tip)" />;
  const wires = (ys: number[]) => ys.map((y, i) => <g key={y}>{txt(25, y + 4, `q${i}`)}<path d={`M 45 ${y} H 580`} stroke="var(--color-border-strong)" /></g>);
  const cx = (x: number) => <g stroke="#ec4899" strokeWidth={2} fill="none"><path d={`M ${x} 55 V 134`} /><circle cx={x} cy={55} r={5} fill="#ec4899" /><circle cx={x} cy={125} r={9} /></g>;

  const art: Record<string, React.ReactNode> = {
    table: <>
      {['feature 1', 'feature 2', 'label'].map((h, i) => box(150 + i * 150, 35, h, '#64748b', 130))}
      {[['0.42', '2.10', 'class 0'], ['2.75', '0.63', 'class 1'], ['1.10', '1.95', 'class 0']].map((r, j) => r.map((v, i) => box(150 + i * 150, 75 + j * 36, v, '#3b82f6', 130)))}
      {txt(300, 195, 'Each row is one sample. The label is used to learn, never fed into the circuit.')}
    </>,
    encode: <>
      {wires([55, 125])}
      {[55, 125].map((y, i) => <g key={y}>{box(100, y, 'H', '#3b82f6', 40)}{box(200, y, `P(2x${i + 1})`, '#3b82f6')}</g>)}
      {cx(290)}{box(390, 125, 'P(φ₁₂)', '#8b5cf6')}{cx(490)}
      {txt(100, 170, 'superposition')}{txt(200, 170, 'store each value')}{txt(390, 170, 'store the interaction')}
      {txt(300, 198, 'φ₁₂ = 2(π − x₁)(π − x₂)   (example: ZZ feature map)')}
    </>,
    circuit: <>
      {wires([55, 125])}
      {box(120, 55, 'Ry(θ₁)')}{box(120, 125, 'Ry(θ₂)')}{cx(250)}{box(380, 55, 'Ry(θ₃)')}{box(380, 125, 'Ry(θ₄)')}{box(520, 90, 'repeat', '#64748b')}
      {txt(120, 170, 'rotate')}{txt(250, 170, 'entangle')}{txt(380, 170, 'rotate again')}
      {txt(300, 198, 'Ry(θ) = [[cos θ/2, −sin θ/2], [sin θ/2, cos θ/2]]')}
    </>,
    reverse: <>
      {wires([75, 135])}
      {box(150, 105, 'U(a)', '#3b82f6', 120)}{box(340, 105, 'U†(b)', '#8b5cf6', 120)}{box(500, 105, 'measure', '#22c55e')}
      {txt(300, 30, 'If a and b are the same, U†(b) undoes U(a)')}
      {txt(300, 190, 'so the result is always 00 and K(a,b) = 1')}
    </>,
    counts: <>
      {[['00', 52], ['01', 13], ['10', 23], ['11', 12]].map(([k, v], i) => <g key={k}>
        <rect x={100 + i * 110} y={160 - Number(v) * 2.2} width={60} height={Number(v) * 2.2} fill="#22c55e" opacity={0.7} />
        {txt(130 + i * 110, 152 - Number(v) * 2.2, `${v}%`)}{txt(130 + i * 110, 178, String(k))}
      </g>)}
      {txt(300, 202, 'Example counts. VQC groups outcomes into classes; a kernel uses the share of 00.')}
    </>,
    curve: <>
      <path d="M 60 40 C 150 40, 210 185, 300 175 S 450 70, 540 50" fill="none" stroke={INK} strokeWidth={2} />
      <circle cx={150} cy={90} r={7} fill="#f59e0b" /><circle cx={225} cy={160} r={7} fill="#22c55e" />
      {arrow(162, 102, 213, 148)}{txt(120, 100, 'now: θₖ')}{txt(205, 188, 'next: θₖ₊₁')}
      {txt(400, 140, 'height = loss')}{txt(400, 160, 'left to right = parameter value')}
      {txt(300, 24, 'forward pass → loss → update → repeat')}
    </>,
    margin: <>
      <path d="M 250 190 L 390 20" stroke={INK} strokeWidth={2.5} />
      <path d="M 210 190 L 350 20 M 290 190 L 430 20" stroke={INK} strokeDasharray="5 5" />
      {[[150, 60], [200, 100], [180, 140], [272, 115]].map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r={8} fill="#3b82f6" />)}
      {[[440, 60], [420, 130], [480, 110], [368, 95]].map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r={8} fill="#f59e0b" />)}
      {txt(90, 30, 'class −1')}{txt(510, 30, 'class +1')}
      {txt(300, 205, 'Dots on the dashed lines are support vectors. They decide the boundary.')}
    </>,
    neuron: <>
      {[50, 110, 170].map((y, i) => <g key={y}>{box(80, y, `x${i + 1}`, '#3b82f6', 50)}{arrow(108, y, 232, 110)}{txt(165, (y + 110) / 2 - 6, `× w${i + 1}`)}</g>)}
      {box(280, 110, 'Σ + bias', '#22c55e', 90)}{arrow(327, 110, 372, 110)}{box(410, 110, 'σ', '#22c55e', 60)}{arrow(442, 110, 492, 110)}{box(530, 110, 'angle h', '#8b5cf6')}
      {txt(360, 180, 'h = σ(w₁x₁ + w₂x₂ + w₃x₃ + b)')}
    </>,
    softmax: <>
      {box(90, 105, 'values z', '#22c55e')}{arrow(130, 105, 180, 105)}{box(240, 105, 'weights', '#22c55e', 100)}{arrow(292, 105, 342, 105)}
      {[0.8, 0.2].map((v, i) => <g key={v}><rect x={360} y={65 + i * 55} width={v * 180} height={28} fill={i ? '#f59e0b' : '#3b82f6'} />{txt(455, 112 + i * 40 - (i ? 0 : 58), `class ${i}: ${v * 100}%`)}</g>)}
      {txt(300, 195, 'softmax makes the scores add up to 100% (example values)')}
    </>,
    scale: <>
      {[60, 150].map((y) => <path key={y} d={`M 60 ${y} H 540`} stroke={INK} />)}
      {[[70, 180], [110, 260], [190, 340], [520, 480]].map(([a, b]) => <g key={a}><circle cx={a} cy={60} r={6} fill="#3b82f6" /><circle cx={b} cy={150} r={6} fill="#22c55e" />{arrow(a, 70, b, 140)}</g>)}
      {txt(300, 35, 'before: raw values')}{txt(300, 185, 'after: centred and similar in spread')}
    </>,
    boundary: <>
      {['Straight line', 'Curve', 'Tree steps'].map((t, i) => <g key={t}>
        <rect x={25 + i * 195} y={30} width={160} height={140} rx={8} fill="none" stroke="var(--color-border-strong)" />
        {txt(105 + i * 195, 190, t)}
      </g>)}
      <g fill="none" stroke="#f59e0b" strokeWidth={3}>
        <path d="M 40 155 L 170 45" /><path d="M 235 150 Q 300 -10 365 150" /><path d="M 420 140 H 470 V 100 H 520 V 55 H 565" />
      </g>
      {txt(300, 18, 'Different algorithms draw different boundaries')}
    </>,
  };

  return (
    <svg viewBox="0 0 600 215" style={{ width: '100%', maxWidth: 760, height: 'auto', display: 'block', margin: '0.6rem auto 0', border: '1px solid var(--color-border)', borderRadius: 10 }} role="img" aria-label="Zoomed view of the selected step">
      <defs><marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill={INK} /></marker></defs>
      {art[kind]}
    </svg>
  );
};

export const ModelDiagram: React.FC<Props> = ({ model, qubits, reps }) => {
  const [step, setStep] = useState(0);
  const steps = STEPS[model];
  const n = Math.max(1, Math.min(4, qubits)); // draw at most 4 wires
  const wire = (q: number) => 120 + q * (n > 1 ? 150 / (n - 1) : 0) + (n > 1 ? 0 : 75);
  const quantum = model === 'qke' || model === 'vqc' || model === 'hybrid';

  const block = (i: number, x: number, w: number, fill: string, children?: React.ReactNode) => (
    <g role="button" tabIndex={0} aria-label={steps[i][0]} style={{ cursor: 'pointer' }} onClick={() => setStep(i)} onKeyDown={(e) => { if (e.key === 'Enter') setStep(i); }}>
      <rect x={x} y={80} width={w} height={230} rx={16} fill={fill} fillOpacity={0.14} stroke={step === i ? 'var(--color-primary)' : fill} strokeWidth={step === i ? 4 : 1.5} />
      <text x={x + w / 2} y={100} textAnchor="middle" fontSize="14" fontWeight="700" fill={INK}>{steps[i][0]}</text>
      <text x={x + w / 2} y={303} textAnchor="middle" fontSize="10" fill={INK}>{steps[i][1]}</text>
      {children}
    </g>
  );

  const gates = (x: number, label: string, color: string, links = false) => (
    <>
      {links && Array.from({ length: n - 1 }).map((_, q) => (
        <g key={q} stroke={color} strokeWidth={2} fill="none">
          <path d={`M ${x + 34 + q * 16} ${wire(q)} V ${wire(q + 1) + 7}`} />
          <circle cx={x + 34 + q * 16} cy={wire(q)} r={4} fill={color} />
          <circle cx={x + 34 + q * 16} cy={wire(q + 1)} r={7} />
        </g>
      ))}
      {Array.from({ length: n }).map((_, q) => (
        <g key={q}>
          <rect x={x - 19} y={wire(q) - 13} width={38} height={26} rx={5} fill="var(--color-surface)" stroke={color} strokeWidth={2} />
          <text x={x} y={wire(q) + 4} textAnchor="middle" fontSize="11" fill={INK}>{label}</text>
        </g>
      ))}
    </>
  );

  const meters = (x: number) => Array.from({ length: n }).map((_, q) => (
    <g key={q} stroke={INK} fill="var(--color-surface)">
      <rect x={x - 14} y={wire(q) - 13} width={28} height={26} rx={3} />
      <path d={`M ${x - 9} ${wire(q) + 6} a 9 9 0 0 1 18 0 M ${x} ${wire(q) + 6} l 8 -13`} fill="none" />
    </g>
  ));

  const chip = (x: number, label: string) => (
    <g>
      <rect x={x - 45} y={180} width={90} height={32} rx={8} fill="var(--color-surface)" stroke="var(--color-border-strong)" />
      <text x={x} y={201} textAnchor="middle" fontSize="12" fill={INK}>{label}</text>
    </g>
  );

  const last = model === 'qke' ? (
    <g>
      {Array.from({ length: 25 }).map((_, k) => {
        const r = Math.floor(k / 5), c = k % 5;
        return <rect key={k} x={778 + c * 22} y={125 + r * 22} width={20} height={20} fill="#8b5cf6" opacity={Math.max(0.12, 1 - Math.abs(r - c) * 0.27)} />;
      })}
      <text x={832} y={260} textAnchor="middle" fontSize="11" fill={INK}>similarity table (example)</text>
    </g>
  ) : (
    <g fill="none" stroke={INK} strokeWidth={2}>
      <path d="M 765 150 C 790 110, 815 230, 850 235 S 885 170, 900 160" />
      <circle cx={790} cy={160} r={5} fill="#f59e0b" />
      <circle cx={832} cy={229} r={5} fill="#22c55e" />
      <path d="M 798 170 L 824 216 m -10 -7 l 10 7 l 1 -12" />
      <text x={832} y={270} textAnchor="middle" fontSize="11" fill={INK} stroke="none">lower loss is better</text>
    </g>
  );

  return (
    <details className="glass-panel" style={{ minWidth: 0 }}>
      <summary style={{ cursor: 'pointer', fontSize: '1rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>
        How the selected model works
        <span style={{ marginLeft: '0.5rem', fontSize: '0.82rem', fontWeight: 400, color: 'var(--color-text-secondary)' }}>
          Select to explore the interactive workflow.
        </span>
      </summary>
      <style>{`.flow{stroke-dasharray:7 5;animation:flow 1s linear infinite}@keyframes flow{to{stroke-dashoffset:-24}}@media (prefers-reduced-motion:reduce){.flow{animation:none}}`}</style>
      <svg viewBox="0 0 920 370" style={{ width: '100%', height: 'auto', marginTop: '0.75rem' }} role="group" aria-label="Model workflow diagram">
        <ellipse cx={55} cy={145} rx={45} ry={11} fill="#3b82f6" fillOpacity={0.35} stroke="#3b82f6" />
        <path d="M 10 145 V 235 A 45 11 0 0 0 100 235 V 145" fill="#3b82f6" fillOpacity={0.15} stroke="#3b82f6" />
        {block(0, 6, 98, '#3b82f6')}
        {quantum && Array.from({ length: n }).map((_, q) => (
          <g key={q}>
            <text x={122} y={wire(q) + 4} fontSize="13" fill={INK}>|0⟩</text>
            <path d={`M 145 ${wire(q)} H 720`} stroke="var(--color-border-strong)" strokeWidth={1.5} />
          </g>
        ))}
        {model === 'vqc' && <>{block(1, 160, 140, '#3b82f6', gates(230, 'U(x)', '#3b82f6'))}{block(2, 320, 260, '#f59e0b', <>{gates(365, 'Ry θ', '#8b5cf6', true)}{gates(500, 'Ry θ', '#8b5cf6')}<text x={545} y={295} fontSize="12" fill={INK}>×{reps}</text></>)}{block(3, 600, 120, '#22c55e', meters(660))}</>}
        {model === 'qke' && <>{block(1, 160, 180, '#3b82f6', gates(250, 'U(a)', '#3b82f6'))}{block(2, 360, 210, '#8b5cf6', gates(465, 'U†(b)', '#8b5cf6'))}{block(3, 590, 130, '#22c55e', meters(655))}</>}
        {model === 'hybrid' && <>
          {block(1, 150, 140, '#22c55e', <g fill="var(--color-surface)" stroke="#22c55e">{[140, 195, 250].map((a) => [165, 225].map((b) => <path key={`${a}-${b}`} d={`M 180 ${a} L 260 ${b}`} />))}{[140, 195, 250].map((a) => <circle key={a} cx={180} cy={a} r={11} />)}{[165, 225].map((b) => <circle key={b} cx={260} cy={b} r={11} />)}</g>)}
          {block(2, 310, 290, '#f59e0b', <>{gates(350, 'U(h)', '#3b82f6')}{gates(435, 'Ry θ', '#8b5cf6', true)}{meters(560)}</>)}
          {block(3, 620, 110, '#22c55e', chip(675, 'class scores'))}
        </>}
        {model === 'classical' && <>{block(1, 150, 160, '#22c55e', chip(230, 'same scale'))}{block(2, 340, 210, '#f59e0b', chip(445, 'learned rule'))}{block(3, 580, 140, '#22c55e', chip(650, 'class'))}</>}
        {(model === 'vqc' || model === 'hybrid') && <>
          {Array.from({ length: n }).map((_, q) => <text key={q} x={model === 'vqc' ? 690 : 588} y={wire(q) - 3} fontSize="10" fill={INK}>z{q + 1}</text>)}
          <text x={450} y={338} textAnchor="middle" fontSize="13" fill={INK}>Loss: L(y, ŷ) compares predictions with labels</text>
        </>}
        {block(4, 750, 164, '#64748b', last)}
        <path className="flow" d="M 104 195 H 148 M 724 195 H 746" stroke="var(--color-primary)" strokeWidth={3} fill="none" />
        <path className="flow" d={model === 'qke' ? 'M 832 310 V 345 H 55 V 314' : `M 832 80 V 35 H ${model === 'hybrid' ? 220 : 450} V 76 ${model === 'hybrid' ? 'M 450 35 V 76' : ''}`} stroke="#f59e0b" strokeWidth={3} fill="none" />
        <text x={520} y={model === 'qke' ? 362 : 26} textAnchor="middle" fontSize="13" fill={INK}>{model === 'qke' ? 'Repeat for every training pair, then train the SVM' : 'Update what was learned, then run again (training only)'}</text>
      </svg>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
        {steps.map(([title], i) => (
          <button key={title} aria-pressed={i === step} className={`btn btn-sm ${i === step ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setStep(i)}>{i + 1}. {title}</button>
        ))}
        <button className="btn btn-secondary btn-sm" onClick={() => setStep((step + 1) % steps.length)}>Next step</button>
      </div>
      <Zoom kind={ZOOM[model][step]} />
      <StepGuide model={model} step={step} />
      <div aria-live="polite" style={{ marginTop: '0.7rem' }}>
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '1.05rem' }}>{steps[step][1]}</div>
        <p style={{ margin: '0.3rem 0 0', lineHeight: 1.6 }}>{steps[step][2]}</p>
        <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Schematic diagram{quantum ? `, showing ${n} of ${qubits} qubit(s). Your real circuit can use different gates.` : '.'}</p>
      </div>
    </details>
  );
};