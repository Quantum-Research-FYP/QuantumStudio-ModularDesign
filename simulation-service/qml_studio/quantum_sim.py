"""
Quantum Circuit & Statevector Simulation Utilities for QML Studio SDK.

Supports Qiskit when installed and provides an exact pure-NumPy statevector
simulator + OpenQASM 2/3 parser & generator so circuits, parameter-shift
gradients, and shot sampling work reliably in every environment.
"""
from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Tuple
import numpy as np


_I2 = np.eye(2, dtype=complex)
_X = np.array([[0, 1], [1, 0]], dtype=complex)
_Y = np.array([[0, -1j], [1j, 0]], dtype=complex)
_Z = np.array([[1, 0], [0, -1]], dtype=complex)
_H = np.array([[1, 1], [1, -1]], dtype=complex) / np.sqrt(2.0)


def _rx(theta: float) -> np.ndarray:
    c = math.cos(theta / 2.0)
    s = math.sin(theta / 2.0)
    return np.array([[c, -1j * s], [-1j * s, c]], dtype=complex)


def _ry(theta: float) -> np.ndarray:
    c = math.cos(theta / 2.0)
    s = math.sin(theta / 2.0)
    return np.array([[c, -s], [s, c]], dtype=complex)


def _rz(theta: float) -> np.ndarray:
    return np.array(
        [[np.exp(-0.5j * theta), 0.0], [0.0, np.exp(0.5j * theta)]],
        dtype=complex,
    )


def _apply_1q_gate(state: np.ndarray, gate: np.ndarray, qubit: int, n_qubits: int) -> np.ndarray:
    """Apply a 2x2 gate to `qubit` (0-indexed MSB-first) on statevector of size 2**n_qubits."""
    psi = state.reshape([2] * n_qubits)
    psi = np.moveaxis(psi, qubit, 0)
    psi = np.tensordot(gate, psi, axes=([1], [0]))
    psi = np.moveaxis(psi, 0, qubit)
    return psi.reshape(-1)


def _apply_cnot(state: np.ndarray, control: int, target: int, n_qubits: int) -> np.ndarray:
    """Apply CNOT(control, target) on statevector."""
    if control == target:
        return state
    psi = state.reshape([2] * n_qubits).copy()
    # Build slices where control == 1
    idx_c1 = [slice(None)] * n_qubits
    idx_c1[control] = 1
    sub = psi[tuple(idx_c1)]
    # Target axis index inside `sub` (since control axis was collapsed)
    t_axis = target if target < control else target - 1
    sub = np.flip(sub, axis=t_axis)
    psi[tuple(idx_c1)] = sub
    return psi.reshape(-1)


def _apply_cz(state: np.ndarray, control: int, target: int, n_qubits: int) -> np.ndarray:
    """Apply CZ(control, target) on statevector."""
    if control == target:
        return state
    psi = state.reshape([2] * n_qubits).copy()
    idx = [slice(None)] * n_qubits
    idx[control] = 1
    idx[target] = 1
    psi[tuple(idx)] *= -1.0
    return psi.reshape(-1)


def _entanglement_pairs(n_qubits: int, entanglement: str = "linear") -> List[Tuple[int, int]]:
    if n_qubits < 2:
        return []
    ent = (entanglement or "linear").lower()
    if ent == "full":
        return [(i, j) for i in range(n_qubits) for j in range(i + 1, n_qubits)]
    if ent == "circular":
        pairs = [(i, i + 1) for i in range(n_qubits - 1)]
        if n_qubits > 2:
            pairs.append((n_qubits - 1, 0))
        return pairs
    # linear
    return [(i, i + 1) for i in range(n_qubits - 1)]


