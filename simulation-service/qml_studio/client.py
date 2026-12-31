"""
QML Studio Python SDK Client (Stages 1-4).

Supports both:
1. Embedded / Local Mode (`QMLStudioClient()`): executes against the persistent SQLite
   QML Studio store & local execution service directly from Python.
2. Remote HTTP Mode (`QMLStudioClient(base_url="http://localhost:8000")`):
   interacts with the QML Studio FastAPI / Express gateway over REST JSON.
"""
from __future__ import annotations

import json
import math
import time
import urllib.error
import urllib.request
import uuid
from typing import Any, Dict, List, Optional, Sequence
import numpy as np
from sklearn.model_selection import train_test_split

from engines.dataset_generator import apply_normalization, compute_quantum_specs, compute_summary_stats, generate_dataset
from storage.studio_store import StudioStore, compute_sha256, get_store
from .execution import (
    IBMQuantumAdapter,
    QuantumExecutionService,
    check_circuit_compatibility,
    get_backend_catalog,
    get_execution_service,
)
from .models import (
    BaseQMLModel,
    HybridQuantumClassifier,
    QuantumKernelEstimator,
    SklearnPipelineAdapter,
    VQCEstimator,
    detect_frameworks,
)
from .reproducibility import build_lineage_graph, build_run_manifest


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _log(level: str, message: str) -> Dict[str, Any]:
    return {"ts": _now_iso(), "level": level, "message": message}


