"""
Experiment Manager & Runs Router — Persistent tracking, classical vs QML vs hybrid
execution on fixed splits, run manifests, lineage graphs, comparison, and reruns.
"""
from __future__ import annotations

import itertools
import time
import uuid
from typing import Any, Dict, List, Optional

import numpy as np
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from qml_studio.client import QMLStudioClient
from qml_studio.reproducibility import capture_environment_metadata
from storage.studio_store import get_store

router = APIRouter()


class CreateExperimentRequest(BaseModel):
    name: str = "Depth Trainability Study"
    research_question: str = "Does increasing VQC depth improve classification performance or induce barren plateaus?"
    hypothesis: str = "Increasing depth beyond 4 layers will yield diminishing accuracy returns and exponential gradient variance decay."
    dataset_name: str = "moons"
    dataset_version_id: Optional[str] = None
    model_type: str = "VQC"
    model_family: str = "qml"
    n_qubits: int = 2
    depth: int = 2
    ansatz: str = "EfficientSU2"
    encoding: str = "angle"
    optimizer: str = "COBYLA"
    backend: str = "aer_simulator"
    shots: int = 1024
    random_seed: int = 42


class ExecuteRunRequest(BaseModel):
    dataset_version_id: Optional[str] = None
    X_train: Optional[List[List[float]]] = None
    y_train: Optional[List[int]] = None
    X_test: Optional[List[List[float]]] = None
    y_test: Optional[List[int]] = None
    dataset_name: str = "Active Dataset"
    model_family: str = "qml"  # classical | qml | hybrid
    model_key: str = "vqc"     # svm_rbf, random_forest, vqc, qke, hybrid_qnn
    run_name: Optional[str] = None
    research_question: str = ""
    hypothesis: str = ""
    config: Dict[str, Any] = {}


class CompareSuiteRequest(BaseModel):
    dataset_version_id: Optional[str] = None
    X_train: Optional[List[List[float]]] = None
    y_train: Optional[List[int]] = None
    X_test: Optional[List[List[float]]] = None
    y_test: Optional[List[int]] = None
    dataset_name: str = "Active Dataset"
    classical_models: List[str] = ["svm_rbf", "random_forest", "logistic_regression"]
    qml_models: List[str] = ["vqc", "qke"]
    include_hybrid: bool = True
    n_qubits: int = 2
    reps: int = 2
    ansatz: str = "RealAmplitudes"
    feature_map: str = "ZZFeatureMap"
    random_seed: int = 42


class CompareRunsRequest(BaseModel):
    run_ids: List[str]


class RerunRequest(BaseModel):
    overrides: Dict[str, Any] = {}


class GridSweepRequest(BaseModel):
    qubit_list: List[int] = [2, 4, 6]
    depth_list: List[int] = [1, 2, 4]
    ansatz_list: List[str] = ["EfficientSU2", "RealAmplitudes"]
    optimizer_list: List[str] = ["COBYLA", "SPSA"]


def _ensure_seeded_runs() -> None:
    store = get_store()
    if store.count_runs() > 0:
        return
    sdk = QMLStudioClient()
    datasets = store.list_dataset_versions()
    if not datasets:
        ds = sdk.import_dataset(
            name="Moons Benchmark",
            dataset_type="moons",
            n_samples=120,
            noise=0.12,
            normalization="minmax",
            test_split=0.3,
            split_seed=42,
        )
    else:
        ds = datasets[0]

    ds_ver_id = ds["dataset_version_id"]
    sdk.run_classical_baseline(ds_ver_id, estimator_key="svm_rbf", run_name="Classical Baseline: SVC (RBF)")
    sdk.run_qml_model(ds_ver_id, model_type="vqc", feature_map="ZZFeatureMap", ansatz="RealAmplitudes", max_iter=25, run_name="QML Baseline: VQC Simulator")


