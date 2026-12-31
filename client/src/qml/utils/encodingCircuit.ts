export interface CircuitGateStep {
  qubit: number;
  label: string;
  target?: number; // for 2-qubit gates like CNOT/CZ/RZZ
}

export interface StateProb {
  basis: string;
  prob: number;
}

export interface EncodingCircuitResult {
  nQubits: number;
  qasm: string;
  columns: CircuitGateStep[][];
  probabilities: StateProb[];
}

type Complex = [number, number];

const cAdd = (a: Complex, b: Complex): Complex => [a[0] + b[0], a[1] + b[1]];
const cMul = (a: Complex, b: Complex): Complex => [
  a[0] * b[0] - a[1] * b[1],
  a[0] * b[1] + a[1] * b[0],
];

function applySingleQubit(
  state: Complex[],
  nQubits: number,
  q: number,
  u00: Complex,
  u01: Complex,
  u10: Complex,
  u11: Complex
) {
  const dim = 1 << nQubits;
  const bit = 1 << (nQubits - 1 - q);
  for (let i = 0; i < dim; i++) {
    if ((i & bit) === 0) {
      const j = i | bit;
      const a = state[i];
      const b = state[j];
      state[i] = cAdd(cMul(u00, a), cMul(u01, b));
      state[j] = cAdd(cMul(u10, a), cMul(u11, b));
    }
  }
}

const applyH = (s: Complex[], n: number, q: number) => {
  const inv = 1 / Math.SQRT2;
  applySingleQubit(s, n, q, [inv, 0], [inv, 0], [inv, 0], [-inv, 0]);
};

const applyX = (s: Complex[], n: number, q: number) => {
  applySingleQubit(s, n, q, [0, 0], [1, 0], [1, 0], [0, 0]);
};

const applyRx = (s: Complex[], n: number, q: number, theta: number) => {
  const c = Math.cos(theta / 2);
  const sn = Math.sin(theta / 2);
  applySingleQubit(s, n, q, [c, 0], [0, -sn], [0, -sn], [c, 0]);
};

const applyRy = (s: Complex[], n: number, q: number, theta: number) => {
  const c = Math.cos(theta / 2);
  const sn = Math.sin(theta / 2);
  applySingleQubit(s, n, q, [c, 0], [-sn, 0], [sn, 0], [c, 0]);
};

const applyRz = (s: Complex[], n: number, q: number, theta: number) => {
  const c = Math.cos(theta / 2);
  const sn = Math.sin(theta / 2);
  applySingleQubit(s, n, q, [c, -sn], [0, 0], [0, 0], [c, sn]);
};

function applyCnot(state: Complex[], nQubits: number, ctrl: number, tgt: number) {
  const dim = 1 << nQubits;
  const cBit = 1 << (nQubits - 1 - ctrl);
  const tBit = 1 << (nQubits - 1 - tgt);
  for (let i = 0; i < dim; i++) {
    if ((i & cBit) !== 0 && (i & tBit) === 0) {
      const j = i | tBit;
      const tmp = state[i];
      state[i] = state[j];
      state[j] = tmp;
    }
  }
}

function applyCz(state: Complex[], nQubits: number, ctrl: number, tgt: number) {
  const dim = 1 << nQubits;
  const cBit = 1 << (nQubits - 1 - ctrl);
  const tBit = 1 << (nQubits - 1 - tgt);
  for (let i = 0; i < dim; i++) {
    if ((i & cBit) !== 0 && (i & tBit) !== 0) {
      state[i] = [-state[i][0], -state[i][1]];
    }
  }
}