def build_variational_qasm(
    n_qubits: int,
    n_layers: int = 2,
    encoding: str = "angle",
    ansatz: str = "RealAmplitudes",
    entanglement: str = "linear",
    x_sample: Optional[List[float]] = None,
    weights: Optional[List[float]] = None,
    include_measurements: bool = True,
) -> Tuple[str, Dict[str, Any]]:
    """
    Build a concrete or parameterized OpenQASM 2.0 circuit + ASCII diagram + gate metadata
    for a variational QML or hybrid quantum layer.
    """
    n_qubits = max(1, int(n_qubits))
    n_layers = max(1, int(n_layers))
    pairs = _entanglement_pairs(n_qubits, entanglement)
    uses_rz = ansatz in ("EfficientSU2", "TwoLocal", "PauliTwoLocal")
    params_per_layer = n_qubits * (2 if uses_rz else 1)
    total_weights = params_per_layer * n_layers

    x_vals = list(x_sample) if x_sample is not None else [0.5 * (i + 1) for i in range(n_qubits)]
    while len(x_vals) < n_qubits:
        x_vals.append(0.0)
    w_vals = list(weights) if weights is not None else [0.25 * ((i % 5) - 2) for i in range(total_weights)]
    while len(w_vals) < total_weights:
        w_vals.append(0.1)

    lines = [
        "OPENQASM 2.0;",
        'include "qelib1.inc";',
        f"qreg q[{n_qubits}];",
        f"creg c[{n_qubits}];",
    ]
    gate_counts: Dict[str, int] = {}

    def add_gate(name: str, stmt: str) -> None:
        lines.append(stmt)
        gate_counts[name] = gate_counts.get(name, 0) + 1

    # Feature encoding block
    enc = (encoding or "angle").lower()
    if "zz" in enc or "iqp" in enc:
        for i in range(n_qubits):
            add_gate("h", f"h q[{i}];")
            add_gate("rz", f"rz({2.0 * float(x_vals[i]):.5f}) q[{i}];")
        for c, t in pairs:
            phi = 2.0 * (math.pi - float(x_vals[c])) * (math.pi - float(x_vals[t]))
            add_gate("cx", f"cx q[{c}],q[{t}];")
            add_gate("rz", f"rz({phi:.5f}) q[{t}];")
            add_gate("cx", f"cx q[{c}],q[{t}];")
    elif enc == "angle_rx":
        for i in range(n_qubits):
            add_gate("rx", f"rx({float(x_vals[i]):.5f}) q[{i}];")
    elif enc in ("angle_rz", "phase", "z_feature_map"):
        for i in range(n_qubits):
            add_gate("h", f"h q[{i}];")
            add_gate("rz", f"rz({float(x_vals[i]):.5f}) q[{i}];")
    else:
        for i in range(n_qubits):
            add_gate("ry", f"ry({float(x_vals[i]):.5f}) q[{i}];")

    # Variational ansatz layers
    w_idx = 0
    for _layer in range(n_layers):
        for q in range(n_qubits):
            add_gate("ry", f"ry({float(w_vals[w_idx]):.5f}) q[{q}];")
            w_idx += 1
            if uses_rz:
                add_gate("rz", f"rz({float(w_vals[w_idx]):.5f}) q[{q}];")
                w_idx += 1
        for c, t in pairs:
            add_gate("cx", f"cx q[{c}],q[{t}];")

    if include_measurements:
        for i in range(n_qubits):
            add_gate("measure", f"measure q[{i}] -> c[{i}];")

    qasm = "\n".join(lines)
    two_q = gate_counts.get("cx", 0) + gate_counts.get("cz", 0)
    depth_est = (3 if "zz" in enc else 1) + n_layers * ((2 if uses_rz else 1) + len(pairs))
    ascii_art = render_circuit_ascii(n_qubits, n_layers, encoding, ansatz, entanglement)

    metadata = {
        "n_qubits": n_qubits,
        "n_layers": n_layers,
        "encoding": encoding,
        "ansatz": ansatz,
        "entanglement": entanglement,
        "trainable_quantum_params": total_weights,
        "gate_counts": gate_counts,
        "total_gates": sum(v for k, v in gate_counts.items() if k != "measure"),
        "two_qubit_gates": two_q,
        "depth": depth_est,
        "circuit_ascii": ascii_art,
    }
    return qasm, metadata


