"""
Stage 7: Model Registry and Inference Engine.

Provides:
- Versioned model records (`v1`, `v2`, ...) with stage lifecycle (`staging`, `production`, `archived`)
- Full lineage back to `run_id`, `dataset_version_id`, and `manifest_hash`
- Portable artifact serialization & documented model export bundles
- Synchronous batch inference (`sync_local`)
- Asynchronous quantum inference (`async_quantum`) routed through Stage 4 execution queue
- Persistent inference logs & latency tracking
"""
from __future__ import annotations

import base64
import pickle
import time
import uuid
from typing import Any, Dict, List, Optional
import numpy as np

from storage.studio_store import StudioStore, get_store
from .execution import QuantumExecutionService, get_execution_service
from .models import (
    BaseQMLModel,
    HybridQuantumClassifier,
    QuantumKernelEstimator,
    SklearnPipelineAdapter,
    VQCEstimator,
)
from .quantum_sim import build_variational_qasm


def serialize_model_artifact(model: BaseQMLModel) -> Dict[str, Any]:
    """Serialize any BaseQMLModel into a portable JSON-compatible artifact."""
    insp = model.inspect()
    payload: Dict[str, Any] = {
        "model_family": model.model_family,
        "model_name": model.model_name,
        "framework": model.framework,
        "inspection": insp,
    }
    if isinstance(model, SklearnPipelineAdapter):
        raw = pickle.dumps(model.pipeline_)
        payload["kind"] = "sklearn_pipeline_pickle"
        payload["pickle_b64"] = base64.b64encode(raw).decode("ascii")
    elif isinstance(model, QuantumKernelEstimator):
        raw = pickle.dumps({"svm": model.svm_, "X_train": model.X_train_, "n_qubits": model.n_qubits_})
        payload["kind"] = "qke_pickle"
        payload["feature_map"] = model.feature_map
        payload["reps"] = model.reps
        payload["pickle_b64"] = base64.b64encode(raw).decode("ascii")
    elif isinstance(model, VQCEstimator):
        payload["kind"] = "vqc_weights"
        payload["params"] = {
            "feature_map": model.feature_map,
            "ansatz": model.ansatz,
            "entanglement": model.entanglement,
            "reps": model.reps,
            "n_qubits": model.n_qubits_,
            "framework_adapter": model.framework_adapter,
            "weights": model.weights_.tolist() if model.weights_ is not None else [],
            "bias": float(model.bias_),
        }
    elif isinstance(model, HybridQuantumClassifier):
        import io
        import torch
        buf = io.BytesIO()
        torch.save(model.state_dict(), buf)
        payload["kind"] = "pytorch_hybrid_state"
        payload["params"] = {
            "input_dim": model.input_dim,
            "hidden_dim": model.hidden_dim,
            "n_qubits": model.n_qubits,
            "n_layers": model.n_layers,
            "n_classes": model.n_classes,
            "encoding": model.encoding,
            "ansatz": model.ansatz,
            "entanglement": model.entanglement,
            "framework_adapter": model.framework_adapter,
        }
        payload["state_dict_b64"] = base64.b64encode(buf.getvalue()).decode("ascii")
    else:
        raw = pickle.dumps(model)
        payload["kind"] = "generic_pickle"
        payload["pickle_b64"] = base64.b64encode(raw).decode("ascii")
    return payload