export function buildEncodingCircuit(
  encoding: string,
  features: number[],
  range: { min: number; max: number }
): EncodingCircuitResult {
  const f = features.slice(0, 6);
  const mid = (range.min + range.max) / 2;

  let nQubits = Math.max(1, f.length);
  if (encoding === 'amplitude') {
    nQubits = Math.max(1, Math.ceil(Math.log2(Math.max(2, f.length))));
  } else if (encoding === 'dense_angle') {
    nQubits = Math.max(1, Math.ceil(f.length / 2));
  }
  nQubits = Math.min(nQubits, 6);

  const dim = 1 << nQubits;
  const state: Complex[] = Array.from({ length: dim }, (_, i) => (i === 0 ? [1, 0] : [0, 0]));
  const qasmLines: string[] = [
    'OPENQASM 2.0;',
    'include "qelib1.inc";',
    `qreg q[${nQubits}];`,
  ];
  const columns: CircuitGateStep[][] = [];

  if (encoding === 'angle') {
    const col: CircuitGateStep[] = [];
    for (let q = 0; q < nQubits; q++) {
      const th = f[q] ?? 0;
      applyRy(state, nQubits, q, th);
      qasmLines.push(`ry(${th.toFixed(3)}) q[${q}];`);
      col.push({ qubit: q, label: `RY(${th.toFixed(2)})` });
    }
    columns.push(col);
  } else if (encoding === 'angle_x') {
    const col: CircuitGateStep[] = [];
    for (let q = 0; q < nQubits; q++) {
      const th = f[q] ?? 0;
      applyRx(state, nQubits, q, th);
      qasmLines.push(`rx(${th.toFixed(3)}) q[${q}];`);
      col.push({ qubit: q, label: `RX(${th.toFixed(2)})` });
    }
    columns.push(col);
  } else if (encoding === 'angle_z' || encoding === 'phase') {
    const hCol: CircuitGateStep[] = [];
    const rzCol: CircuitGateStep[] = [];
    for (let q = 0; q < nQubits; q++) {
      const th = f[q] ?? 0;
      applyH(state, nQubits, q);
      applyRz(state, nQubits, q, th);
      qasmLines.push(`h q[${q}];`, `rz(${th.toFixed(3)}) q[${q}];`);
      hCol.push({ qubit: q, label: 'H' });
      rzCol.push({ qubit: q, label: `${encoding === 'phase' ? 'P' : 'RZ'}(${th.toFixed(2)})` });
    }
    columns.push(hCol, rzCol);
  } else if (encoding === 'dense_angle') {
    const ryCol: CircuitGateStep[] = [];
    const rzCol: CircuitGateStep[] = [];
    for (let q = 0; q < nQubits; q++) {
      const th1 = f[2 * q] ?? 0;
      const th2 = f[2 * q + 1] ?? 0;
      applyRy(state, nQubits, q, th1);
      applyRz(state, nQubits, q, th2);
      qasmLines.push(`ry(${th1.toFixed(3)}) q[${q}];`, `rz(${th2.toFixed(3)}) q[${q}];`);
      ryCol.push({ qubit: q, label: `RY(${th1.toFixed(2)})` });
      rzCol.push({ qubit: q, label: `RZ(${th2.toFixed(2)})` });
    }
    columns.push(ryCol, rzCol);
  } else if (encoding === 'basis') {
    const col: CircuitGateStep[] = [];
    for (let q = 0; q < nQubits; q++) {
      const bit = (f[q] ?? 0) >= mid ? 1 : 0;
      if (bit === 1) {
        applyX(state, nQubits, q);
        qasmLines.push(`x q[${q}];`);
        col.push({ qubit: q, label: 'X' });
      } else {
        col.push({ qubit: q, label: 'I' });
      }
    }
    columns.push(col);
  } else if (encoding === 'amplitude') {
    const padded = Array.from({ length: dim }, (_, i) => f[i] ?? 0);
    const norm = Math.sqrt(padded.reduce((acc, v) => acc + v * v, 0)) || 1;
    for (let i = 0; i < dim; i++) {
      state[i] = [padded[i] / norm, 0];
    }
    const col: CircuitGateStep[] = [];
    for (let q = 0; q < nQubits; q++) {
      const ang = 2 * Math.acos(Math.min(1, Math.max(-1, (f[q] ?? 0) / norm)));
      qasmLines.push(`ry(${ang.toFixed(3)}) q[${q}]; // amplitude prep`);
      col.push({ qubit: q, label: `Amp(${(padded[q] / norm).toFixed(2)})` });
    }
    columns.push(col);
  } else if (encoding === 'zz' || encoding === 'iqp') {
    const hCol: CircuitGateStep[] = [];
    const rzCol: CircuitGateStep[] = [];
    for (let q = 0; q < nQubits; q++) {
      const th = f[q] ?? 0;
      applyH(state, nQubits, q);
      applyRz(state, nQubits, q, 2 * th);
      qasmLines.push(`h q[${q}];`, `rz(${(2 * th).toFixed(3)}) q[${q}];`);
      hCol.push({ qubit: q, label: 'H' });
      rzCol.push({ qubit: q, label: `RZ(${(2 * th).toFixed(2)})` });
    }
    columns.push(hCol, rzCol);
    for (let q = 0; q < nQubits - 1; q++) {
      const phi = encoding === 'zz'
        ? 2 * (Math.PI - (f[q] ?? 0)) * (Math.PI - (f[q + 1] ?? 0))
        : (f[q] ?? 0) * (f[q + 1] ?? 0);
      applyCnot(state, nQubits, q, q + 1);
      applyRz(state, nQubits, q + 1, phi);
      applyCnot(state, nQubits, q, q + 1);
      qasmLines.push(
        `cx q[${q}], q[${q + 1}];`,
        `rz(${phi.toFixed(3)}) q[${q + 1}];`,
        `cx q[${q}], q[${q + 1}];`
      );
      columns.push([
        { qubit: q, label: '●', target: q + 1 },
        { qubit: q + 1, label: `RZZ(${phi.toFixed(2)})` },
      ]);
    }
  } else {
    // pauli, reuploading, hamiltonian
    const rCol: CircuitGateStep[] = [];
    for (let q = 0; q < nQubits; q++) {
      const th = f[q] ?? 0;
      applyH(state, nQubits, q);
      applyRy(state, nQubits, q, th);
      qasmLines.push(`h q[${q}];`, `ry(${th.toFixed(3)}) q[${q}];`);
      rCol.push({ qubit: q, label: `H·RY(${th.toFixed(2)})` });
    }
    columns.push(rCol);
    if (nQubits > 1) {
      const entCol: CircuitGateStep[] = [];
      for (let q = 0; q < nQubits - 1; q++) {
        applyCz(state, nQubits, q, q + 1);
        qasmLines.push(`cz q[${q}], q[${q + 1}];`);
        entCol.push({ qubit: q, label: 'CZ', target: q + 1 });
      }
      columns.push(entCol);
    }
  }

  const probabilities: StateProb[] = state
    .map((amp, idx) => ({
      basis: `|${idx.toString(2).padStart(nQubits, '0')}⟩`,
      prob: amp[0] * amp[0] + amp[1] * amp[1],
    }))
    .sort((a, b) => b.prob - a.prob)
    .slice(0, 8);

  return { nQubits, qasm: qasmLines.join('\n'), columns, probabilities };
}