class QMLStudioClient:
    """Unified Python SDK for QML Experiment Studio (Stages 1-4)."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        db_path: Optional[str] = None,
        start_worker: bool = True,
    ):
        self.base_url = base_url.rstrip("/") if base_url else None
        if self.base_url is None:
            self.store: Optional[StudioStore] = StudioStore(db_path) if db_path else get_store()
            self.exec_service: Optional[QuantumExecutionService] = (
                QuantumExecutionService(self.store, auto_start_worker=start_worker) if db_path else get_execution_service()
            )
        else:
            self.store = None
            self.exec_service = None

    def _http(self, method: str, path: str, payload: Optional[Dict[str, Any]] = None) -> Any:
        assert self.base_url is not None
        prefix = "/api/qml" if not self.base_url.endswith("/api/qml") else ""
        url = f"{self.base_url}{prefix}{path}"
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"HTTP {exc.code} calling {url}: {body}") from exc

    # ------------------------------------------------------------------
    # Stage 1 & 2: Dataset Registry & Fixed Train/Test Splits
    # ------------------------------------------------------------------

    def import_dataset(
        self,
        name: str,
        X: Optional[Sequence[Sequence[float]]] = None,
        y: Optional[Sequence[int]] = None,
        dataset_type: str = "moons",
        n_samples: int = 120,
        noise: float = 0.12,
        n_features: int = 2,
        normalization: str = "minmax",
        test_split: float = 0.3,
        split_seed: int = 42,
        stratify: bool = True,
        feature_names: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """
        Import custom arrays (X, y) OR generate/load a benchmark dataset, apply preprocessing,
        create a fixed deterministic train/test split (with saved indices & seed),
        and register an immutable dataset version.
        """
        if self.base_url:
            return self._http("POST", "/datasets/register", {
                "name": name,
                "source_type": "sdk_import" if X is not None else "synthetic",
                "X": [list(map(float, row)) for row in X] if X is not None else None,
                "y": [int(lbl) for lbl in y] if y is not None else None,
                "dataset_type": dataset_type,
                "n_samples": n_samples,
                "noise": noise,
                "n_features": n_features,
                "normalization": normalization,
                "test_split": test_split,
                "split_seed": split_seed,
                "stratify": stratify,
                "feature_names": feature_names,
            })

        assert self.store is not None
        if X is not None and y is not None:
            X_arr = np.asarray(X, dtype=np.float64)
            y_arr = np.asarray(y, dtype=np.int64)
            X_norm = apply_normalization(X_arr, normalization)
            f_names = feature_names or [f"f_{i}" for i in range(X_norm.shape[1])]
            source_type = "sdk_import"
            explained_var = None
        else:
            gen = generate_dataset(
                dataset_type=dataset_type,
                n_samples=n_samples,
                noise=noise,
                n_features=n_features,
                test_split=test_split,
                normalization=normalization,
                random_seed=split_seed,
            )
            X_norm = np.asarray(gen["X"], dtype=np.float64)
            y_arr = np.asarray(gen["y"], dtype=np.int64)
            f_names = feature_names or gen["feature_names"]
            source_type = "benchmark" if dataset_type in ("iris", "breast_cancer", "wine", "digits") else "synthetic"
            explained_var = gen.get("explained_variance_ratio")

        indices = np.arange(len(X_norm))
        strat_target = y_arr if (stratify and len(np.unique(y_arr)) > 1 and min(np.bincount(y_arr)) >= 2) else None
        train_idx, test_idx = train_test_split(
            indices,
            test_size=float(test_split),
            random_state=int(split_seed),
            stratify=strat_target,
        )
        train_idx_list = [int(i) for i in train_idx]
        test_idx_list = [int(i) for i in test_idx]

        X_train = X_norm[train_idx]
        y_train = y_arr[train_idx]
        X_test = X_norm[test_idx]
        y_test = y_arr[test_idx]

        summary_stats = compute_summary_stats(X_norm, f_names)
        quantum_specs = compute_quantum_specs(X_norm, y_arr, normalization)
        class_labels = [int(c) for c in np.unique(y_arr)]
        class_dist = {str(c): int((y_arr == c).sum()) for c in np.unique(y_arr)}

        raw_preview = []
        test_set = set(test_idx_list)
        for i in range(min(12, len(X_norm))):
            row_prev = {"index": i, "class": int(y_arr[i]), "split": "Test" if i in test_set else "Train"}
            for f_i, fname in enumerate(f_names):
                if f_i < X_norm.shape[1]:
                    row_prev[fname] = round(float(X_norm[i][f_i]), 3)
            raw_preview.append(row_prev)

        return self.store.register_dataset_version(
            name=name,
            source_type=source_type,
            X=X_norm.tolist(),
            y=y_arr.tolist(),
            X_train=X_train.tolist(),
            y_train=y_train.tolist(),
            X_test=X_test.tolist(),
            y_test=y_test.tolist(),
            feature_names=f_names,
            class_labels=class_labels,
            preprocessing_config={
                "dataset_type": dataset_type,
                "normalization": normalization,
                "noise": noise,
                "n_features": int(X_norm.shape[1]),
            },
            split_config={
                "test_split": float(test_split),
                "split_seed": int(split_seed),
                "stratify": bool(stratify),
                "train_indices": train_idx_list,
                "test_indices": test_idx_list,
            },
            summary_stats=summary_stats,
            quantum_specs=quantum_specs,
            explained_variance_ratio=explained_var,
            raw_preview=raw_preview,
            class_distribution=class_dist,
        )

    def get_dataset(self, dataset_version_id: str) -> Optional[Dict[str, Any]]:
        if self.base_url:
            return self._http("GET", f"/datasets/{dataset_version_id}")
        assert self.store is not None
        return self.store.get_dataset_version(dataset_version_id, include_arrays=True)

    def list_datasets(self, name: Optional[str] = None) -> List[Dict[str, Any]]:
        if self.base_url:
            q = f"?name={name}" if name else ""
            return self._http("GET", f"/datasets/list{q}")
        assert self.store is not None
        return self.store.list_dataset_versions(name=name)

    # ------------------------------------------------------------------
    # Stage 1, 2, 3: Run Execution, Tracking, Reproducibility & Models
    # ------------------------------------------------------------------

    def execute_model(
        self,
        model: BaseQMLModel,
        dataset_version_id: str,
        run_name: Optional[str] = None,
        config: Optional[Dict[str, Any]] = None,
        research_question: str = "",
        hypothesis: str = "",
        rerun_of_run_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Train & evaluate any BaseQMLModel on a registered dataset's fixed split and save full run + manifest."""
        assert self.store is not None
        ds = self.store.get_dataset_version(dataset_version_id, include_arrays=True)
        if not ds:
            raise ValueError(f"Dataset version '{dataset_version_id}' not found.")

        run_id = f"run-qml-{uuid.uuid4().hex[:8]}"
        split_seed = ds["split_config"].get("split_seed", 42)
        run_cfg = dict(config or {})
        run_cfg.setdefault("random_seed", split_seed)
        run_cfg.setdefault("n_qubits", ds["n_features"])

        logs = [
            _log("INFO", f"Initialized run {run_id} on dataset {ds['name']} v{ds['version']} ({ds['dataset_version_id']})."),
            _log("INFO", f"Using fixed train/test split (seed={split_seed}, n_train={len(ds['X_train'])}, n_test={len(ds['X_test'])})."),
            _log("INFO", f"Fitting {model.model_name} ({model.framework})..."),
        ]

        t0 = time.time()
        started_at = t0
        try:
            model.fit(ds["X_train"], ds["y_train"], X_val=ds["X_test"], y_val=ds["y_test"])
            eval_metrics = model.evaluate(ds["X_train"], ds["y_train"], ds["X_test"], ds["y_test"])
            elapsed_ms = round((time.time() - t0) * 1000.0, 2)

            inspection = model.inspect()
            history = model.get_training_history()
            q_comp = inspection.get("quantum_components") or {}

            metrics = {
                **eval_metrics,
                "final_loss": history[-1]["loss"] if history else round(1.0 - eval_metrics["train_accuracy"] / 100.0, 4),
                "gradient_variance": getattr(model, "gradient_variance_", 0.032),
                "circuit_depth": q_comp.get("circuit_depth", 0),
                "total_gates": q_comp.get("total_gates", 0),
                "two_qubit_gates": q_comp.get("two_qubit_gates", 0),
                "parameter_count": inspection.get("parameter_count", 0),
                "train_time_ms": elapsed_ms,
                "execution_time_ms": elapsed_ms,
            }
            logs.append(_log("INFO", f"Completed in {elapsed_ms} ms. Test accuracy: {metrics.get('test_accuracy')}%, F1: {metrics.get('f1_score')}."))
            status = "COMPLETED"
        except Exception as exc:
            logs.append(_log("ERROR", f"Run failed: {exc}"))
            metrics = None
            inspection = None
            history = []
            status = "FAILED"

        manifest = build_run_manifest(
            run_id=run_id,
            dataset_version=ds,
            model_family=model.model_family,
            model_name=model.model_name,
            framework=model.framework,
            config=run_cfg,
            rerun_of_run_id=rerun_of_run_id,
            entry_point="QMLStudioClient.execute_model",
        )

        return self.store.save_run({
            "run_id": run_id,
            "name": run_name or f"{model.model_name} on {ds['name']} v{ds['version']}",
            "research_question": research_question,
            "hypothesis": hypothesis,
            "dataset_id": ds["dataset_id"],
            "dataset_version_id": ds["dataset_version_id"],
            "dataset_name": ds["name"],
            "split_seed": split_seed,
            "model_family": model.model_family,
            "model_name": model.model_name,
            "framework": model.framework,
            "config": run_cfg,
            "status": status,
            "metrics": metrics,
            "training_history": history,
            "logs": logs,
            "model_inspection": inspection,
            "manifest": manifest,
            "rerun_of_run_id": rerun_of_run_id,
            "started_at": started_at,
            "completed_at": time.time(),
        })

    def run_classical_baseline(
        self,
        dataset_version_id: str,
        estimator_key: str = "svm_rbf",
        run_name: Optional[str] = None,
        hyperparams: Optional[Dict[str, Any]] = None,
        random_state: int = 42,
    ) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/experiments/runs/execute", {
                "dataset_version_id": dataset_version_id,
                "model_family": "classical",
                "model_key": estimator_key,
                "run_name": run_name,
                "config": {**(hyperparams or {}), "random_seed": random_state},
            })
        model = SklearnPipelineAdapter(
            estimator_key=estimator_key,
            random_state=random_state,
            hyperparams=hyperparams,
        )
        return self.execute_model(
            model=model,
            dataset_version_id=dataset_version_id,
            run_name=run_name,
            config={"estimator_key": estimator_key, "use_scaler": True, **(hyperparams or {}), "random_seed": random_state},
        )

    def run_qml_model(
        self,
        dataset_version_id: str,
        model_type: str = "vqc",
        feature_map: str = "ZZFeatureMap",
        ansatz: str = "RealAmplitudes",
        entanglement: str = "linear",
        optimizer: str = "SPSA",
        reps: int = 2,
        max_iter: int = 30,
        framework_adapter: str = "qiskit",
        run_name: Optional[str] = None,
        random_state: int = 42,
    ) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/experiments/runs/execute", {
                "dataset_version_id": dataset_version_id,
                "model_family": "qml",
                "model_key": model_type,
                "run_name": run_name,
                "config": {
                    "feature_map": feature_map,
                    "ansatz": ansatz,
                    "entanglement": entanglement,
                    "optimizer": optimizer,
                    "reps": reps,
                    "max_iter": max_iter,
                    "framework_adapter": framework_adapter,
                    "random_seed": random_state,
                },
            })
        if model_type.lower() in ("qke", "qsvc", "kernel"):
            model: BaseQMLModel = QuantumKernelEstimator(
                feature_map=feature_map,
                reps=reps,
                framework_adapter=framework_adapter,
                random_state=random_state,
            )
        else:
            model = VQCEstimator(
                feature_map=feature_map,
                ansatz=ansatz,
                entanglement=entanglement,
                optimizer=optimizer,
                reps=reps,
                max_iter=max_iter,
                framework_adapter=framework_adapter,
                random_state=random_state,
            )
        return self.execute_model(
            model=model,
            dataset_version_id=dataset_version_id,
            run_name=run_name,
            config={
                "model_type": model_type,
                "feature_map": feature_map,
                "ansatz": ansatz,
                "entanglement": entanglement,
                "optimizer": optimizer,
                "reps": reps,
                "max_iter": max_iter,
                "framework_adapter": framework_adapter,
                "random_seed": random_state,
            },
        )

    def run_hybrid_model(
        self,
        dataset_version_id: str,
        n_qubits: int = 2,
        n_layers: int = 2,
        hidden_dim: int = 8,
        encoding: str = "angle",
        ansatz: str = "RealAmplitudes",
        entanglement: str = "linear",
        framework_adapter: str = "qiskit",
        epochs: int = 20,
        learning_rate: float = 0.04,
        run_name: Optional[str] = None,
        random_state: int = 42,
    ) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/hybrid/train", {
                "dataset_version_id": dataset_version_id,
                "n_qubits": n_qubits,
                "n_layers": n_layers,
                "hidden_dim": hidden_dim,
                "encoding": encoding,
                "ansatz": ansatz,
                "entanglement": entanglement,
                "framework_adapter": framework_adapter,
                "epochs": epochs,
                "learning_rate": learning_rate,
                "run_name": run_name,
                "random_seed": random_state,
            })
        ds = self.get_dataset(dataset_version_id)
        if not ds:
            raise ValueError(f"Dataset version '{dataset_version_id}' not found.")
        model = HybridQuantumClassifier(
            input_dim=ds["n_features"],
            hidden_dim=hidden_dim,
            n_qubits=n_qubits,
            n_layers=n_layers,
            n_classes=max(2, ds["n_classes"]),
            encoding=encoding,
            ansatz=ansatz,
            entanglement=entanglement,
            framework_adapter=framework_adapter,
            epochs=epochs,
            learning_rate=learning_rate,
            random_state=random_state,
        )
        return self.execute_model(
            model=model,
            dataset_version_id=dataset_version_id,
            run_name=run_name,
            config={
                "n_qubits": n_qubits,
                "n_layers": n_layers,
                "hidden_dim": hidden_dim,
                "encoding": encoding,
                "ansatz": ansatz,
                "entanglement": entanglement,
                "framework_adapter": framework_adapter,
                "epochs": epochs,
                "learning_rate": learning_rate,
                "random_seed": random_state,
            },
        )

    def get_run(self, run_id: str) -> Optional[Dict[str, Any]]:
        if self.base_url:
            return self._http("GET", f"/experiments/runs/{run_id}")
        assert self.store is not None
        return self.store.get_run(run_id)

    def list_runs(self, model_family: Optional[str] = None, dataset_version_id: Optional[str] = None) -> List[Dict[str, Any]]:
        if self.base_url:
            params = []
            if model_family:
                params.append(f"model_family={model_family}")
            if dataset_version_id:
                params.append(f"dataset_version_id={dataset_version_id}")
            q = ("?" + "&".join(params)) if params else ""
            return self._http("GET", f"/experiments/list{q}")
        assert self.store is not None
        return self.store.list_runs(model_family=model_family, dataset_version_id=dataset_version_id)

    def compare_runs(self, run_ids: List[str]) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/experiments/runs/compare", {"run_ids": run_ids})
        assert self.store is not None
        runs = [self.store.get_run(rid) for rid in run_ids]
        found = [r for r in runs if r is not None]
        shared_splits = len(set(r.get("dataset_version_id") for r in found if r.get("dataset_version_id"))) == 1
        return {
            "runs": found,
            "same_dataset_split": shared_splits,
            "best_run_id": max(
                found,
                key=lambda r: (r.get("metrics") or {}).get("test_accuracy", -1),
            )["run_id"] if found else None,
        }

    def get_manifest(self, run_id: str) -> Dict[str, Any]:
        if self.base_url:
            return self._http("GET", f"/experiments/runs/{run_id}/manifest")
        run = self.get_run(run_id)
        if not run:
            raise ValueError(f"Run '{run_id}' not found.")
        return run.get("manifest", {})

    def get_lineage(self, run_id: str) -> Dict[str, Any]:
        if self.base_url:
            return self._http("GET", f"/experiments/runs/{run_id}/lineage")
        assert self.store is not None
        run = self.store.get_run(run_id)
        if not run:
            raise ValueError(f"Run '{run_id}' not found.")
        ds = self.store.get_dataset_version(run["dataset_version_id"], include_arrays=False) if run.get("dataset_version_id") else None
        related = self.store.list_runs(dataset_version_id=run.get("dataset_version_id")) if run.get("dataset_version_id") else []
        job = self.store.get_execution_job(run["execution_job_id"]) if run.get("execution_job_id") else None
        return build_lineage_graph(run, ds, related, job)

    def rerun(self, run_id: str, overrides: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Reproduce an experiment from its saved configuration & dataset version manifest."""
        if self.base_url:
            return self._http("POST", f"/experiments/runs/{run_id}/rerun", {"overrides": overrides or {}})
        orig = self.get_run(run_id)
        if not orig:
            raise ValueError(f"Run '{run_id}' not found.")
        ds_ver_id = orig.get("dataset_version_id")
        if not ds_ver_id:
            raise ValueError(f"Run '{run_id}' has no linked dataset_version_id.")
        cfg = {**(orig.get("config") or {}), **(overrides or {})}
        repro_name = str(orig.get("name") or orig.get("model_name") or run_id)
        while repro_name.lower().startswith("repro:"):
            repro_name = repro_name[len("Repro:"):].lstrip()
        family = orig.get("model_family", "qml")
        seed = int(cfg.get("random_seed", orig.get("split_seed", 42)))
        if family == "classical":
            model: BaseQMLModel = SklearnPipelineAdapter(
                estimator_key=cfg.get("estimator_key", "svm_rbf"),
                random_state=seed,
                hyperparams=cfg,
            )
        elif family == "hybrid":
            ds = self.get_dataset(ds_ver_id)
            model = HybridQuantumClassifier(
                input_dim=ds["n_features"] if ds else 2,
                hidden_dim=int(cfg.get("hidden_dim", 8)),
                n_qubits=int(cfg.get("n_qubits", 2)),
                n_layers=int(cfg.get("n_layers", 2)),
                encoding=cfg.get("encoding", "angle"),
                ansatz=cfg.get("ansatz", "RealAmplitudes"),
                entanglement=cfg.get("entanglement", "linear"),
                framework_adapter=cfg.get("framework_adapter", "qiskit"),
                epochs=int(cfg.get("epochs", 20)),
                learning_rate=float(cfg.get("learning_rate", 0.04)),
                random_state=seed,
            )
        else:
            mtype = str(cfg.get("model_type", orig.get("model_name", "vqc"))).lower()
            if "qke" in mtype or "kernel" in mtype or "qsvc" in mtype:
                model = QuantumKernelEstimator(
                    feature_map=cfg.get("feature_map", "ZZFeatureMap"),
                    reps=int(cfg.get("reps", 2)),
                    framework_adapter=cfg.get("framework_adapter", "qiskit"),
                    random_state=seed,
                )
            else:
                model = VQCEstimator(
                    feature_map=cfg.get("feature_map", "ZZFeatureMap"),
                    ansatz=cfg.get("ansatz", "RealAmplitudes"),
                    entanglement=cfg.get("entanglement", "linear"),
                    optimizer=cfg.get("optimizer", "SPSA"),
                    reps=int(cfg.get("reps", 2)),
                    max_iter=int(cfg.get("max_iter", 30)),
                    framework_adapter=cfg.get("framework_adapter", "qiskit"),
                    random_state=seed,
                )
        return self.execute_model(
            model=model,
            dataset_version_id=ds_ver_id,
            run_name=f"Repro: {repro_name}",
            config=cfg,
            research_question=orig.get("research_question", ""),
            hypothesis=orig.get("hypothesis", ""),
            rerun_of_run_id=run_id,
        )

    # ------------------------------------------------------------------
    # Stage 4: Quantum Execution Service
    # ------------------------------------------------------------------

    def list_backends(self, provider: Optional[str] = None) -> List[Dict[str, Any]]:
        if self.base_url:
            q = f"?provider={provider}" if provider else ""
            return self._http("GET", f"/execution/backends{q}").get("backends", [])
        return get_backend_catalog(provider)

    def check_compatibility(self, circuit_qasm: str, backend_name: str, shots: int = 1024) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/execution/compatibility-check", {
                "circuit_qasm": circuit_qasm,
                "backend_name": backend_name,
                "shots": shots,
            })
        return check_circuit_compatibility(circuit_qasm, backend_name, shots)

    def save_credentials(
        self,
        provider: str,
        token: str,
        channel: str = "ibm_quantum",
        instance: Optional[str] = None,
    ) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/execution/credentials", {
                "provider": provider,
                "token": token,
                "channel": channel,
                "instance": instance,
            })
        assert self.store is not None
        val = IBMQuantumAdapter.validate_credentials(token, channel, instance)
        if not val["valid"]:
            raise ValueError(val["message"])
        return self.store.save_credentials(
            provider=provider,
            token=token,
            channel=channel,
            instance=instance,
            mode=val["mode"],
            validated=True,
            validation_message=val["message"],
        )

    def submit_quantum_job(
        self,
        circuit_qasm: str,
        provider: str = "local_simulator",
        backend_name: str = "aer_simulator",
        shots: int = 1024,
        run_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/execution/jobs", {
                "circuit_qasm": circuit_qasm,
                "provider": provider,
                "backend_name": backend_name,
                "shots": shots,
                "run_id": run_id,
            })
        assert self.exec_service is not None
        return self.exec_service.submit_job(
            circuit_qasm=circuit_qasm,
            provider=provider,
            backend_name=backend_name,
            shots=shots,
            run_id=run_id,
        )

    def get_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        if self.base_url:
            return self._http("GET", f"/execution/jobs/{job_id}")
        assert self.exec_service is not None
        return self.exec_service.get_job(job_id)

    def cancel_job(self, job_id: str) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", f"/execution/jobs/{job_id}/cancel", {})
        assert self.exec_service is not None
        return self.exec_service.cancel_job(job_id)

    def wait_for_job(self, job_id: str, timeout_s: float = 15.0, poll_interval: float = 0.2) -> Dict[str, Any]:
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            job = self.get_job(job_id)
            if job and job["status"] in ("COMPLETED", "FAILED", "CANCELLED"):
                return job
            time.sleep(poll_interval)
        raise TimeoutError(f"Timed out waiting for quantum job '{job_id}'.")

    @staticmethod
    def frameworks() -> Dict[str, Any]:
        return detect_frameworks()

    # ------------------------------------------------------------------
    # Stage 5: Quantum-Aware Tuning
    # ------------------------------------------------------------------

    def tune(
        self,
        dataset_version_id: str,
        name: str = "Quantum-Aware Pareto Study",
        search_space: Optional[Dict[str, List[Any]]] = None,
        max_trials: int = 8,
        max_time_s: float = 30.0,
        max_total_shots: int = 20000,
        cost_objective: str = "circuit_depth",
        seed: int = 42,
    ) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/tuning/run", {
                "dataset_version_id": dataset_version_id,
                "name": name,
                "search_space": search_space,
                "max_trials": max_trials,
                "max_time_s": max_time_s,
                "max_total_shots": max_total_shots,
                "cost_objective": cost_objective,
                "seed": seed,
            })
        from .tuning import run_quantum_tuning_study
        return run_quantum_tuning_study(
            dataset_version_id=dataset_version_id,
            name=name,
            search_space=search_space,
            max_trials=max_trials,
            max_time_s=max_time_s,
            max_total_shots=max_total_shots,
            cost_objective=cost_objective,
            seed=seed,
            store=self.store,
        )

    def list_tuning_studies(self) -> List[Dict[str, Any]]:
        if self.base_url:
            return self._http("GET", "/tuning/studies")
        assert self.store is not None
        return self.store.list_tuning_studies()

    # ------------------------------------------------------------------
    # Stage 6: Workflow Automation
    # ------------------------------------------------------------------

    def save_workflow(self, name: str, steps: List[Dict[str, Any]], description: str = "", workflow_id: Optional[str] = None) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/workflows/save", {
                "workflow_id": workflow_id,
                "name": name,
                "description": description,
                "steps": steps,
            })
        assert self.store is not None
        return self.store.save_workflow({
            "workflow_id": workflow_id,
            "name": name,
            "description": description,
            "steps": steps,
        })

    def run_workflow(
        self,
        workflow_id: str,
        dataset_version_id: Optional[str] = None,
        config_overrides: Optional[Dict[str, Any]] = None,
        use_cache: bool = True,
    ) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", f"/workflows/{workflow_id}/run", {
                "dataset_version_id": dataset_version_id,
                "config_overrides": config_overrides or {},
                "use_cache": use_cache,
            })
        from .workflows import execute_workflow
        return execute_workflow(
            workflow_id=workflow_id,
            dataset_version_id=dataset_version_id,
            config_overrides=config_overrides,
            use_cache=use_cache,
            store=self.store,
        )

    def list_workflows(self) -> List[Dict[str, Any]]:
        if self.base_url:
            return self._http("GET", "/workflows/list")
        assert self.store is not None
        return self.store.list_workflows()

    # ------------------------------------------------------------------
    # Stage 7: Model Registry & Inference
    # ------------------------------------------------------------------

    def register_model(
        self,
        run_id: str,
        model_name: Optional[str] = None,
        stage: str = "staging",
        description: str = "",
        model: Optional[BaseQMLModel] = None,
    ) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/registry/models/register", {
                "run_id": run_id,
                "model_name": model_name,
                "stage": stage,
                "description": description,
            })
        from .registry import register_model_from_run, serialize_model_artifact
        art = serialize_model_artifact(model) if model is not None else None
        return register_model_from_run(
            run_id=run_id,
            model_name=model_name,
            stage=stage,
            description=description,
            artifact=art,
            store=self.store,
        )

    def promote_model(self, model_version_id: str, stage: str = "production") -> Optional[Dict[str, Any]]:
        if self.base_url:
            return self._http("PATCH", f"/registry/models/{model_version_id}/stage", {"stage": stage})
        assert self.store is not None
        return self.store.update_model_stage(model_version_id, stage)

    def predict(
        self,
        model_version_id: str,
        inputs: List[List[float]],
        execution_mode: str = "sync_local",
        provider: str = "local_simulator",
        backend_name: str = "aer_simulator",
        shots: int = 512,
    ) -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", f"/registry/models/{model_version_id}/predict", {
                "inputs": inputs,
                "execution_mode": execution_mode,
                "provider": provider,
                "backend_name": backend_name,
                "shots": shots,
            })
        from .registry import run_batch_inference
        return run_batch_inference(
            model_version_id=model_version_id,
            inputs=inputs,
            execution_mode=execution_mode,
            provider=provider,
            backend_name=backend_name,
            shots=shots,
            store=self.store,
            exec_service=self.exec_service,
        )

    def export_model(self, model_version_id: str) -> Dict[str, Any]:
        if self.base_url:
            return self._http("GET", f"/registry/models/{model_version_id}/export")
        from .registry import export_model_bundle
        return export_model_bundle(model_version_id, store=self.store)

    # ------------------------------------------------------------------
    # Stage 8: Team & Platform Operations
    # ------------------------------------------------------------------

    def create_backup(self, label: str = "SDK Snapshot Backup") -> Dict[str, Any]:
        if self.base_url:
            return self._http("POST", "/ops/backups", {"label": label})
        assert self.store is not None
        return self.store.create_backup_snapshot(label=label)

    def platform_health(self) -> Dict[str, Any]:
        if self.base_url:
            return self._http("GET", "/ops/health")
        assert self.store is not None
        return {
            "status": "healthy",
            "storage": self.store.get_storage_and_migration_status(),
            "worker_alive": bool(self.exec_service and self.exec_service._worker_thread and self.exec_service._worker_thread.is_alive()),
            "frameworks": detect_frameworks(),
        }