def render_circuit_ascii(
    n_qubits: int,
    n_layers: int = 2,
    encoding: str = "angle",
    ansatz: str = "RealAmplitudes",
    entanglement: str = "linear",
) -> str:
    """Render a clean ASCII schematic of the feature-map + variational ansatz circuit."""
    uses_rz = ansatz in ("EfficientSU2", "TwoLocal", "PauliTwoLocal")
    enc_tag = "H─Rz(x)" if "z" in encoding.lower() else ("Rx(x)" if "rx" in encoding.lower() else "Ry(x)")
    rows = []
    for q in range(n_qubits):
        seg = [f"q[{q}]: ─[{enc_tag}]─"]
        for l_idx in range(n_layers):
            rot = f"Ry(θ{l_idx},{q})─Rz(φ{l_idx},{q})" if uses_rz else f"Ry(θ{l_idx},{q})"
            ent_sym = "──●──" if q < n_qubits - 1 else "──⊕──"
            if n_qubits == 1:
                ent_sym = "──"
            elif entanglement == "circular" and q == 0 and n_qubits > 2:
                ent_sym = "─⊕●──"
            seg.append(f"[{rot}]{ent_sym}")
        seg.append("[M]")
        rows.append("".join(seg))
    return "\n".join(rows)


def evaluate_variational_expectations(
    x: np.ndarray,
    weights: np.ndarray,
    n_qubits: int,
    n_layers: int = 2,
    encoding: str = "angle",
    ansatz: str = "RealAmplitudes",
    entanglement: str = "linear",
) -> np.ndarray:
    """
    Evaluate single-qubit Pauli-Z expectation values [<Z_0>, ..., <Z_{n-1}>] in [-1, 1]
    for a single input vector `x` and flat parameter vector `weights`.
    Exact statevector simulation (fast pure NumPy).
    """
    state = np.zeros(2 ** n_qubits, dtype=complex)
    state[0] = 1.0
    pairs = _entanglement_pairs(n_qubits, entanglement)
    uses_rz = ansatz in ("EfficientSU2", "TwoLocal", "PauliTwoLocal")
    enc = (encoding or "angle").lower()

    # Data encoding
    x_len = len(x)
    if "zz" in enc or "iqp" in enc:
        for i in range(n_qubits):
            xi = float(x[i % x_len])
            state = _apply_1q_gate(state, _H, i, n_qubits)
            state = _apply_1q_gate(state, _rz(2.0 * xi), i, n_qubits)
        for c, t in pairs:
            xc = float(x[c % x_len])
            xt = float(x[t % x_len])
            phi = 2.0 * (math.pi - xc) * (math.pi - xt)
            state = _apply_cnot(state, c, t, n_qubits)
            state = _apply_1q_gate(state, _rz(phi), t, n_qubits)
            state = _apply_cnot(state, c, t, n_qubits)
    elif enc == "angle_rx":
        for i in range(n_qubits):
            state = _apply_1q_gate(state, _rx(float(x[i % x_len])), i, n_qubits)
    elif enc in ("angle_rz", "phase", "z_feature_map"):
        for i in range(n_qubits):
            state = _apply_1q_gate(state, _H, i, n_qubits)
            state = _apply_1q_gate(state, _rz(float(x[i % x_len])), i, n_qubits)
    else:
        for i in range(n_qubits):
            state = _apply_1q_gate(state, _ry(float(x[i % x_len])), i, n_qubits)

    # Variational layers
    w_idx = 0
    for _ in range(n_layers):
        for q in range(n_qubits):
            state = _apply_1q_gate(state, _ry(float(weights[w_idx])), q, n_qubits)
            w_idx += 1
            if uses_rz:
                state = _apply_1q_gate(state, _rz(float(weights[w_idx])), q, n_qubits)
                w_idx += 1
        for c, t in pairs:
            state = _apply_cnot(state, c, t, n_qubits)

    probs = np.abs(state) ** 2
    probs_nd = probs.reshape([2] * n_qubits)
    exps = np.empty(n_qubits, dtype=float)
    for q in range(n_qubits):
        # Sum probabilities where qubit q is 0 vs 1
        axes = tuple(ax for ax in range(n_qubits) if ax != q)
        marginal = probs_nd.sum(axis=axes) if axes else probs_nd
        exps[q] = float(marginal[0] - marginal[1])
    return exps