def _resolve_dataset_version(
    sdk: QMLStudioClient,
    dataset_version_id: Optional[str],
    X_train: Optional[List[List[float]]],
    y_train: Optional[List[int]],
    X_test: Optional[List[List[float]]],
    y_test: Optional[List[int]],
    dataset_name: str,
    random_seed: int,
) -> str:
    if dataset_version_id:
        ds = get_store().get_dataset_version(dataset_version_id, include_arrays=False)
        if ds:
            return ds["dataset_version_id"]

    if X_train and y_train:
        X_all = list(X_train) + list(X_test or [])
        y_all = list(y_train) + list(y_test or [])
        test_ratio = max(0.1, min(0.5, len(X_test or []) / max(1, len(X_all))))
        ds = sdk.import_dataset(
            name=dataset_name or "Workspace Split",
            X=X_all,
            y=y_all,
            normalization="none",
            test_split=test_ratio,
            split_seed=random_seed,
            stratify=False,
        )
        return ds["dataset_version_id"]

    datasets = get_store().list_dataset_versions()
    if datasets:
        return datasets[0]["dataset_version_id"]
    ds = sdk.import_dataset(name=dataset_name or "Moons Benchmark", dataset_type="moons", split_seed=random_seed)
    return ds["dataset_version_id"]


@router.get("/list")
async def list_experiments(
    model_family: Optional[str] = None,
    dataset_version_id: Optional[str] = None,
):
    """List all tracked experiment runs from persistent MongoDB storage."""
    _ensure_seeded_runs()
    return get_store().list_runs(model_family=model_family, dataset_version_id=dataset_version_id)


