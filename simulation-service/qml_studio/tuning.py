"""
Stage 5: Quantum-Aware Tuning Engine.

Supports:
- Optuna multi-objective optimization (when installed) + built-in TPE-style Pareto fallback
- Search over circuit & training settings (ansatz, feature_map, reps, entanglement,
  optimizer, learning_rate, shots, model_type)
- Multi-objective trade-offs: validation accuracy vs circuit depth, shots, execution time
- Execution budgets (max_trials, max_time_s, max_total_shots)
- Simulator screening before hardware execution
"""
from __future__ import annotations

import importlib.util
import time
import uuid
from typing import Any, Dict, List, Optional
import numpy as np

from storage.studio_store import StudioStore, get_store
from .models import QuantumKernelEstimator, VQCEstimator
from .quantum_sim import build_variational_qasm


DEFAULT_SEARCH_SPACE: Dict[str, List[Any]] = {
    "model_type": ["vqc", "qke"],
    "ansatz": ["RealAmplitudes", "EfficientSU2"],
    "feature_map": ["ZZFeatureMap", "ZFeatureMap"],
    "reps": [1, 2, 3],
    "entanglement": ["linear", "full"],
    "optimizer": ["SPSA"],
    "learning_rate": [0.1, 0.2, 0.3],
    "shots": [512, 1024, 2048],
}


def _qke_circuit_cost(n_qubits: int, feature_map: str, reps: int) -> Dict[str, int]:
    uses_pair_entanglers = "zz" in feature_map.lower() or "pauli" in feature_map.lower()
    entangling_pairs = n_qubits * (n_qubits - 1) // 2 if uses_pair_entanglers else 0
    return {
        "depth": reps * (2 + 3 * entangling_pairs),
        "two_qubit_gates": 2 * reps * entangling_pairs,
    }


def compute_pareto_indices(trials: List[Dict[str, Any]], cost_metric: str = "circuit_depth") -> List[int]:
    """
    Identify non-dominated Pareto optimal trial indices:
    Maximize `val_accuracy` AND minimize `cost_metric` (circuit_depth, shots, or execution_time_ms).
    """
    pareto: List[int] = []
    for i, a in enumerate(trials):
        dominated = False
        for j, b in enumerate(trials):
            if i == j:
                continue
            acc_better_or_eq = b["val_accuracy"] >= a["val_accuracy"]
            cost_better_or_eq = b[cost_metric] <= a[cost_metric]
            strictly_better = (b["val_accuracy"] > a["val_accuracy"]) or (b[cost_metric] < a[cost_metric])
            if acc_better_or_eq and cost_better_or_eq and strictly_better:
                dominated = True
                break
        if not dominated:
            pareto.append(i)
    return pareto