def deserialize_model_artifact(artifact: Dict[str, Any]) -> BaseQMLModel:
    """Reconstruct a runnable BaseQMLModel from a stored artifact."""
    kind = artifact.get("kind")
    if kind == "sklearn_pipeline_pickle":
        pipe = pickle.loads(base64.b64decode(artifact["pickle_b64"].encode("ascii")))
        m = SklearnPipelineAdapter(estimator_key="svm_rbf")
        m.pipeline_ = pipe
        m.model_name = artifact.get("model_name", "SklearnPipeline")
        return m
    if kind == "qke_pickle":
        data = pickle.loads(base64.b64decode(artifact["pickle_b64"].encode("ascii")))
        m = QuantumKernelEstimator(
            feature_map=artifact.get("feature_map", "ZZFeatureMap"),
            reps=int(artifact.get("reps", 2)),
        )
        m.svm_ = data["svm"]
        m.X_train_ = data["X_train"]
        m.n_qubits_ = data["n_qubits"]
        return m
    if kind == "vqc_weights":
        p = artifact["params"]
        m = VQCEstimator(
            feature_map=p["feature_map"],
            ansatz=p["ansatz"],
            entanglement=p["entanglement"],
            reps=int(p["reps"]),
            framework_adapter=p.get("framework_adapter", "qiskit"),
        )
        m.n_qubits_ = int(p["n_qubits"])
        m.weights_ = np.asarray(p["weights"], dtype=float)
        m.bias_ = float(p["bias"])
        return m
    if kind == "pytorch_hybrid_state":
        import io
        import torch
        p = artifact["params"]
        m = HybridQuantumClassifier(**p)
        buf = io.BytesIO(base64.b64decode(artifact["state_dict_b64"].encode("ascii")))
        m.load_state_dict(torch.load(buf, map_location="cpu"))
        return m
    if kind == "generic_pickle":
        return pickle.loads(base64.b64decode(artifact["pickle_b64"].encode("ascii")))
    raise ValueError(f"Unsupported model artifact kind: {kind}")


def _hydrate_artifact_from_run(run: Dict[str, Any], st: StudioStore) -> Dict[str, Any]:
    """If a run didn't attach a serialized artifact, refit deterministically from its manifest/seed."""
    ds_ver_id = run.get("dataset_version_id")
    ds = st.get_dataset_version(ds_ver_id, include_arrays=True) if ds_ver_id else None
    if not ds:
        raise ValueError(f"Cannot build artifact for run '{run['run_id']}': linked dataset version missing.")

    cfg = run.get("config") or {}
    fam = run.get("model_family", "qml")
    seed = int(cfg.get("random_seed", run.get("split_seed", 42)))
    if fam == "classical":
        model: BaseQMLModel = SklearnPipelineAdapter(
            estimator_key=cfg.get("estimator_key", "svm_rbf"),
            random_state=seed,
            hyperparams=cfg,
        )
    elif fam == "hybrid":
        model = HybridQuantumClassifier(
            input_dim=ds["n_features"],
            hidden_dim=int(cfg.get("hidden_dim", 8)),
            n_qubits=int(cfg.get("n_qubits", 2)),
            n_layers=int(cfg.get("n_layers", 2)),
            encoding=cfg.get("encoding", "angle"),
            ansatz=cfg.get("ansatz", "RealAmplitudes"),
            entanglement=cfg.get("entanglement", "linear"),
            framework_adapter=cfg.get("framework_adapter", "qiskit"),
            epochs=int(cfg.get("epochs", 16)),
            learning_rate=float(cfg.get("learning_rate", 0.04)),
            random_state=seed,
        )
    elif "qke" in str(cfg.get("model_type", run.get("model_name", ""))).lower() or "qsvc" in str(run.get("model_name", "")).lower():
        model = QuantumKernelEstimator(
            feature_map=cfg.get("feature_map", "ZZFeatureMap"),
            reps=int(cfg.get("reps", 2)),
            random_state=seed,
        )
    else:
        model = VQCEstimator(
            feature_map=cfg.get("feature_map", "ZZFeatureMap"),
            ansatz=cfg.get("ansatz", "RealAmplitudes"),
            entanglement=cfg.get("entanglement", "linear"),
            reps=int(cfg.get("reps", 2)),
            max_iter=int(cfg.get("max_iter", 20)),
            random_state=seed,
        )
    model.fit(ds["X_train"], ds["y_train"], X_val=ds["X_test"], y_val=ds["y_test"])
    return serialize_model_artifact(model)