@router.post("/create")
async def create_experiment(req: CreateExperimentRequest):
    """Create a configured experiment run."""
    _ensure_seeded_runs()
    store = get_store()
    exp_id = f"run-qml-{uuid.uuid4().hex[:8]}"
    cfg = {
        "n_qubits": req.n_qubits,
        "depth": req.depth,
        "reps": req.depth,
        "ansatz": req.ansatz,
        "encoding": req.encoding,
        "feature_map": "ZZFeatureMap" if "zz" in req.encoding.lower() else "ZFeatureMap",
        "optimizer": req.optimizer,
        "backend": req.backend,
        "shots": req.shots,
        "random_seed": req.random_seed,
    }
    return store.save_run({
        "run_id": exp_id,
        "name": req.name,
        "research_question": req.research_question,
        "hypothesis": req.hypothesis,
        "dataset_version_id": req.dataset_version_id,
        "dataset_name": req.dataset_name,
        "split_seed": req.random_seed,
        "model_family": req.model_family,
        "model_name": req.model_type,
        "framework": "qiskit",
        "config": cfg,
        "status": "CONFIGURED",
        "logs": [{"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "level": "INFO", "message": "Experiment configured."}],
        "manifest": {"environment": capture_environment_metadata()},
    })


@router.post("/runs/execute")
async def execute_run(req: ExecuteRunRequest):
    """Run a classical, QML, or hybrid model on a fixed dataset split and save full run + manifest."""
    try:
        sdk = QMLStudioClient()
        seed = int(req.config.get("random_seed", 42))
        ds_ver_id = _resolve_dataset_version(
            sdk, req.dataset_version_id, req.X_train, req.y_train, req.X_test, req.y_test, req.dataset_name, seed
        )
        fam = req.model_family.lower()
        if fam == "classical":
            return sdk.run_classical_baseline(
                dataset_version_id=ds_ver_id,
                estimator_key=req.model_key,
                run_name=req.run_name,
                hyperparams=req.config,
                random_state=seed,
            )
        if fam == "hybrid":
            return sdk.run_hybrid_model(
                dataset_version_id=ds_ver_id,
                n_qubits=int(req.config.get("n_qubits", 2)),
                n_layers=int(req.config.get("n_layers", req.config.get("reps", 2))),
                hidden_dim=int(req.config.get("hidden_dim", 8)),
                encoding=req.config.get("encoding", "angle"),
                ansatz=req.config.get("ansatz", "RealAmplitudes"),
                entanglement=req.config.get("entanglement", "linear"),
                framework_adapter=req.config.get("framework_adapter", "qiskit"),
                epochs=int(req.config.get("epochs", 18)),
                learning_rate=float(req.config.get("learning_rate", 0.04)),
                run_name=req.run_name,
                random_state=seed,
            )
        return sdk.run_qml_model(
            dataset_version_id=ds_ver_id,
            model_type=req.model_key,
            feature_map=req.config.get("feature_map", "ZZFeatureMap"),
            ansatz=req.config.get("ansatz", "RealAmplitudes"),
            entanglement=req.config.get("entanglement", "linear"),
            optimizer=req.config.get("optimizer", "SPSA"),
            reps=int(req.config.get("reps", 2)),
            max_iter=int(req.config.get("max_iter", 25)),
            framework_adapter=req.config.get("framework_adapter", "qiskit"),
            run_name=req.run_name,
            random_state=seed,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/runs/compare-suite")
async def run_comparison_suite(req: CompareSuiteRequest):
    """Run classical baselines, QML models, and optional PyTorch Hybrid model on the exact same fixed split."""
    try:
        sdk = QMLStudioClient()
        ds_ver_id = _resolve_dataset_version(
            sdk, req.dataset_version_id, req.X_train, req.y_train, req.X_test, req.y_test, req.dataset_name, req.random_seed
        )
        ds = get_store().get_dataset_version(ds_ver_id, include_arrays=False)
        runs: List[Dict[str, Any]] = []

        for clf_key in req.classical_models:
            runs.append(sdk.run_classical_baseline(ds_ver_id, estimator_key=clf_key, random_state=req.random_seed))

        for q_key in req.qml_models:
            runs.append(sdk.run_qml_model(
                ds_ver_id,
                model_type=q_key,
                feature_map=req.feature_map,
                ansatz=req.ansatz,
                reps=req.reps,
                max_iter=25,
                random_state=req.random_seed,
            ))

        if req.include_hybrid:
            runs.append(sdk.run_hybrid_model(
                ds_ver_id,
                n_qubits=min(req.n_qubits, ds["n_features"] if ds else req.n_qubits),
                n_layers=req.reps,
                ansatz=req.ansatz,
                epochs=16,
                random_state=req.random_seed,
            ))

        return {
            "dataset_version_id": ds_ver_id,
            "split_seed": (ds or {}).get("split_config", {}).get("split_seed", req.random_seed),
            "runs": runs,
        }
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/runs/compare")
async def compare_runs(req: CompareRunsRequest):
    """Side-by-side comparison of selected run IDs."""
    sdk = QMLStudioClient()
    return sdk.compare_runs(req.run_ids)


@router.get("/runs/{run_id}")
async def get_run_detail(run_id: str):
    """Reopen a saved run with full metrics, logs, config, model inspection, and manifest."""
    run = get_store().get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail=f"Run '{run_id}' not found.")
    return run


@router.get("/runs/{run_id}/manifest")
async def get_run_manifest(run_id: str):
    """Retrieve the reproducibility Run Manifest for a run."""
    run = get_store().get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail=f"Run '{run_id}' not found.")
    return run.get("manifest", {})


@router.get("/runs/{run_id}/lineage")
async def get_run_lineage(run_id: str):
    """Retrieve lineage connecting dataset, version/split, run, reruns, and result."""
    try:
        return QMLStudioClient().get_lineage(run_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/runs/{run_id}/rerun")
async def rerun_from_saved_config(run_id: str, req: Optional[RerunRequest] = None):
    """Reproduce an experiment directly from its saved configuration and dataset split."""
    try:
        return QMLStudioClient().rerun(run_id, overrides=(req.overrides if req else {}))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/{exp_id}/run")
async def run_experiment(exp_id: str):
    """Execute a previously configured experiment on the simulator."""
    store = get_store()
    exp = store.get_run(exp_id)
    if not exp:
        raise HTTPException(status_code=404, detail="Experiment not found")

    sdk = QMLStudioClient()
    if exp.get("dataset_version_id") and store.get_dataset_version(exp["dataset_version_id"], include_arrays=False):
        return sdk.rerun(exp_id)

    # Create or reuse a dataset version matching exp["dataset_name"]
    datasets = store.list_dataset_versions()
    ds = next((d for d in datasets if exp["dataset_name"].lower() in d["name"].lower()), None)
    if not ds:
        ds = sdk.import_dataset(name=exp["dataset_name"], dataset_type="moons", split_seed=exp.get("split_seed", 42))

    res = sdk.run_qml_model(
        dataset_version_id=ds["dataset_version_id"],
        model_type="qke" if "qsvc" in exp.get("model_name", "").lower() else "vqc",
        ansatz=exp.get("ansatz", "EfficientSU2"),
        reps=int(exp.get("depth", 2)),
        optimizer=exp.get("optimizer", "COBYLA"),
        max_iter=25,
        run_name=exp.get("name"),
        random_state=int(exp.get("random_seed", 42)),
    )
    return res


@router.post("/grid-sweep")
async def generate_grid_sweep(req: GridSweepRequest):
    """Generate parameter sweep configurations (Cartesian product)."""
    combos = list(itertools.product(
        req.qubit_list,
        req.depth_list,
        req.ansatz_list,
        req.optimizer_list,
    ))
    total_runs = len(combos)
    runs = []
    for idx, (q, d, a, opt) in enumerate(combos[:36]):
        runs.append({
            "run_index": idx + 1,
            "qubits": q,
            "depth": d,
            "ansatz": a,
            "optimizer": opt,
            "expected_params": q * (d + 1) * 2,
            "status": "QUEUED",
        })

    return {
        "total_combinations": total_runs,
        "preview_runs": runs,
        "sweep_summary": f"Generated {total_runs} reproducible configurations spanning {len(req.qubit_list)} qubit counts, {len(req.depth_list)} depths, {len(req.ansatz_list)} ansatzes, and {len(req.optimizer_list)} optimizers.",
    }


@router.get("/{exp_id}/reproducibility-package")
async def export_reproducibility_package(exp_id: str):
    """Export complete Reproducibility Package (manifest, OpenQASM circuit, environment, dataset split)."""
    store = get_store()
    exp = store.get_run(exp_id)
    if not exp:
        raise HTTPException(status_code=404, detail="Experiment not found")

    q_comp = (exp.get("model_inspection") or {}).get("quantum_components") or {}
    qasm_content = q_comp.get("circuit_qasm")
    if not qasm_content:
        n_q = int(exp.get("n_qubits", 2))
        qasm_lines = [
            "OPENQASM 2.0;",
            'include "qelib1.inc";',
            f"qreg q[{n_q}];",
            f"creg c[{n_q}];",
        ]
        for i in range(n_q):
            qasm_lines.append(f"ry(0.523) q[{i}];")
        for i in range(max(0, n_q - 1)):
            qasm_lines.append(f"cx q[{i}],q[{i + 1}];")
        for i in range(n_q):
            qasm_lines.append(f"measure q[{i}] -> c[{i}];")
        qasm_content = "\n".join(qasm_lines)

    manifest = exp.get("manifest") or {}
    return {
        "package_id": f"qml-rep-{exp_id}",
        "schema_version": "2.0.0-reproducible",
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "manifest": manifest,
        "environment": manifest.get("environment") or capture_environment_metadata(),
        "experiment_metadata": exp,
        "circuits": {
            "logical_circuit_qasm": qasm_content,
            "native_basis_gates": ["cx", "id", "rz", "sx", "x"],
        },
        "metrics": exp.get("metrics", {}),
        "readme_instructions": (
            "To reproduce this run with the QML Studio Python SDK:\n"
            f"from qml_studio import QMLStudioClient\n"
            f"client = QMLStudioClient()\n"
            f"reproduced = client.rerun('{exp_id}')\n"
        ),
    }