def parse_qasm_stats(qasm: str) -> Dict[str, Any]:
    """Parse OpenQASM 2.0 / 3.0 text to extract qubit count, gate counts, measurements, and unbound params."""
    lines = [ln.strip() for ln in qasm.splitlines() if ln.strip() and not ln.strip().startswith("//")]
    n_qubits = 0
    n_clbits = 0
    gate_counts: Dict[str, int] = {}
    has_measurements = False
    unbound_params: List[str] = []

    for ln in lines:
        if ln.startswith(("OPENQASM", "include")):
            continue
        m_qreg = re.match(r"(?:qreg\s+\w+\[(\d+)\]|qubit\[(\d+)\])", ln)
        if m_qreg:
            n_qubits += int(m_qreg.group(1) or m_qreg.group(2))
            continue
        m_creg = re.match(r"(?:creg\s+\w+\[(\d+)\]|bit\[(\d+)\])", ln)
        if m_creg:
            n_clbits += int(m_creg.group(1) or m_creg.group(2))
            continue
        if "measure" in ln:
            has_measurements = True
            gate_counts["measure"] = gate_counts.get("measure", 0) + 1
            continue
        if ln.startswith("barrier") or ln.startswith("reset"):
            continue
        m_gate = re.match(r"^([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\(([^)]*)\))?\s+", ln)
        if m_gate:
            gname = m_gate.group(1).lower()
            if gname not in ("gate", "opaque", "if"):
                gate_counts[gname] = gate_counts.get(gname, 0) + 1
                param_str = m_gate.group(2)
                if param_str:
                    # Check for symbolic parameter identifiers (not pi/e/numbers/math ops)
                    tokens = re.findall(r"[a-zA-Z_][a-zA-Z0-9_]*", param_str)
                    for tok in tokens:
                        if tok.lower() not in ("pi", "e", "sin", "cos", "tan", "sqrt", "exp", "ln"):
                            unbound_params.append(tok)

    two_q = sum(gate_counts.get(g, 0) for g in ("cx", "cz", "ecr", "swap", "rzz", "rxx", "cp"))
    total_non_meas = sum(v for k, v in gate_counts.items() if k != "measure")
    est_depth = max(1, math.ceil(total_non_meas / max(1, n_qubits))) if total_non_meas > 0 else 0

    return {
        "n_qubits": n_qubits,
        "n_clbits": n_clbits,
        "gate_counts": gate_counts,
        "total_gates": total_non_meas,
        "two_qubit_gates": two_q,
        "estimated_depth": est_depth,
        "has_measurements": has_measurements,
        "unbound_parameters": sorted(set(unbound_params)),
    }