def register_model_from_run(
    run_id: str,
    model_name: Optional[str] = None,
    stage: str = "staging",
    description: str = "",
    artifact: Optional[Dict[str, Any]] = None,
    store: Optional[StudioStore] = None,
) -> Dict[str, Any]:
    st = store or get_store()
    run = st.get_run(run_id)
    if not run:
        raise ValueError(f"Run '{run_id}' not found.")

    art = artifact or _hydrate_artifact_from_run(run, st)
    resolved_name = (model_name or run.get("model_name") or "QML Model").strip()
    manifest = run.get("manifest") or {}
    dataset_id = run.get("dataset_version_id")
    dataset = st.get_dataset_version(dataset_id, include_arrays=False) if dataset_id else None
    input_schema = {
        "n_features": dataset.get("n_features"),
        "feature_names": dataset.get("feature_names") or [],
    } if dataset else {}

    mv = st.register_model_version(
        model_name=resolved_name,
        model_family=run.get("model_family", "qml"),
        framework=run.get("framework", "qiskit"),
        run_id=run_id,
        dataset_version_id=dataset_id,
        manifest_hash=manifest.get("manifest_hash"),
        metrics=run.get("metrics") or {},
        inspection=run.get("model_inspection") or art.get("inspection") or {},
        artifact=art,
        input_schema=input_schema,
        stage=stage,
        description=description,
    )
    st.record_audit("usr-admin", "model.registered", "model_version", mv["model_version_id"], {"run_id": run_id, "stage": stage})
    return mv


def run_batch_inference(
    model_version_id: str,
    inputs: List[List[float]],
    execution_mode: str = "sync_local",
    provider: str = "local_simulator",
    backend_name: str = "aer_simulator",
    shots: int = 512,
    store: Optional[StudioStore] = None,
    exec_service: Optional[QuantumExecutionService] = None,
) -> Dict[str, Any]:
    """
    Execute batch inference on a registered model version.
    - sync_local: runs immediate batch prediction using serialized model weights
    - async_quantum: dispatches parameterized quantum circuit inference to Stage 4 queue
    """
    st = store or get_store()
    mv = st.get_model_version(model_version_id, include_artifact=True)
    if not mv:
        raise ValueError(f"Registered model version '{model_version_id}' not found.")
    if not inputs:
        raise ValueError("Provide at least 1 input feature vector in `inputs`.")
    if not inputs[0]:
        raise ValueError("Each input sample must contain at least one feature.")
    input_width = len(inputs[0])
    if any(len(row) != input_width for row in inputs):
        raise ValueError("Every input sample must have the same number of features.")
    expected_features = (mv.get("input_schema") or {}).get("n_features")
    if expected_features is not None and int(expected_features) != input_width:
        raise ValueError(
            f"Model '{mv['model_name']}' expects {int(expected_features)} features per sample; "
            f"received {input_width}."
        )
    if execution_mode not in ("sync_local", "async_quantum"):
        raise ValueError("Execution mode must be 'sync_local' or 'async_quantum'.")

    X_arr = np.asarray(inputs, dtype=float)
    t0 = time.time()

    if execution_mode == "async_quantum":
        es = exec_service or get_execution_service()
        # Build a concrete OpenQASM circuit for the batch representative / encoded sample
        model = deserialize_model_artifact(mv["artifact"])
        n_qubits = min(4, X_arr.shape[1]) if X_arr.ndim > 1 else 2
        weights = None
        encoding = "angle"
        ansatz = "RealAmplitudes"
        n_layers = 2
        entanglement = "linear"
        if isinstance(model, VQCEstimator):
            n_qubits = model.n_qubits_
            weights = model.weights_.tolist() if model.weights_ is not None else None
            encoding = model.feature_map.lower()
            ansatz = model.ansatz
            n_layers = model.reps
            entanglement = model.entanglement
        elif isinstance(model, HybridQuantumClassifier):
            n_qubits = model.n_qubits
            weights = model.quantum_layer.weights.detach().cpu().numpy().tolist()
            encoding = model.encoding
            ansatz = model.ansatz
            n_layers = model.n_layers
            entanglement = model.entanglement

        qasm, _ = build_variational_qasm(
            n_qubits=n_qubits,
            n_layers=n_layers,
            encoding=encoding,
            ansatz=ansatz,
            entanglement=entanglement,
            x_sample=X_arr[0].tolist(),
            weights=weights,
        )
        job = es.submit_job(
            circuit_qasm=qasm,
            provider=provider,
            backend_name=backend_name,
            shots=shots,
            run_id=mv["run_id"],
        )
        preds = model.predict(X_arr).tolist()
        probs = model.predict_proba(X_arr).tolist()
        latency_ms = round((time.time() - t0) * 1000.0, 2)
        status = "FAILED" if job["status"] == "FAILED" else "QUEUED_QUANTUM"
        log = st.save_inference_log({
            "model_version_id": mv["model_version_id"],
            "model_name": mv["model_name"],
            "version": mv["version"],
            "execution_mode": "async_quantum",
            "execution_job_id": job["job_id"],
            "batch_size": len(inputs),
            "inputs": X_arr.tolist(),
            "latency_ms": latency_ms,
            "status": status,
            "predictions": preds if status != "FAILED" else [],
            "probabilities": probs if status != "FAILED" else [],
            "error_message": job.get("error_message"),
        })
        return {**log, "quantum_job": job}

    # Default: sync_local batch inference
    model = deserialize_model_artifact(mv["artifact"])
    preds = model.predict(X_arr).tolist()
    probs = [[round(float(p), 4) for p in row] for row in model.predict_proba(X_arr).tolist()]
    latency_ms = round((time.time() - t0) * 1000.0, 2)

    log = st.save_inference_log({
        "model_version_id": mv["model_version_id"],
        "model_name": mv["model_name"],
        "version": mv["version"],
        "execution_mode": "sync_local",
        "execution_job_id": None,
        "batch_size": len(inputs),
        "inputs": X_arr.tolist(),
        "latency_ms": latency_ms,
        "status": "COMPLETED",
        "predictions": preds,
        "probabilities": probs,
    })
    return log