export function parseQasmToCircuit(qasm: string): { nQubits: number; columns: CircuitGateStep[][] } {
  const lines = qasm.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//') && !l.startsWith('OPENQASM') && !l.startsWith('include') && !l.startsWith('creg') && !l.startsWith('barrier') && !l.startsWith('measure'));
  let nQubits = 2;
  const qregMatch = qasm.match(/qreg\s+\w+\[(\d+)\]/);
  if (qregMatch) nQubits = Math.max(1, parseInt(qregMatch[1], 10));

  const columns: CircuitGateStep[][] = [];
  let currentCol: CircuitGateStep[] = [];
  const usedInCol = new Set<number>();

  const flushCol = () => {
    if (currentCol.length > 0) {
      columns.push(currentCol);
      currentCol = [];
      usedInCol.clear();
    }
  };

  for (const line of lines) {
    if (line.startsWith('qreg')) continue;
    const twoQ = line.match(/^(\w+)(?:\([^)]*\))?\s+\w+\[(\d+)\]\s*,\s*\w+\[(\d+)\]/);
    if (twoQ) {
      const gate = twoQ[1].toUpperCase();
      const q1 = parseInt(twoQ[2], 10);
      const q2 = parseInt(twoQ[3], 10);
      if (usedInCol.has(q1) || usedInCol.has(q2)) flushCol();
      usedInCol.add(q1);
      usedInCol.add(q2);
      currentCol.push({ qubit: q1, label: '●', target: q2 });
      currentCol.push({ qubit: q2, label: gate === 'CX' ? '⊕' : gate });
      flushCol();
      continue;
    }
    const oneQ = line.match(/^(\w+)(?:\(([^)]*)\))?\s+\w+\[(\d+)\]/);
    if (oneQ) {
      const gate = oneQ[1].toUpperCase();
      const param = oneQ[2];
      const q = parseInt(oneQ[3], 10);
      if (usedInCol.has(q)) flushCol();
      usedInCol.add(q);
      const shortParam = param ? `(${param.length > 6 ? param.slice(0, 5) + '…' : param})` : '';
      currentCol.push({ qubit: q, label: `${gate}${shortParam}` });
    }
  }
  flushCol();
  return { nQubits, columns: columns.slice(0, 24) };
}
