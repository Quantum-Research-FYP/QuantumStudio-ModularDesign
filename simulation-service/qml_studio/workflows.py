"""
Stage 6: Workflow Automation Engine.

Provides ClearML-style connected pipeline steps with:
- Reusable workflow definitions (preprocess -> baseline -> qml_train -> tune -> evaluate)
- Explicit run dependencies (`depends_on`) with topological ordering
- Deterministic step output caching (`workflow_step_cache`)
- Workflow execution status, linked run IDs, and reruns with different dataset or overrides
"""
from __future__ import annotations

import time
import uuid
from typing import Any, Dict, List, Optional

from storage.studio_store import StudioStore, compute_sha256, get_store
from .tuning import run_quantum_tuning_study


def _topological_sort(steps: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    by_id = {s["step_id"]: s for s in steps}
    visited: Dict[str, int] = {}  # 0=unvisited, 1=visiting, 2=done
    ordered: List[Dict[str, Any]] = []

    def dfs(sid: str) -> None:
        state = visited.get(sid, 0)
        if state == 1:
            raise ValueError(f"Cycle detected in workflow dependencies involving '{sid}'.")
        if state == 2:
            return
        visited[sid] = 1
        step = by_id[sid]
        for dep in step.get("depends_on", []):
            if dep not in by_id:
                raise ValueError(f"Step '{sid}' depends on unknown step '{dep}'.")
            dfs(dep)
        visited[sid] = 2
        ordered.append(step)

    for s in steps:
        if visited.get(s["step_id"], 0) == 0:
            dfs(s["step_id"])
    return ordered


def ensure_default_workflows(store: Optional[StudioStore] = None) -> None:
    st = store or get_store()
    if st.list_workflows():
        return
    st.save_workflow({
        "workflow_id": "wf-qml-benchmark-pipeline",
        "name": "Standard QML vs Classical Benchmark Pipeline",
        "description": "End-to-end DAG: Preprocess -> Classical Baseline & QML Training -> Quantum-Aware Tuning -> Evaluation & Model Registration.",
        "steps": [
            {
                "step_id": "step_preprocess",
                "name": "Validate & Preprocess Dataset",
                "step_type": "preprocess",
                "depends_on": [],
                "config": {"normalization": "minmax"},
            },
            {
                "step_id": "step_baseline",
                "name": "Classical Baseline (SVC RBF)",
                "step_type": "classical_baseline",
                "depends_on": ["step_preprocess"],
                "config": {"estimator_key": "svm_rbf"},
            },
            {
                "step_id": "step_qml",
                "name": "Train VQC Simulator",
                "step_type": "qml_train",
                "depends_on": ["step_preprocess"],
                "config": {"model_type": "vqc", "feature_map": "ZZFeatureMap", "ansatz": "RealAmplitudes", "reps": 2, "max_iter": 20},
            },
            {
                "step_id": "step_tune",
                "name": "Quantum-Aware Pareto Tuning",
                "step_type": "tune",
                "depends_on": ["step_preprocess"],
                "config": {"max_trials": 4, "max_total_shots": 6000},
            },
            {
                "step_id": "step_evaluate",
                "name": "Evaluate & Compare Upstream Runs",
                "step_type": "evaluate",
                "depends_on": ["step_baseline", "step_qml", "step_tune"],
                "config": {"auto_register_best": True},
            },
        ],
    })


def execute_workflow(
    workflow_id: str,
    dataset_version_id: Optional[str] = None,
    config_overrides: Optional[Dict[str, Any]] = None,
    use_cache: bool = True,
    store: Optional[StudioStore] = None,
) -> Dict[str, Any]:
    """Execute a saved workflow DAG with dependency resolution and step output caching."""
    from .client import QMLStudioClient
    from .registry import register_model_from_run

    st = store or get_store()
    ensure_default_workflows(st)
    wf = st.get_workflow(workflow_id)
    if not wf:
        raise ValueError(f"Workflow '{workflow_id}' not found.")

    sdk = QMLStudioClient(db_path=st.db_path, start_worker=False) if st != get_store() else QMLStudioClient()

    # Resolve dataset version
    if not dataset_version_id:
        datasets = st.list_dataset_versions()
        if not datasets:
            ds = sdk.import_dataset(name="Moons Benchmark", dataset_type="moons", split_seed=42)
            dataset_version_id = ds["dataset_version_id"]
        else:
            dataset_version_id = datasets[0]["dataset_version_id"]

    overrides = config_overrides or {}
    ordered_steps = _topological_sort(wf["steps"])
    started_at = time.time()
    wf_run_id = f"wfrun-{uuid.uuid4().hex[:8]}"
    step_states: Dict[str, Dict[str, Any]] = {}
    upstream_hashes: Dict[str, str] = {}
    collected_run_ids: List[str] = []
    active_ds_ver_id = dataset_version_id
    overall_status = "COMPLETED"

    for step in ordered_steps:
        sid = step["step_id"]
        stype = step["step_type"]
        step_cfg = {**step.get("config", {}), **(overrides.get(sid, {}) if isinstance(overrides.get(sid), dict) else {})}
        dep_keys = [upstream_hashes.get(d, "") for d in step.get("depends_on", [])]

        cache_key = compute_sha256({
            "step_type": stype,
            "dataset_version_id": active_ds_ver_id,
            "config": step_cfg,
            "deps": dep_keys,
        })
        upstream_hashes[sid] = cache_key

        if use_cache:
            cached = st.get_workflow_step_cache(cache_key)
            if cached:
                out = cached["output"]
                if stype == "preprocess" and out.get("dataset_version_id"):
                    active_ds_ver_id = out["dataset_version_id"]
                if cached.get("run_id"):
                    collected_run_ids.append(cached["run_id"])
                step_states[sid] = {
                    "step_id": sid,
                    "name": step["name"],
                    "step_type": stype,
                    "depends_on": step.get("depends_on", []),
                    "status": "CACHED",
                    "cache_hit": True,
                    "cache_key": cache_key[:12],
                    "run_id": cached.get("run_id"),
                    "output": out,
                    "duration_ms": 0.0,
                }
                continue

        t0 = time.time()
        try:
            linked_run_id: Optional[str] = None
            output: Dict[str, Any] = {}

            if stype == "preprocess":
                ds_curr = st.get_dataset_version(active_ds_ver_id, include_arrays=False)
                if not ds_curr:
                    raise ValueError(f"Dataset version '{active_ds_ver_id}' not found.")
                target_norm = step_cfg.get("normalization")
                if target_norm and target_norm != ds_curr.get("preprocessing_config", {}).get("normalization"):
                    # Derive preprocessed version deterministically
                    from routers.datasets_registry import RepreprocessRequest
                    import numpy as np
                    from sklearn.model_selection import train_test_split
                    from engines.dataset_generator import apply_normalization, compute_quantum_specs, compute_summary_stats

                    full_ds = st.get_dataset_version(active_ds_ver_id, include_arrays=True)
                    assert full_ds is not None
                    X_arr = np.asarray(full_ds["X"], dtype=np.float64)
                    y_arr = np.asarray(full_ds["y"], dtype=np.int64)
                    X_norm = apply_normalization(X_arr, target_norm)
                    sc = full_ds["split_config"]
                    tr_idx, te_idx = sc["train_indices"], sc["test_indices"]
                    new_ds = st.register_dataset_version(
                        name=full_ds["name"],
                        source_type=full_ds["source_type"],
                        X=X_norm.tolist(),
                        y=y_arr.tolist(),
                        X_train=X_norm[tr_idx].tolist(),
                        y_train=y_arr[tr_idx].tolist(),
                        X_test=X_norm[te_idx].tolist(),
                        y_test=y_arr[te_idx].tolist(),
                        feature_names=full_ds["feature_names"],
                        class_labels=full_ds["class_labels"],
                        preprocessing_config={**full_ds["preprocessing_config"], "normalization": target_norm},
                        split_config=sc,
                        summary_stats=compute_summary_stats(X_norm, full_ds["feature_names"]),
                        quantum_specs=compute_quantum_specs(X_norm, y_arr, target_norm),
                        parent_version_id=active_ds_ver_id,
                    )
                    active_ds_ver_id = new_ds["dataset_version_id"]
                output = {"dataset_version_id": active_ds_ver_id, "normalization": target_norm or ds_curr.get("preprocessing_config", {}).get("normalization")}

            elif stype == "classical_baseline":
                run = sdk.run_classical_baseline(
                    dataset_version_id=active_ds_ver_id,
                    estimator_key=step_cfg.get("estimator_key", "svm_rbf"),
                    run_name=f"[WF] {step['name']}",
                )
                linked_run_id = run["run_id"]
                collected_run_ids.append(linked_run_id)
                output = {"run_id": linked_run_id, "test_accuracy": (run.get("metrics") or {}).get("test_accuracy")}

            elif stype in ("qml_train", "hybrid_train"):
                if stype == "hybrid_train":
                    run = sdk.run_hybrid_model(
                        dataset_version_id=active_ds_ver_id,
                        n_qubits=int(step_cfg.get("n_qubits", 2)),
                        n_layers=int(step_cfg.get("reps", 2)),
                        epochs=int(step_cfg.get("epochs", 15)),
                        run_name=f"[WF] {step['name']}",
                    )
                else:
                    run = sdk.run_qml_model(
                        dataset_version_id=active_ds_ver_id,
                        model_type=step_cfg.get("model_type", "vqc"),
                        feature_map=step_cfg.get("feature_map", "ZZFeatureMap"),
                        ansatz=step_cfg.get("ansatz", "RealAmplitudes"),
                        reps=int(step_cfg.get("reps", 2)),
                        max_iter=int(step_cfg.get("max_iter", 20)),
                        run_name=f"[WF] {step['name']}",
                    )
                linked_run_id = run["run_id"]
                collected_run_ids.append(linked_run_id)
                output = {"run_id": linked_run_id, "test_accuracy": (run.get("metrics") or {}).get("test_accuracy")}

            elif stype == "tune":
                study = run_quantum_tuning_study(
                    dataset_version_id=active_ds_ver_id,
                    name=f"[WF] {step['name']}",
                    max_trials=int(step_cfg.get("max_trials", 4)),
                    max_total_shots=int(step_cfg.get("max_total_shots", 8000)),
                    store=st,
                )
                best_tid = study.get("best_screened_trial_id")
                best_trial = next((t for t in study["trials"] if t["trial_id"] == best_tid), None)
                output = {
                    "study_id": study["study_id"],
                    "trials": len(study["trials"]),
                    "best_trial_id": best_tid,
                    "best_val_accuracy": best_trial["val_accuracy"] if best_trial else None,
                }

            elif stype == "evaluate":
                cmp = sdk.compare_runs(collected_run_ids) if collected_run_ids else {"runs": [], "best_run_id": None}
                best_id = cmp.get("best_run_id")
                reg_mv_id = None
                if step_cfg.get("auto_register_best") and best_id:
                    best_run = st.get_run(best_id)
                    if best_run:
                        mv = register_model_from_run(
                            run_id=best_id,
                            model_name=f"{wf['name'][:20]} Champion",
                            stage="staging",
                            store=st,
                        )
                        reg_mv_id = mv["model_version_id"]
                output = {
                    "compared_run_ids": collected_run_ids,
                    "best_run_id": best_id,
                    "registered_model_version_id": reg_mv_id,
                }

            else:
                raise ValueError(f"Unsupported workflow step_type: {stype}")

            dur_ms = round((time.time() - t0) * 1000.0, 2)
            st.put_workflow_step_cache(cache_key, stype, output, run_id=linked_run_id)
            step_states[sid] = {
                "step_id": sid,
                "name": step["name"],
                "step_type": stype,
                "depends_on": step.get("depends_on", []),
                "status": "COMPLETED",
                "cache_hit": False,
                "cache_key": cache_key[:12],
                "run_id": linked_run_id,
                "output": output,
                "duration_ms": dur_ms,
            }
        except Exception as exc:
            overall_status = "FAILED"
            step_states[sid] = {
                "step_id": sid,
                "name": step["name"],
                "step_type": stype,
                "depends_on": step.get("depends_on", []),
                "status": "FAILED",
                "cache_hit": False,
                "cache_key": cache_key[:12],
                "error": str(exc),
                "duration_ms": round((time.time() - t0) * 1000.0, 2),
            }
            break

    wf_run = st.save_workflow_run({
        "wf_run_id": wf_run_id,
        "workflow_id": wf["workflow_id"],
        "workflow_name": wf["name"],
        "dataset_version_id": active_ds_ver_id,
        "config_overrides": overrides,
        "status": overall_status,
        "step_states": step_states,
        "created_at": started_at,
        "duration_ms": round((time.time() - started_at) * 1000.0, 2),
        "completed_at": time.time(),
    })
    st.record_audit("usr-admin", "workflow.executed", "workflow_run", wf_run_id, {"workflow_id": workflow_id, "status": overall_status})
    return wf_run