def refresh_async_inference(
    inference_id: str,
    store: Optional[StudioStore] = None,
    exec_service: Optional[QuantumExecutionService] = None,
) -> Dict[str, Any]:
    st = store or get_store()
    es = exec_service or get_execution_service()
    inf = st.get_inference_log(inference_id)
    if not inf:
        raise ValueError(f"Inference record '{inference_id}' not found.")

    job_id = inf.get("execution_job_id")
    if not job_id:
        return inf

    job = es.get_job(job_id)
    if not job:
        return inf

    if job["status"] == "COMPLETED" and inf["status"] != "COMPLETED":
        total_ms = round(float(inf["latency_ms"]) + float((job.get("result") or {}).get("execution_time_ms", 0.0)), 2)
        inf = st.save_inference_log({
            **inf,
            "status": "COMPLETED",
            "latency_ms": total_ms,
        })
    elif job["status"] in ("FAILED", "CANCELLED"):
        inf = st.save_inference_log({
            **inf,
            "status": job["status"],
            "error_message": job.get("error_message") or f"Quantum job {job['status'].lower()}",
        })
    return {**inf, "quantum_job": job}


def export_model_bundle(model_version_id: str, store: Optional[StudioStore] = None) -> Dict[str, Any]:
    st = store or get_store()
    mv = st.get_model_version(model_version_id, include_artifact=True)
    if not mv:
        raise ValueError(f"Model version '{model_version_id}' not found.")

    q_comp = (mv.get("inspection") or {}).get("quantum_components") or {}
    return {
        "export_schema": "qml-model-bundle-v1",
        "model_version_id": mv["model_version_id"],
        "model_name": mv["model_name"],
        "version": mv["version"],
        "stage": mv["stage"],
        "lineage": {
            "run_id": mv["run_id"],
            "dataset_version_id": mv["dataset_version_id"],
            "manifest_hash": mv["manifest_hash"],
        },
        "metrics": mv["metrics"],
        "inspection": mv["inspection"],
        "circuit_qasm": q_comp.get("circuit_qasm"),
        "artifact": mv["artifact"],
        "documented_interface": {
            "http_endpoint": f"POST /api/qml/registry/models/{mv['model_version_id']}/predict",
            "sample_payload": {"inputs": [[0.5, 1.2], [2.1, 0.3]], "execution_mode": "sync_local"},
            "python_sdk": (
                "from qml_studio import QMLStudioClient\n"
                "client = QMLStudioClient()\n"
                f"res = client.predict('{mv['model_version_id']}', inputs=[[0.5, 1.2]])\n"
                "print(res['predictions'])"
            ),
        },
    }