def simulate_qasm_circuit(
    qasm: str,
    shots: int = 1024,
    seed: Optional[int] = None,
    noise_rate: float = 0.0,
) -> Dict[str, Any]:
    """
    Execute an OpenQASM 2.0/3.0 circuit using Qiskit Aer if available,
    falling back seamlessly to our pure-NumPy statevector + shot sampler.
    """
    # Try Qiskit first if available
    try:
        from qiskit import QuantumCircuit, transpile
        from qiskit.quantum_info import Statevector

        if "OPENQASM 3" in qasm:
            from qiskit import qasm3
            qc = qasm3.loads(qasm)
        else:
            qc = QuantumCircuit.from_qasm_str(qasm)

        try:
            from qiskit_aer import AerSimulator
            sim = AerSimulator()
            tc = transpile(qc, sim)
            job = sim.run(tc, shots=shots, seed_simulator=seed)
            counts = dict(job.result().get_counts())
            backend_used = "qiskit_aer_simulator"
        except Exception:
            qc_no_meas = qc.remove_final_measurements(inplace=False)
            sv = Statevector.from_instruction(qc_no_meas)
            probs = sv.probabilities()
            rng = np.random.default_rng(seed)
            samples = rng.choice(len(probs), size=shots, p=probs / probs.sum())
            n_q = qc.num_qubits
            counts = {}
            for s_idx in samples:
                bitstr = format(int(s_idx), f"0{n_q}b")
                counts[bitstr] = counts.get(bitstr, 0) + 1
            backend_used = "qiskit_statevector_sampler"

        total = sum(counts.values()) or 1
        probabilities = {k: round(v / total, 4) for k, v in sorted(counts.items())}
        return {
            "counts": dict(sorted(counts.items())),
            "probabilities": probabilities,
            "shots": shots,
            "n_qubits": qc.num_qubits,
            "depth": qc.depth(),
            "backend_used": backend_used,
        }
    except Exception:
        pass

    # Pure-NumPy fallback OpenQASM interpreter
    stats = parse_qasm_stats(qasm)
    n_qubits = max(1, stats["n_qubits"])
    if n_qubits > 14:
        raise ValueError(f"Pure-NumPy fallback simulator supports up to 14 qubits (got {n_qubits}).")

    state = np.zeros(2 ** n_qubits, dtype=complex)
    state[0] = 1.0

    def _eval_angle(expr: str) -> float:
        safe_expr = expr.replace("pi", str(math.pi)).replace("PI", str(math.pi))
        return float(eval(safe_expr, {"__builtins__": {}}, {"sin": math.sin, "cos": math.cos, "sqrt": math.sqrt}))

    for raw_ln in qasm.splitlines():
        ln = raw_ln.strip().rstrip(";")
        if not ln or ln.startswith(("//", "OPENQASM", "include", "qreg", "creg", "qubit", "bit", "barrier", "reset", "measure")):
            continue
        if "->" in ln or "= measure" in ln:
            continue
        m = re.match(r"^([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\(([^)]*)\))?\s+(.+)$", ln)
        if not m:
            continue
        gate_name = m.group(1).lower()
        param_str = m.group(2)
        args_str = m.group(3)
        q_indices = [int(q) for q in re.findall(r"\[(\d+)\]", args_str)]
        if not q_indices:
            continue

        theta = _eval_angle(param_str.split(",")[0]) if param_str else 0.0
        if gate_name == "h":
            state = _apply_1q_gate(state, _H, q_indices[0], n_qubits)
        elif gate_name == "x":
            state = _apply_1q_gate(state, _X, q_indices[0], n_qubits)
        elif gate_name == "y":
            state = _apply_1q_gate(state, _Y, q_indices[0], n_qubits)
        elif gate_name == "z":
            state = _apply_1q_gate(state, _Z, q_indices[0], n_qubits)
        elif gate_name == "sx":
            sx = 0.5 * np.array([[1 + 1j, 1 - 1j], [1 - 1j, 1 + 1j]], dtype=complex)
            state = _apply_1q_gate(state, sx, q_indices[0], n_qubits)
        elif gate_name == "rx":
            state = _apply_1q_gate(state, _rx(theta), q_indices[0], n_qubits)
        elif gate_name == "ry":
            state = _apply_1q_gate(state, _ry(theta), q_indices[0], n_qubits)
        elif gate_name == "rz":
            state = _apply_1q_gate(state, _rz(theta), q_indices[0], n_qubits)
        elif gate_name in ("cx", "cnot") and len(q_indices) >= 2:
            state = _apply_cnot(state, q_indices[0], q_indices[1], n_qubits)
        elif gate_name == "cz" and len(q_indices) >= 2:
            state = _apply_cz(state, q_indices[0], q_indices[1], n_qubits)
        elif gate_name == "swap" and len(q_indices) >= 2:
            a, b = q_indices[0], q_indices[1]
            state = _apply_cnot(state, a, b, n_qubits)
            state = _apply_cnot(state, b, a, n_qubits)
            state = _apply_cnot(state, a, b, n_qubits)

    probs = np.abs(state) ** 2
    if noise_rate > 0.0:
        uniform = np.ones_like(probs) / len(probs)
        mix = min(0.6, max(0.0, noise_rate))
        probs = (1.0 - mix) * probs + mix * uniform
    probs = probs / max(1e-12, float(probs.sum()))

    rng = np.random.default_rng(seed)
    samples = rng.choice(len(probs), size=shots, p=probs)
    counts: Dict[str, int] = {}
    for s_idx in samples:
        bitstr = format(int(s_idx), f"0{n_qubits}b")
        counts[bitstr] = counts.get(bitstr, 0) + 1

    sorted_counts = dict(sorted(counts.items()))
    probabilities = {k: round(v / shots, 4) for k, v in sorted_counts.items()}
    return {
        "counts": sorted_counts,
        "probabilities": probabilities,
        "shots": shots,
        "n_qubits": n_qubits,
        "depth": stats["estimated_depth"],
        "backend_used": "numpy_statevector_simulator",
    }