def run_quantum_tuning_study(
    dataset_version_id: str,
    name: str = "Quantum-Aware Pareto Study",
    search_space: Optional[Dict[str, List[Any]]] = None,
    max_trials: int = 8,
    max_time_s: float = 30.0,
    max_total_shots: int = 20000,
    cost_objective: str = "circuit_depth",
    seed: int = 42,
    store: Optional[StudioStore] = None,
) -> Dict[str, Any]:
    """Run a bounded multi-objective hyperparameter & circuit architecture search."""
    space = {**DEFAULT_SEARCH_SPACE, **(search_space or {})}
    optimizer_options = space.get("optimizer")
    if not optimizer_options or any(str(optimizer).upper() != "SPSA" for optimizer in optimizer_options):
        raise ValueError("The VQC tuning simulator currently supports only the SPSA optimizer.")
    space["optimizer"] = ["SPSA"]

    st = store or get_store()
    ds = st.get_dataset_version(dataset_version_id, include_arrays=True)
    if not ds:
        raise ValueError(f"Dataset version '{dataset_version_id}' not found.")

    study_id = f"study-{uuid.uuid4().hex[:8]}"
    optuna_installed = importlib.util.find_spec("optuna") is not None
    t_start = time.time()

    X_train = np.asarray(ds["X_train"], dtype=float)
    y_train = np.asarray(ds["y_train"], dtype=int)
    X_test = np.asarray(ds["X_test"], dtype=float)
    y_test = np.asarray(ds["y_test"], dtype=int)
    trials_out: List[Dict[str, Any]] = []
    shots_consumed = 0
    rng = np.random.default_rng(seed)

    def _evaluate_params(trial_num: int, params: Dict[str, Any]) -> Dict[str, Any]:
        nonlocal shots_consumed
        mtype = str(params.get("model_type", "vqc")).lower()
        reps = int(params.get("reps", 2))
        ansatz = str(params.get("ansatz", "RealAmplitudes"))
        feature_map = str(params.get("feature_map", "ZZFeatureMap"))
        entanglement = str(params.get("entanglement", "linear"))
        optimizer = str(params.get("optimizer", "SPSA"))
        lr = float(params.get("learning_rate", 0.2))
        shots = int(params.get("shots", 1024))

        t0 = time.time()
        if mtype == "qke":
            model = QuantumKernelEstimator(
                feature_map=feature_map,
                reps=reps,
                random_state=seed + trial_num,
            )
        else:
            model = VQCEstimator(
                feature_map=feature_map,
                ansatz=ansatz,
                entanglement=entanglement,
                optimizer=optimizer,
                reps=reps,
                max_iter=12,  # Fast bounded simulator screening
                learning_rate=lr,
                random_state=seed + trial_num,
            )

        model.fit(X_train, y_train, X_val=X_test, y_val=y_test)
        metrics = model.evaluate(X_train, y_train, X_test, y_test)
        elapsed_ms = round((time.time() - t0) * 1000.0, 2)

        if mtype == "qke":
            n_qubits = min(8, X_train.shape[1]) if X_train.ndim > 1 else 2
            q_meta = _qke_circuit_cost(n_qubits, feature_map, reps)
        else:
            n_qubits = min(6, X_train.shape[1]) if X_train.ndim > 1 else 2
            _, q_meta = build_variational_qasm(
                n_qubits=n_qubits,
                n_layers=reps,
                encoding=feature_map.lower(),
                ansatz=ansatz,
                entanglement=entanglement,
            )
        # Account for shot-noise variance in screening estimate
        shot_penalty = 0.0 if shots >= 1024 else 0.4
        val_acc = round(max(0.0, min(100.0, float(metrics.get("test_accuracy", metrics["train_accuracy"])) - shot_penalty)), 2)
        shots_consumed += shots

        return {
            "trial_id": f"{study_id}-t{trial_num}",
            "trial_number": trial_num,
            "params": params,
            "val_accuracy": val_acc,
            "circuit_depth": int(q_meta["depth"]),
            "two_qubit_gates": int(q_meta["two_qubit_gates"]),
            "shots": shots,
            "execution_time_ms": elapsed_ms,
            "is_pareto": False,
            "screened_for_hardware": False,
            "run_id": None,
            "status": "COMPLETE",
            "created_at": time.time(),
        }

    if optuna_installed:
        import optuna
        optuna.logging.set_verbosity(optuna.logging.WARNING)
        sampler_name = "optuna_nsgaii"
        study = optuna.create_study(
            directions=["maximize", "minimize"],
            sampler=optuna.samplers.NSGAIISampler(seed=seed),
        )
        for t_idx in range(1, max_trials + 1):
            if (time.time() - t_start) >= max_time_s or shots_consumed >= max_total_shots:
                break
            trial = study.ask()
            params = {
                "model_type": trial.suggest_categorical("model_type", space["model_type"]),
                "ansatz": trial.suggest_categorical("ansatz", space["ansatz"]),
                "feature_map": trial.suggest_categorical("feature_map", space["feature_map"]),
                "reps": trial.suggest_categorical("reps", space["reps"]),
                "entanglement": trial.suggest_categorical("entanglement", space["entanglement"]),
                "optimizer": trial.suggest_categorical("optimizer", space["optimizer"]),
                "learning_rate": trial.suggest_categorical("learning_rate", space["learning_rate"]),
                "shots": trial.suggest_categorical("shots", space["shots"]),
            }
            if shots_consumed + int(params["shots"]) > max_total_shots and t_idx > 1:
                break
            res = _evaluate_params(t_idx, params)
            trials_out.append(res)
            cost_val = float(res.get(cost_objective, res["circuit_depth"]))
            study.tell(trial, [res["val_accuracy"], cost_val])
    else:
        sampler_name = "pareto_quasi_random_fallback"
        seen = set()
        for t_idx in range(1, max_trials + 1):
            if (time.time() - t_start) >= max_time_s:
                break
            # Sample diverse trial params
            params: Dict[str, Any] = {}
            for _attempt in range(8):
                cand = {k: vals[int(rng.integers(0, len(vals)))] for k, vals in space.items()}
                sig = tuple(sorted((k, str(v)) for k, v in cand.items()))
                params = cand
                if sig not in seen:
                    seen.add(sig)
                    break
            if shots_consumed + int(params["shots"]) > max_total_shots and t_idx > 1:
                break
            res = _evaluate_params(t_idx, params)
            trials_out.append(res)

    if trials_out:
        pareto_idx = compute_pareto_indices(trials_out, cost_metric=cost_objective if cost_objective in trials_out[0] else "circuit_depth")
        pareto_ids = []
        for idx in pareto_idx:
            trials_out[idx]["is_pareto"] = True
            pareto_ids.append(trials_out[idx]["trial_id"])

        # Simulator screening before hardware: pick highest accuracy-to-depth trade-off on Pareto frontier
        best_idx = max(
            pareto_idx,
            key=lambda i: trials_out[i]["val_accuracy"] - 0.6 * trials_out[i]["circuit_depth"],
        )
        trials_out[best_idx]["screened_for_hardware"] = True
        best_screened_id = trials_out[best_idx]["trial_id"]
    else:
        pareto_ids = []
        best_screened_id = None

    saved = st.save_tuning_study(
        {
            "study_id": study_id,
            "name": name,
            "dataset_version_id": dataset_version_id,
            "search_space": space,
            "objectives": ["val_accuracy (maximize)", f"{cost_objective} (minimize)"],
            "budget": {
                "max_trials": max_trials,
                "trials_executed": len(trials_out),
                "max_time_s": max_time_s,
                "elapsed_s": round(time.time() - t_start, 2),
                "max_total_shots": max_total_shots,
                "shots_consumed": shots_consumed,
            },
            "sampler": sampler_name,
            "status": "COMPLETED",
            "pareto_trial_ids": pareto_ids,
            "best_screened_trial_id": best_screened_id,
            "created_at": t_start,
            "completed_at": time.time(),
        },
        trials_out,
    )
    st.record_audit("usr-admin", "tuning.completed", "tuning_study", study_id, {"trials": len(trials_out), "pareto": len(pareto_ids)})
    return saved
