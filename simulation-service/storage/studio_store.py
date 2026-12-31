"""
Persistent MongoDB Storage Engine for QML Experiment Studio (User-Wise).

Provides thread-safe, user-scoped persistence for:
- Stage 1: Tracked runs, metrics, logs, saved configuration
- Stage 2: Dataset registry & immutable versions, preprocessing config,
           saved train/test split indices & split seed, run manifests,
           lineage connecting dataset -> run -> result
- Stage 3: Hybrid model inspection snapshots & training curves
- Stage 4: Asynchronous quantum execution jobs, logs, results, and
           encrypted/obfuscated provider credentials
- Stage 5-8: Tuning studies, workflows, model registry, inference logs,
             audit logs, projects, and backups
"""
from __future__ import annotations

import base64
import contextvars
import hashlib
import hmac
import json
import os
import threading
import time
import uuid
from typing import Any, Dict, List, Optional

from dotenv import load_dotenv
from pymongo import ASCENDING, DESCENDING, MongoClient
from pymongo.database import Database

load_dotenv()


_current_user_id: contextvars.ContextVar[str] = contextvars.ContextVar("qml_user_id", default="default")


def set_current_user_id(user_id: Optional[str]) -> contextvars.Token[str]:
    """Set the current request's user_id in contextvars."""
    clean = (user_id or "").strip() or "default"
    return _current_user_id.set(clean)


def get_current_user_id() -> str:
    """Get the current request's user_id from contextvars."""
    return _current_user_id.get()


_SECRET_ENV_FALLBACK = "qml-studio-local-dev-vault-key-v1"


def _get_vault_key() -> bytes:
    raw = os.getenv("QML_CREDENTIALS_SECRET") or os.getenv("IBM_QUANTUM_ENCRYPTION_KEY") or _SECRET_ENV_FALLBACK
    return hashlib.sha256(raw.encode("utf-8")).digest()


def encrypt_secret(plaintext: str) -> str:
    """
    Encrypt a credential token at rest.
    Uses cryptography.Fernet if available, otherwise XOR-stream with HMAC-SHA256 keystream + MAC.
    """
    if not plaintext:
        return ""
    key = _get_vault_key()
    try:
        from cryptography.fernet import Fernet
        fernet_key = base64.urlsafe_b64encode(key)
        return "fernet:" + Fernet(fernet_key).encrypt(plaintext.encode("utf-8")).decode("ascii")
    except Exception:
        nonce = os.urandom(16)
        data = plaintext.encode("utf-8")
        keystream = bytearray()
        counter = 0
        while len(keystream) < len(data):
            block = hmac.new(key, nonce + counter.to_bytes(4, "big"), hashlib.sha256).digest()
            keystream.extend(block)
            counter += 1
        cipher = bytes(b ^ k for b, k in zip(data, keystream))
        mac = hmac.new(key, nonce + cipher, hashlib.sha256).digest()
        payload = base64.urlsafe_b64encode(nonce + mac + cipher).decode("ascii")
        return "hmacbox:" + payload


def decrypt_secret(ciphertext: str) -> str:
    """Decrypt a stored credential token."""
    if not ciphertext:
        return ""
    key = _get_vault_key()
    if ciphertext.startswith("fernet:"):
        from cryptography.fernet import Fernet
        fernet_key = base64.urlsafe_b64encode(key)
        token_b = ciphertext[len("fernet:"):].encode("ascii")
        return Fernet(fernet_key).decrypt(token_b).decode("utf-8")
    if ciphertext.startswith("hmacbox:"):
        raw = base64.urlsafe_b64decode(ciphertext[len("hmacbox:"):].encode("ascii"))
        nonce, mac, cipher = raw[:16], raw[16:48], raw[48:]
        expected_mac = hmac.new(key, nonce + cipher, hashlib.sha256).digest()
        if not hmac.compare_digest(mac, expected_mac):
            raise ValueError("Credential integrity check failed")
        keystream = bytearray()
        counter = 0
        while len(keystream) < len(cipher):
            block = hmac.new(key, nonce + counter.to_bytes(4, "big"), hashlib.sha256).digest()
            keystream.extend(block)
            counter += 1
        plain = bytes(b ^ k for b, k in zip(cipher, keystream))
        return plain.decode("utf-8")
    return ciphertext


def mask_token(token: str) -> str:
    """Return a masked token safe for display/API responses."""
    if not token:
        return ""
    if len(token) <= 8:
        return "*" * len(token)
    return f"{token[:4]}...{token[-4:]}"


def compute_sha256(obj: Any) -> str:
    """Deterministic SHA-256 hash for JSON-serializable objects."""
    serialized = json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


class StudioStore:
    """Thread-safe MongoDB store for QML Studio datasets, runs, manifests, and quantum jobs (user-wise)."""

    def __init__(
        self,
        mongo_uri: Optional[str] = None,
        db_name: Optional[str] = None,
        db_path: Optional[Any] = None,  # kept only for backward-compatible signature
    ):
        self._lock = threading.RLock()
        self.mongo_uri = mongo_uri or os.getenv("MONGODB_URI") or "mongodb://localhost:27017"
        self.db_name = db_name or os.getenv("MONGODB_DB_NAME") or "quantum_studio"
        self._client = MongoClient(self.mongo_uri, serverSelectionTimeoutMS=5000)
        self._db: Database = self._client[self.db_name]
        self._indexes_initialized = False
        try:
            self._init_indexes()
            self._indexes_initialized = True
        except Exception as exc:
            print(f"[StudioStore] Warning: MongoDB not reachable at startup ({exc}). Will retry on first query.")

    def _uid(self, user_id: Optional[str] = None) -> str:
        return (user_id or "").strip() or get_current_user_id()

    def _init_indexes(self) -> None:
        """Create idempotent indexes for all QML Studio collections."""
        self._db.qml_datasets.create_index([("user_id", ASCENDING), ("dataset_version_id", ASCENDING)], unique=True)
        self._db.qml_datasets.create_index([("user_id", ASCENDING), ("name", ASCENDING), ("version", DESCENDING)])
        self._db.qml_datasets.create_index([("user_id", ASCENDING), ("dataset_hash", ASCENDING)])

        self._db.qml_runs.create_index([("user_id", ASCENDING), ("run_id", ASCENDING)], unique=True)
        self._db.qml_runs.create_index([("user_id", ASCENDING), ("created_at", DESCENDING)])
        self._db.qml_runs.create_index([("user_id", ASCENDING), ("dataset_version_id", ASCENDING)])
        self._db.qml_runs.create_index([("user_id", ASCENDING), ("experiment_name", ASCENDING)])

        self._db.qml_quantum_jobs.create_index([("user_id", ASCENDING), ("job_id", ASCENDING)], unique=True)
        self._db.qml_quantum_jobs.create_index([("user_id", ASCENDING), ("status", ASCENDING), ("created_at", ASCENDING)])

        self._db.qml_credentials.create_index([("user_id", ASCENDING), ("provider", ASCENDING)], unique=True)

        self._db.qml_tuning_studies.create_index([("user_id", ASCENDING), ("study_id", ASCENDING)], unique=True)
        self._db.qml_tuning_trials.create_index([("user_id", ASCENDING), ("study_id", ASCENDING), ("trial_number", ASCENDING)])

        self._db.qml_workflows.create_index([("user_id", ASCENDING), ("workflow_id", ASCENDING)], unique=True)
        self._db.qml_workflow_step_cache.create_index([("user_id", ASCENDING), ("cache_key", ASCENDING)], unique=True)
        self._db.qml_workflow_runs.create_index([("user_id", ASCENDING), ("workflow_run_id", ASCENDING)], unique=True)

        self._db.qml_model_registry.create_index([("user_id", ASCENDING), ("model_version_id", ASCENDING)], unique=True)
        self._db.qml_model_registry.create_index([("user_id", ASCENDING), ("model_name", ASCENDING), ("version", DESCENDING)])

        self._db.qml_inference_logs.create_index([("user_id", ASCENDING), ("inference_id", ASCENDING)], unique=True)
        self._db.qml_inference_logs.create_index([("user_id", ASCENDING), ("model_version_id", ASCENDING), ("created_at", DESCENDING)])

        self._db.qml_audit_log.create_index([("user_id", ASCENDING), ("created_at", DESCENDING)])
        self._db.qml_users.create_index([("user_id", ASCENDING)], unique=True)
        self._db.qml_projects.create_index([("user_id", ASCENDING), ("project_id", ASCENDING)], unique=True)
        self._db.qml_project_members.create_index([("project_id", ASCENDING), ("user_id", ASCENDING)], unique=True)
        self._db.qml_backups.create_index([("user_id", ASCENDING), ("backup_id", ASCENDING)], unique=True)

    @staticmethod
    def _clean(doc: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        if doc is None:
            return None
        d = dict(doc)
        d.pop("_id", None)
        return d

    @classmethod
    def _normalize_run(cls, doc: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        run = cls._clean(doc)
        if run is None:
            return None

        run_id = run.get("run_id") or run.get("id")
        if run_id:
            run["id"] = run_id
            run["run_id"] = run_id

        config = run.get("config") if isinstance(run.get("config"), dict) else {}
        inspection = run.get("model_inspection")
        inspection = inspection if isinstance(inspection, dict) else {}
        manifest = run.get("manifest")
        manifest = manifest if isinstance(manifest, dict) else {}
        split = manifest.get("split")
        split = split if isinstance(split, dict) else {}
        model_type = str(run.get("model_type") or "").lower()

        family = run.get("model_family") or inspection.get("model_family")
        if not family:
            if config.get("estimator_key") or "classical" in model_type:
                family = "classical"
            elif any(config.get(key) is not None for key in ("hidden_dim", "n_layers", "epochs")) or "hybrid" in model_type:
                family = "hybrid"
            else:
                family = "qml"
        run["model_family"] = family

        if not run.get("model_name"):
            if family == "classical":
                run["model_name"] = config.get("estimator_key") or "Classical model"
            elif family == "hybrid":
                run["model_name"] = "Hybrid QNN"
            else:
                run["model_name"] = run.get("model_type") or "QML model"

        if not run.get("name") or run.get("name") == "QML Experiment":
            name = run.get("model_name")
            if run.get("dataset_name"):
                name = f"{name} on {run['dataset_name']}"
            run["name"] = name
        name = str(run.get("name") or "")
        while name.lower().startswith("repro: repro:"):
            name = name[len("Repro:"):].lstrip()
        run["name"] = name

        if run.get("split_seed") is None and split.get("split_seed") is not None:
            run["split_seed"] = split["split_seed"]

        if not run.get("framework"):
            run["framework"] = inspection.get("framework") or (
                "scikit-learn" if family == "classical" else config.get("framework_adapter")
            )
        if not run.get("training_history"):
            run["training_history"] = run.get("history", [])
        return run

    @staticmethod
    def _restore_dataset_order(
        train_values: List[Any],
        test_values: List[Any],
        train_indices: List[int],
        test_indices: List[int],
        n_samples: int,
    ) -> List[Any]:
        if n_samples <= 0:
            return [*train_values, *test_values]

        restored: List[Optional[Any]] = [None] * n_samples
        for values, indices in ((train_values, train_indices), (test_values, test_indices)):
            for index, value in zip(indices, values):
                if 0 <= index < n_samples:
                    restored[index] = value

        if all(value is not None for value in restored):
            return restored
        return [*train_values, *test_values]

    # =====================================================================
    # Dataset Registry & Immutable Versioning
    # =====================================================================

    def register_dataset_version(
        self,
        name: str,
        generator_type: str = "custom",
        n_samples: Optional[int] = None,
        n_features: Optional[int] = None,
        n_classes: Optional[int] = None,
        noise: float = 0.0,
        seed: Optional[int] = None,
        split_ratio: float = 0.2,
        split_seed: int = 42,
        preprocessing: Optional[Dict[str, Any]] = None,
        X_train: Optional[List[List[float]]] = None,
        y_train: Optional[List[int]] = None,
        X_test: Optional[List[List[float]]] = None,
        y_test: Optional[List[int]] = None,
        train_indices: Optional[List[int]] = None,
        test_indices: Optional[List[int]] = None,
        feature_names: Optional[List[str]] = None,
        class_names: Optional[List[str]] = None,
        source_meta: Optional[Dict[str, Any]] = None,
        source_type: str = "generated",
        user_id: Optional[str] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        X_train = X_train or []
        y_train = y_train or []
        X_test = X_test or []
        y_test = y_test or []
        preprocessing_config = kwargs.get("preprocessing_config") or preprocessing or {}
        split_config = kwargs.get("split_config") or {}
        split_ratio = float(split_config.get("test_split", split_ratio))
        split_seed = int(split_config.get("split_seed", split_seed))
        train_indices = split_config.get(
            "train_indices",
            train_indices if train_indices is not None else list(range(len(X_train))),
        )
        test_indices = split_config.get(
            "test_indices",
            test_indices if test_indices is not None else list(range(len(X_train), len(X_train) + len(X_test))),
        )
        preprocessing = preprocessing_config
        n_samples = n_samples if n_samples is not None else (len(X_train) + len(X_test))
        n_features = n_features if n_features is not None else (len(X_train[0]) if X_train else (len(X_test[0]) if X_test else 0))
        n_classes = n_classes if n_classes is not None else len(set(y_train) | set(y_test))
        feature_names = feature_names or [f"f{i}" for i in range(n_features)]
        class_names = class_names or [f"class_{i}" for i in range(n_classes)]
        class_labels = kwargs.get("class_labels") or class_names
        payload_for_hash = {
            "name": name,
            "generator_type": generator_type,
            "n_samples": n_samples,
            "n_features": n_features,
            "n_classes": n_classes,
            "noise": noise,
            "seed": seed,
            "split_ratio": split_ratio,
            "split_seed": split_seed,
            "preprocessing": preprocessing,
            "X_train": X_train,
            "y_train": y_train,
            "X_test": X_test,
            "y_test": y_test,
            "train_indices": train_indices,
            "test_indices": test_indices,
        }
        dataset_hash = compute_sha256(payload_for_hash)

        with self._lock:
            existing = self._db.qml_datasets.find_one({"user_id": uid, "dataset_hash": dataset_hash})
            if existing:
                return self._doc_to_dataset(existing, include_arrays=True, user_id=uid)

            latest = self._db.qml_datasets.find_one(
                {"user_id": uid, "name": name},
                sort=[("version", DESCENDING)],
            )
            next_version = (latest["version"] + 1) if latest else 1
            dataset_version_id = f"ds-{uuid.uuid4().hex[:12]}"

            doc = {
                "user_id": uid,
                "dataset_version_id": dataset_version_id,
                "name": name,
                "version": next_version,
                "generator_type": generator_type,
                "n_samples": n_samples,
                "n_features": n_features,
                "n_classes": n_classes,
                "noise": noise,
                "seed": seed,
                "split_ratio": split_ratio,
                "split_seed": split_seed,
                "split_config": {
                    **split_config,
                    "test_split": split_ratio,
                    "split_seed": split_seed,
                    "train_indices": train_indices,
                    "test_indices": test_indices,
                },
                "preprocessing": preprocessing,
                "preprocessing_config": preprocessing_config,
                "dataset_hash": dataset_hash,
                "X_train": X_train,
                "y_train": y_train,
                "X_test": X_test,
                "y_test": y_test,
                "train_indices": train_indices,
                "test_indices": test_indices,
                "feature_names": feature_names,
                "class_labels": class_labels,
                "class_names": class_names,
                "source_type": source_type,
                "source_meta": source_meta or {},
                "summary_stats": kwargs.get("summary_stats"),
                "quantum_specs": kwargs.get("quantum_specs"),
                "explained_variance_ratio": kwargs.get("explained_variance_ratio"),
                "raw_preview": kwargs.get("raw_preview"),
                "class_distribution": kwargs.get("class_distribution"),
                "parent_version_id": kwargs.get("parent_version_id"),
                "created_at": now,
            }
            self._db.qml_datasets.insert_one(doc)
            return self._doc_to_dataset(doc, include_arrays=True, user_id=uid)

    def list_dataset_versions(self, name: Optional[str] = None, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        query: Dict[str, Any] = {"user_id": uid}
        if name:
            query["name"] = name
        docs = list(self._db.qml_datasets.find(query).sort("created_at", DESCENDING))
        return [self._doc_to_dataset(d, include_arrays=False, user_id=uid) for d in docs]

    def get_dataset_version(
        self, dataset_version_id: str, include_arrays: bool = True, user_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_datasets.find_one({"user_id": uid, "dataset_version_id": dataset_version_id})
        if not doc:
            return None
        return self._doc_to_dataset(doc, include_arrays=include_arrays, user_id=uid)

    def _doc_to_dataset(self, doc: Dict[str, Any], include_arrays: bool, user_id: str) -> Dict[str, Any]:
        run_count = self._db.qml_runs.count_documents(
            {"user_id": user_id, "dataset_version_id": doc["dataset_version_id"]}
        )
        train_X = doc.get("X_train", [])
        train_y = doc.get("y_train", [])
        test_X = doc.get("X_test", [])
        test_y = doc.get("y_test", [])
        train_indices = doc.get("train_indices", [])
        test_indices = doc.get("test_indices", [])
        preprocessing_config = doc.get("preprocessing_config") or doc.get("preprocessing", {})
        stored_split = doc.get("split_config") or {}
        out: Dict[str, Any] = {
            "dataset_version_id": doc["dataset_version_id"],
            "dataset_id": doc["dataset_version_id"],
            "user_id": doc["user_id"],
            "name": doc["name"],
            "version": doc["version"],
            "generator_type": doc["generator_type"],
            "data_hash": doc["dataset_hash"],
            "dataset_hash": doc["dataset_hash"],
            "n_samples": doc["n_samples"],
            "n_features": doc["n_features"],
            "n_classes": doc["n_classes"],
            "noise": doc["noise"],
            "seed": doc.get("seed"),
            "split_ratio": doc["split_ratio"],
            "split_seed": doc["split_seed"],
            "split_config": {
                **stored_split,
                "test_split": stored_split.get("test_split", doc["split_ratio"]),
                "split_seed": stored_split.get("split_seed", doc["split_seed"]),
                "stratify": stored_split.get("stratify", True),
                "train_indices": train_indices,
                "test_indices": test_indices,
            },
            "preprocessing": preprocessing_config,
            "preprocessing_config": preprocessing_config,
            "feature_names": doc.get("feature_names", []),
            "class_labels": doc.get("class_labels", doc.get("class_names", [])),
            "class_names": doc.get("class_names", []),
            "source_type": doc.get("source_type", "generated"),
            "source_meta": doc.get("source_meta", {}),
            "created_at": doc["created_at"],
            "run_count": run_count,
            "train_count": len(train_indices),
            "test_count": len(test_indices),
            "summary_stats": doc.get("summary_stats"),
            "quantum_specs": doc.get("quantum_specs"),
            "explained_variance_ratio": doc.get("explained_variance_ratio"),
            "raw_preview": doc.get("raw_preview"),
            "class_distribution": doc.get("class_distribution"),
            "parent_version_id": doc.get("parent_version_id"),
        }
        if include_arrays:
            out["X"] = doc.get("X") or self._restore_dataset_order(
                train_X, test_X, train_indices, test_indices, doc["n_samples"]
            )
            out["y"] = doc.get("y") or self._restore_dataset_order(
                train_y, test_y, train_indices, test_indices, doc["n_samples"]
            )
            out["train_X"] = train_X
            out["train_y"] = train_y
            out["test_X"] = test_X
            out["test_y"] = test_y
            out["X_train"] = train_X
            out["y_train"] = train_y
            out["X_test"] = test_X
            out["y_test"] = test_y
            out["train_indices"] = train_indices
            out["test_indices"] = test_indices
        return out

    # =====================================================================
    # Experiment Runs, Metrics, Logs & Reproducibility Manifests
    # =====================================================================

    def save_run(self, run_data: Dict[str, Any], user_id: Optional[str] = None) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        run_id = run_data.get("run_id") or f"run-{uuid.uuid4().hex[:12]}"
        model_type = run_data.get("model_type") or run_data.get("model_name", "vqc")
        model_name = run_data.get("model_name") or model_type
        name = run_data.get("name") or run_data.get("experiment_name", "QML Experiment")
        doc = {
            "user_id": uid,
            "id": run_id,
            "run_id": run_id,
            "name": name,
            "experiment_name": run_data.get("experiment_name") or name,
            "research_question": run_data.get("research_question", ""),
            "hypothesis": run_data.get("hypothesis", ""),
            "dataset_version_id": run_data.get("dataset_version_id"),
            "dataset_id": run_data.get("dataset_id") or run_data.get("dataset_version_id"),
            "dataset_name": run_data.get("dataset_name", ""),
            "split_seed": run_data.get("split_seed"),
            "model_type": model_type,
            "model_name": model_name,
            "model_family": run_data.get("model_family", "qml"),
            "framework": run_data.get("framework")
            or (run_data.get("model_inspection") or {}).get("framework"),
            "status": run_data.get("status", "completed"),
            "config": run_data.get("config", {}),
            "metrics": run_data.get("metrics", {}),
            "history": run_data.get("history") or run_data.get("training_history", []),
            "training_history": run_data.get("training_history") or run_data.get("history", []),
            "logs": run_data.get("logs", []),
            "model_inspection": run_data.get("model_inspection"),
            "manifest": run_data.get("manifest", {}),
            "snapshots": run_data.get("snapshots", []),
            "lineage": run_data.get("lineage", {}),
            "rerun_of_run_id": run_data.get("rerun_of_run_id"),
            "execution_job_id": run_data.get("execution_job_id"),
            "seed": run_data.get("seed"),
            "duration_ms": float(run_data.get("duration_ms", 0.0)),
            "created_at": float(run_data.get("created_at", now)),
            "started_at": run_data.get("started_at"),
            "completed_at": run_data.get("completed_at"),
            "updated_at": now,
        }
        self._db.qml_runs.replace_one({"user_id": uid, "run_id": run_id}, doc, upsert=True)
        return self._normalize_run(doc) or doc

    def get_run(self, run_id: str, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_runs.find_one({"user_id": uid, "run_id": run_id})
        return self._normalize_run(doc)

    def list_runs(
        self,
        limit: int = 50,
        offset: int = 0,
        dataset_version_id: Optional[str] = None,
        experiment_name: Optional[str] = None,
        user_id: Optional[str] = None,
        model_family: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        query: Dict[str, Any] = {"user_id": uid}
        if dataset_version_id:
            query["dataset_version_id"] = dataset_version_id
        if experiment_name:
            query["experiment_name"] = experiment_name
        if model_family:
            query["model_family"] = model_family
        docs = list(
            self._db.qml_runs.find(query)
            .sort("created_at", DESCENDING)
            .skip(offset)
            .limit(limit)
        )
        return [run for d in docs if (run := self._normalize_run(d)) is not None]

    def count_runs(self, user_id: Optional[str] = None) -> int:
        uid = self._uid(user_id)
        return self._db.qml_runs.count_documents({"user_id": uid})

    # =====================================================================
    # Asynchronous Quantum Execution Jobs
    # =====================================================================

    def create_execution_job(self, job_data: Dict[str, Any], user_id: Optional[str] = None) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        job_id = job_data.get("job_id") or f"qjob-{uuid.uuid4().hex[:12]}"
        doc = {
            **job_data,
            "user_id": uid,
            "job_id": job_id,
            "run_id": job_data.get("run_id"),
            "provider": job_data.get("provider", "local_aer"),
            "backend_name": job_data.get("backend_name", "aer_simulator"),
            "status": job_data.get("status", "QUEUED"),
            "shots": int(job_data.get("shots", 1024)),
            "circuit_qasm": job_data.get("circuit_qasm", ""),
            "circuit_stats": job_data.get("circuit_stats", job_data.get("circuit_metadata", {})),
            "circuit_metadata": job_data.get("circuit_metadata", job_data.get("circuit_stats", {})),
            "compatibility": job_data.get("compatibility", {}),
            "transpiled_stats": job_data.get("transpiled_stats", {}),
            "provider_job_id": job_data.get("provider_job_id"),
            "logs": job_data.get("logs", []),
            "result": job_data.get("result", {}),
            "cancel_requested": job_data.get("cancel_requested", False),
            "error_code": job_data.get("error_code"),
            "error_message": job_data.get("error_message"),
            "created_at": now,
            "started_at": job_data.get("started_at"),
            "completed_at": job_data.get("completed_at"),
            "updated_at": now,
        }
        self._db.qml_quantum_jobs.insert_one(doc)
        return self._clean(doc) or doc

    def update_execution_job(
        self,
        job_id: str,
        status: Optional[str] = None,
        provider_job_id: Optional[str] = None,
        transpiled_stats: Optional[Dict[str, Any]] = None,
        logs_append: Optional[List[Any]] = None,
        append_log: Optional[Dict[str, Any]] = None,
        cancel_requested: Optional[bool] = None,
        cancelled_at: Optional[float] = None,
        result: Optional[Dict[str, Any]] = None,
        error_code: Optional[str] = None,
        error_message: Optional[str] = None,
        started_at: Optional[float] = None,
        completed_at: Optional[float] = None,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        with self._lock:
            existing = self._db.qml_quantum_jobs.find_one({"user_id": uid, "job_id": job_id})
            if not existing:
                return None

            updates: Dict[str, Any] = {"updated_at": time.time()}
            if status is not None:
                updates["status"] = status
            if provider_job_id is not None:
                updates["provider_job_id"] = provider_job_id
            if transpiled_stats is not None:
                updates["transpiled_stats"] = transpiled_stats
            new_logs = list(logs_append or [])
            if append_log is not None:
                new_logs.append(append_log)
            if new_logs:
                merged_logs = list(existing.get("logs", [])) + new_logs
                updates["logs"] = merged_logs
            if cancel_requested is not None:
                updates["cancel_requested"] = cancel_requested
            if cancelled_at is not None:
                updates["cancelled_at"] = cancelled_at
            if result is not None:
                updates["result"] = result
            if error_code is not None:
                updates["error_code"] = error_code
            if error_message is not None:
                updates["error_message"] = error_message
            if started_at is not None:
                updates["started_at"] = started_at
            if completed_at is not None:
                updates["completed_at"] = completed_at

            self._db.qml_quantum_jobs.update_one(
                {"user_id": uid, "job_id": job_id},
                {"$set": updates},
            )
            updated = self._db.qml_quantum_jobs.find_one({"user_id": uid, "job_id": job_id})
            return self._clean(updated)

    def get_execution_job(self, job_id: str, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_quantum_jobs.find_one({"user_id": uid, "job_id": job_id})
        return self._clean(doc)

    def list_execution_jobs(self, limit: int = 50, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        docs = list(self._db.qml_quantum_jobs.find({"user_id": uid}).sort("created_at", DESCENDING).limit(limit))
        return [self._clean(d) for d in docs if d]

    def list_pending_jobs(self, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        docs = list(
            self._db.qml_quantum_jobs.find(
                {"user_id": uid, "status": {"$in": ["queued", "running", "QUEUED", "RUNNING", "VALIDATING"]}}
            ).sort("created_at", ASCENDING)
        )
        return [self._clean(d) for d in docs if d]

    def list_pending_jobs_for_worker(self) -> List[Dict[str, Any]]:
        docs = list(
            self._db.qml_quantum_jobs.find(
                {"status": {"$in": ["queued", "QUEUED"]}}
            ).sort("created_at", ASCENDING)
        )
        return [self._clean(d) for d in docs if d]

    # =====================================================================
    # Encrypted Provider Credentials (User-Wise)
    # =====================================================================

    def save_credentials(
        self,
        provider: str,
        api_token: str,
        channel: str = "ibm_quantum",
        instance: str = "",
        extra: Optional[Dict[str, Any]] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        encrypted = encrypt_secret(api_token)
        masked = mask_token(api_token)
        doc = {
            "user_id": uid,
            "provider": provider,
            "channel": channel,
            "instance": instance,
            "encrypted_token": encrypted,
            "masked_token": masked,
            "extra": extra or {},
            "created_at": now,
            "updated_at": now,
        }
        self._db.qml_credentials.replace_one({"user_id": uid, "provider": provider}, doc, upsert=True)
        return {
            "provider": provider,
            "user_id": uid,
            "channel": channel,
            "instance": instance,
            "masked_token": masked,
            "configured": True,
            "updated_at": now,
        }

    def get_credentials_masked(self, provider: str, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_credentials.find_one({"user_id": uid, "provider": provider})
        if not doc:
            return None
        return {
            "provider": doc["provider"],
            "user_id": doc["user_id"],
            "channel": doc.get("channel", ""),
            "instance": doc.get("instance", ""),
            "masked_token": doc.get("masked_token", ""),
            "extra": doc.get("extra", {}),
            "configured": bool(doc.get("encrypted_token")),
            "updated_at": doc["updated_at"],
        }

    def get_decrypted_token(self, provider: str, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_credentials.find_one({"user_id": uid, "provider": provider})
        if not doc:
            return None
        return {
            "provider": doc["provider"],
            "user_id": doc["user_id"],
            "channel": doc.get("channel", ""),
            "instance": doc.get("instance", ""),
            "api_token": decrypt_secret(doc.get("encrypted_token", "")),
            "extra": doc.get("extra", {}),
        }

    def delete_credentials(self, provider: str, user_id: Optional[str] = None) -> bool:
        uid = self._uid(user_id)
        res = self._db.qml_credentials.delete_one({"user_id": uid, "provider": provider})
        return res.deleted_count > 0

    # =====================================================================
    # Hyperparameter Tuning Studies & Trials
    # =====================================================================

    def save_tuning_study(
        self, study: Dict[str, Any], trials: List[Dict[str, Any]], user_id: Optional[str] = None
    ) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        study_id = study.get("study_id") or f"study-{uuid.uuid4().hex[:10]}"
        budget = study.get("budget") if isinstance(study.get("budget"), dict) else {}
        name = study.get("name") or study.get("study_name") or "QML Tuning Study"
        study_doc = {
            **study,
            "user_id": uid,
            "study_id": study_id,
            "name": name,
            "study_name": study.get("study_name") or name,
            "search_strategy": study.get("search_strategy") or study.get("sampler", "random"),
            "metric_name": study.get("metric_name", "val_accuracy"),
            "direction": study.get("direction", "maximize"),
            "n_trials": int(study.get("n_trials", budget.get("trials_executed", len(trials)))),
            "best_trial_id": study.get("best_trial_id") or study.get("best_screened_trial_id"),
            "best_value": study.get("best_value"),
            "best_params": study.get("best_params", {}),
            "best_run_id": study.get("best_run_id"),
            "search_space": study.get("search_space", {}),
            "status": study.get("status", "completed"),
            "duration_ms": float(study.get("duration_ms", 0.0)),
            "created_at": float(study.get("created_at", now)),
        }
        self._db.qml_tuning_studies.replace_one({"user_id": uid, "study_id": study_id}, study_doc, upsert=True)
        self._db.qml_tuning_trials.delete_many({"user_id": uid, "study_id": study_id})
        if trials:
            trial_docs = []
            for t in trials:
                trial_id = t.get("trial_id") or f"trial-{uuid.uuid4().hex[:10]}"
                trial_doc = {
                    **t,
                    "user_id": uid,
                    "trial_id": trial_id,
                    "study_id": study_id,
                    "trial_number": int(t.get("trial_number", 0)),
                    "params": t.get("params", {}),
                    "objective_value": t.get("objective_value"),
                    "metrics": t.get("metrics", {}),
                    "run_id": t.get("run_id"),
                    "status": t.get("status", "completed"),
                    "duration_ms": float(t.get("duration_ms", 0.0)),
                    "created_at": float(t.get("created_at", now)),
                }
                trial_doc.pop("_id", None)
                trial_docs.append(trial_doc)
            self._db.qml_tuning_trials.insert_many(trial_docs)
        return self.get_tuning_study(study_id, user_id=uid) or study

    def get_tuning_study(self, study_id: str, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_tuning_studies.find_one({"user_id": uid, "study_id": study_id})
        if not doc:
            return None
        trials = list(
            self._db.qml_tuning_trials.find({"user_id": uid, "study_id": study_id}).sort("trial_number", ASCENDING)
        )
        out = self._clean(doc) or {}
        is_legacy = not all(
            key in out
            for key in (
                "dataset_version_id",
                "objectives",
                "budget",
                "sampler",
                "pareto_trial_ids",
                "best_screened_trial_id",
            )
        )
        out.setdefault("name", out.get("study_name") or "QML Tuning Study")
        out.setdefault("dataset_version_id", "")
        out.setdefault("search_space", {})
        out.setdefault("objectives", [])
        out.setdefault("budget", {})
        out.setdefault("sampler", out.get("search_strategy") or "legacy")
        out.setdefault("pareto_trial_ids", [])
        out.setdefault("best_screened_trial_id", None)
        out["is_legacy"] = is_legacy
        out["trials"] = [] if is_legacy else [self._clean(t) for t in trials if t]
        return out

    def list_tuning_studies(self, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        docs = list(self._db.qml_tuning_studies.find({"user_id": uid}).sort("created_at", DESCENDING))
        studies = []
        for doc in docs:
            study_id = doc.get("study_id")
            study = self.get_tuning_study(study_id, user_id=uid) if study_id else None
            if study:
                studies.append(study)
        return studies

    # =====================================================================
    # Workflow DAG Definitions, Step Cache & Runs
    # =====================================================================

    def save_workflow(self, wf: Dict[str, Any], user_id: Optional[str] = None) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        wf_id = wf.get("workflow_id") or f"wf-{uuid.uuid4().hex[:10]}"
        doc = {
            "user_id": uid,
            "workflow_id": wf_id,
            "name": wf.get("name", "QML Workflow"),
            "description": wf.get("description", ""),
            "steps": wf.get("steps", []),
            "created_at": float(wf.get("created_at", now)),
            "updated_at": now,
        }
        self._db.qml_workflows.replace_one({"user_id": uid, "workflow_id": wf_id}, doc, upsert=True)
        return self._clean(doc) or doc

    def get_workflow(self, workflow_id: str, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_workflows.find_one({"user_id": uid, "workflow_id": workflow_id})
        return self._clean(doc)

    def list_workflows(self, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        docs = list(self._db.qml_workflows.find({"user_id": uid}).sort("updated_at", DESCENDING))
        return [self._clean(d) for d in docs if d]

    def get_workflow_step_cache(self, cache_key: str, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_workflow_step_cache.find_one({"user_id": uid, "cache_key": cache_key})
        return self._clean(doc)

    def put_workflow_step_cache(
        self,
        cache_key: str,
        step_type: str,
        output: Dict[str, Any],
        run_id: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> None:
        uid = self._uid(user_id)
        doc = {
            "user_id": uid,
            "cache_key": cache_key,
            "step_type": step_type,
            "output": output,
            "run_id": run_id,
            "created_at": time.time(),
        }
        self._db.qml_workflow_step_cache.replace_one({"user_id": uid, "cache_key": cache_key}, doc, upsert=True)

    def save_workflow_run(self, wf_run: Dict[str, Any], user_id: Optional[str] = None) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        wf_run_id = wf_run.get("wf_run_id") or wf_run.get("workflow_run_id") or f"wfrun-{uuid.uuid4().hex[:10]}"
        doc = {
            **wf_run,
            "user_id": uid,
            "wf_run_id": wf_run_id,
            "workflow_run_id": wf_run_id,
            "workflow_id": wf_run["workflow_id"],
            "workflow_name": wf_run.get("workflow_name", "QML Workflow"),
            "dataset_version_id": wf_run.get("dataset_version_id"),
            "config_overrides": wf_run.get("config_overrides", {}),
            "status": wf_run.get("status", "completed"),
            "step_states": wf_run.get("step_states", {}),
            "step_results": wf_run.get("step_results", []),
            "logs": wf_run.get("logs", []),
            "duration_ms": float(wf_run.get("duration_ms", 0.0)),
            "created_at": float(wf_run.get("created_at", now)),
            "completed_at": wf_run.get("completed_at"),
        }
        doc.pop("_id", None)
        self._db.qml_workflow_runs.replace_one({"user_id": uid, "workflow_run_id": wf_run_id}, doc, upsert=True)
        return self._clean(doc) or doc

    def _normalize_workflow_run(
        self, doc: Optional[Dict[str, Any]], user_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        run = self._clean(doc)
        if run is None:
            return None
        wf_run_id = run.get("wf_run_id") or run.get("workflow_run_id")
        if wf_run_id:
            run["wf_run_id"] = wf_run_id
            run["workflow_run_id"] = wf_run_id
        if not run.get("workflow_name") and run.get("workflow_id"):
            workflow = self.get_workflow(run["workflow_id"], user_id=user_id)
            run["workflow_name"] = workflow.get("name", "QML Workflow") if workflow else "QML Workflow"
        run.setdefault("dataset_version_id", None)
        run.setdefault("config_overrides", {})
        run.setdefault("step_states", {})
        run.setdefault("duration_ms", 0.0)
        return run

    def get_workflow_run(self, wf_run_id: str, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_workflow_runs.find_one({"user_id": uid, "workflow_run_id": wf_run_id})
        return self._normalize_workflow_run(doc, user_id=uid)

    def list_workflow_runs(
        self, workflow_id: Optional[str] = None, user_id: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        query: Dict[str, Any] = {"user_id": uid}
        if workflow_id:
            query["workflow_id"] = workflow_id
        docs = list(self._db.qml_workflow_runs.find(query).sort("created_at", DESCENDING))
        return [run for d in docs if (run := self._normalize_workflow_run(d, user_id=uid))]

    # =====================================================================
    # Model Registry & Inference Logging
    # =====================================================================

    def register_model_version(
        self,
        model_name: str,
        run_id: Optional[str] = None,
        dataset_version_id: Optional[str] = None,
        model_type: Optional[str] = None,
        stage: str = "staging",
        metrics: Optional[Dict[str, Any]] = None,
        artifact: Optional[Dict[str, Any]] = None,
        input_schema: Optional[Dict[str, Any]] = None,
        user_id: Optional[str] = None,
        *,
        model_family: Optional[str] = None,
        framework: str = "qiskit",
        manifest_hash: Optional[str] = None,
        inspection: Optional[Dict[str, Any]] = None,
        description: str = "",
    ) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        resolved_family = model_family or model_type or "qml"
        resolved_artifact = artifact or {}
        resolved_inspection = inspection or resolved_artifact.get("inspection") or {}
        with self._lock:
            latest = self._db.qml_model_registry.find_one(
                {"user_id": uid, "model_name": model_name},
                sort=[("version", DESCENDING)],
            )
            next_v = (latest.get("version", 0) + 1) if latest else 1
            model_id = latest.get("model_id") if latest else None
            model_id = model_id or f"model-{uuid.uuid4().hex[:10]}"
            mv_id = f"mv-{uuid.uuid4().hex[:10]}"
            doc = {
                "user_id": uid,
                "model_version_id": mv_id,
                "model_id": model_id,
                "model_name": model_name,
                "version": next_v,
                "run_id": run_id,
                "dataset_version_id": dataset_version_id,
                "model_family": resolved_family,
                "framework": framework,
                "manifest_hash": manifest_hash,
                "inspection": resolved_inspection,
                "description": description,
                "model_type": model_type or resolved_family,
                "stage": stage,
                "metrics": metrics or {},
                "artifact": resolved_artifact,
                "input_schema": input_schema or {},
                "created_at": now,
                "updated_at": now,
            }
            self._db.qml_model_registry.insert_one(doc)
        return self.get_model_version(mv_id, include_artifact=True, user_id=uid) or doc

    def update_model_stage(
        self, model_version_id: str, stage: str, user_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        self._db.qml_model_registry.update_one(
            {"user_id": uid, "model_version_id": model_version_id},
            {"$set": {"stage": stage, "updated_at": time.time()}},
        )
        return self.get_model_version(model_version_id, include_artifact=False, user_id=uid)

    def _normalize_model_version(
        self,
        doc: Optional[Dict[str, Any]],
        include_artifact: bool = True,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        model = self._clean(doc)
        if model is None:
            return None
        uid = self._uid(user_id)
        artifact = model.get("artifact") if isinstance(model.get("artifact"), dict) else {}
        model["model_family"] = model.get("model_family") or model.get("model_type") or "qml"
        model["framework"] = model.get("framework") or artifact.get("framework") or "qiskit"
        model["inspection"] = model.get("inspection") or artifact.get("inspection") or {}

        input_schema = model.get("input_schema")
        if not isinstance(input_schema, dict) or not input_schema.get("n_features"):
            dataset_id = model.get("dataset_version_id")
            dataset = self.get_dataset_version(dataset_id, include_arrays=False, user_id=uid) if dataset_id else None
            if dataset:
                model["input_schema"] = {
                    **(input_schema if isinstance(input_schema, dict) else {}),
                    "n_features": dataset.get("n_features"),
                    "feature_names": dataset.get("feature_names") or [],
                }
        if not include_artifact:
            model.pop("artifact", None)
        return model

    def get_model_version(
        self, model_version_id: str, include_artifact: bool = True, user_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_model_registry.find_one({"user_id": uid, "model_version_id": model_version_id})
        return self._normalize_model_version(doc, include_artifact=include_artifact, user_id=uid)

    def list_model_versions(
        self, model_name: Optional[str] = None, user_id: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        query: Dict[str, Any] = {"user_id": uid}
        if model_name:
            query["model_name"] = model_name
        docs = list(self._db.qml_model_registry.find(query).sort("created_at", DESCENDING))
        results = []
        for d in docs:
            model = self._normalize_model_version(d, include_artifact=False, user_id=uid)
            if model:
                results.append(model)
        return results

    def save_inference_log(self, log_data: Dict[str, Any], user_id: Optional[str] = None) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        inf_id = log_data.get("inference_id") or f"inf-{uuid.uuid4().hex[:10]}"
        version_value = log_data.get("version")
        if version_value is None:
            version_value = log_data.get("model_version")
        if version_value is None:
            raise ValueError("An inference log requires a model version.")
        inputs = log_data.get("inputs") or []
        version = int(version_value)
        doc = {
            **log_data,
            "user_id": uid,
            "inference_id": inf_id,
            "model_version_id": log_data["model_version_id"],
            "model_name": log_data["model_name"],
            "version": version,
            "model_version": version,
            "execution_mode": log_data.get("execution_mode", "sync_local"),
            "execution_job_id": log_data.get("execution_job_id"),
            "batch_size": int(log_data.get("batch_size", len(inputs))),
            "inputs": inputs,
            "predictions": log_data.get("predictions", []),
            "probabilities": log_data.get("probabilities", []),
            "latency_ms": float(log_data.get("latency_ms", 0.0)),
            "status": log_data.get("status", "COMPLETED"),
            "error_message": log_data.get("error_message"),
            "created_at": float(log_data.get("created_at", now)),
        }
        doc.pop("_id", None)
        self._db.qml_inference_logs.insert_one(doc)
        return self._clean(doc) or doc

    def _normalize_inference_log(self, doc: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        log = self._clean(doc)
        if log is None:
            return None
        version = log.get("version")
        if version is None:
            version = log.get("model_version")
        if version is not None:
            log["version"] = int(version)
            log["model_version"] = int(version)
        log.setdefault("execution_mode", "sync_local")
        log.setdefault("execution_job_id", None)
        log.setdefault("batch_size", len(log.get("inputs") or []))
        log.setdefault("inputs", [])
        log.setdefault("predictions", [])
        log.setdefault("probabilities", [])
        log.setdefault("status", "COMPLETED")
        log.setdefault("error_message", None)
        return log

    def get_inference_log(self, inference_id: str, user_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        doc = self._db.qml_inference_logs.find_one({"user_id": uid, "inference_id": inference_id})
        return self._normalize_inference_log(doc)

    def list_inference_logs(
        self, model_version_id: Optional[str] = None, limit: int = 50, user_id: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        query: Dict[str, Any] = {"user_id": uid}
        if model_version_id:
            query["model_version_id"] = model_version_id
        docs = list(self._db.qml_inference_logs.find(query).sort("created_at", DESCENDING).limit(limit))
        return [log for d in docs if (log := self._normalize_inference_log(d))]

    # =====================================================================
    # Platform Ops: Audit Logs, Users, Projects, Quotas & Backups
    # =====================================================================

    def record_audit(
        self,
        actor: str,
        action: str,
        resource_type: str,
        resource_id: str,
        details: Optional[Dict[str, Any]] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        uid = self._uid(user_id)
        now = time.time()
        audit_id = f"aud-{uuid.uuid4().hex[:10]}"
        doc = {
            "user_id": uid,
            "audit_id": audit_id,
            "actor": actor,
            "action": action,
            "resource_type": resource_type,
            "resource_id": resource_id,
            "details": details or {},
            "created_at": now,
        }
        self._db.qml_audit_log.insert_one(doc)
        return self._clean(doc) or doc

    def list_audit_log(self, limit: int = 100, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        docs = list(self._db.qml_audit_log.find({"user_id": uid}).sort("created_at", DESCENDING).limit(limit))
        logs = []
        for doc in docs:
            cleaned = self._clean(doc)
            if not cleaned:
                continue
            detail = cleaned.get("detail", cleaned.get("details", {})) or {}
            cleaned.update(
                {
                    "actor_user_id": cleaned.get("actor_user_id") or cleaned.get("actor"),
                    "project_id": cleaned.get("project_id") or (detail.get("project_id") if isinstance(detail, dict) else None),
                    "entity_type": cleaned.get("entity_type") or cleaned.get("resource_type"),
                    "entity_id": cleaned.get("entity_id") or cleaned.get("resource_id"),
                    "detail": detail,
                }
            )
            logs.append(cleaned)
        return logs

    def list_users(self) -> List[Dict[str, Any]]:
        docs = list(self._db.qml_users.find().sort("created_at", ASCENDING))
        return [self._clean(d) for d in docs if d]

    def create_user(self, email: str, display_name: str, global_role: str = "editor") -> Dict[str, Any]:
        now = time.time()
        user_id = f"usr-{uuid.uuid4().hex[:8]}"
        doc = {
            "user_id": user_id,
            "email": email,
            "display_name": display_name,
            "global_role": global_role,
            "created_at": now,
        }
        self._db.qml_users.insert_one(doc)
        return self._clean(doc) or doc

    def list_projects(self, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        docs = list(self._db.qml_projects.find({"user_id": uid}).sort("created_at", ASCENDING))
        out = []
        for d in docs:
            cleaned = self._clean(d)
            if cleaned:
                members = list(self._db.qml_project_members.find({"project_id": cleaned["project_id"]}))
                normalized_members = []
                for member in members:
                    normalized = self._clean(member)
                    if not normalized:
                        continue
                    if normalized.get("role") == "admin":
                        normalized["role"] = "owner"
                    user = self._db.qml_users.find_one({"user_id": normalized.get("user_id")}) or {}
                    normalized["email"] = user.get("email")
                    normalized["display_name"] = user.get("display_name")
                    normalized_members.append(normalized)
                cleaned["members"] = normalized_members
                usage = cleaned.get("usage") if isinstance(cleaned.get("usage"), dict) else {}
                cleaned["usage"] = {
                    "runs_used": usage.get("runs_used", 0),
                    "shots_used": usage.get("shots_used", 0),
                    "active_jobs": usage.get("active_jobs", 0),
                    "storage_mb": usage.get("storage_mb", 0),
                }
                out.append(cleaned)
        return out

    def create_project(
        self,
        name: str,
        description: str = "",
        owner_id: Optional[str] = None,
        max_runs: int = 500,
        max_shots: int = 1000000,
        max_concurrent_jobs: int = 4,
        max_storage_mb: int = 2048,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        uid = self._uid(user_id or owner_id)
        name = (name or "").strip()
        if not name:
            raise ValueError("Project name cannot be empty.")
        now = time.time()
        pid = f"prj-{uuid.uuid4().hex[:8]}"
        doc = {
            "user_id": uid,
            "project_id": pid,
            "name": name,
            "description": description,
            "owner_id": uid,
            "max_runs": max_runs,
            "max_shots": max_shots,
            "max_concurrent_jobs": max_concurrent_jobs,
            "max_storage_mb": max_storage_mb,
            "created_at": now,
        }
        self._db.qml_projects.insert_one(doc)
        self._db.qml_project_members.replace_one(
            {"project_id": pid, "user_id": uid},
            {"project_id": pid, "user_id": uid, "role": "owner", "added_at": now},
            upsert=True,
        )
        self.record_audit(uid, "project.created", "project", pid, {"name": name}, user_id=uid)
        cleaned = self._clean(doc) or doc
        cleaned["members"] = [{"project_id": pid, "user_id": uid, "role": "owner", "added_at": now}]
        cleaned["usage"] = {"runs_used": 0, "shots_used": 0, "active_jobs": 0, "storage_mb": 0}
        return cleaned

    def update_project_quotas(
        self,
        project_id: str,
        max_runs: int,
        max_shots: int,
        max_concurrent_jobs: int,
        max_storage_mb: int,
        actor: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        uid = self._uid(user_id)
        res = self._db.qml_projects.update_one(
            {"user_id": uid, "project_id": project_id},
            {
                "$set": {
                    "max_runs": max_runs,
                    "max_shots": max_shots,
                    "max_concurrent_jobs": max_concurrent_jobs,
                    "max_storage_mb": max_storage_mb,
                }
            },
        )
        if res.matched_count == 0:
            return None
        self.record_audit(
            actor or uid,
            "project.quotas_updated",
            "project",
            project_id,
            {"max_runs": max_runs, "max_shots": max_shots},
            user_id=uid,
        )
        doc = self._db.qml_projects.find_one({"user_id": uid, "project_id": project_id})
        return self._clean(doc)

    def set_project_member_role(
        self,
        project_id: str,
        member_user_id: str,
        role: str,
        actor: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        uid = self._uid(user_id)
        if role not in {"owner", "editor", "viewer"}:
            raise ValueError("Role must be owner, editor, or viewer.")
        project = self._db.qml_projects.find_one({"user_id": uid, "project_id": project_id})
        if not project:
            raise ValueError("Project not found.")
        existing_member = self._db.qml_project_members.find_one(
            {"project_id": project_id, "user_id": member_user_id}
        )
        if role != "owner" and existing_member and existing_member.get("role") in {"owner", "admin"}:
            members = list(self._db.qml_project_members.find({"project_id": project_id}))
            if sum(1 for member in members if member.get("role") in {"owner", "admin"}) <= 1:
                raise ValueError("A project must retain at least one owner.")
        now = time.time()
        self._db.qml_project_members.replace_one(
            {"project_id": project_id, "user_id": member_user_id},
            {"project_id": project_id, "user_id": member_user_id, "role": role, "added_at": now},
            upsert=True,
        )
        self.record_audit(
            actor or uid,
            "project.member_role_updated",
            "project",
            project_id,
            {"target_user_id": member_user_id, "role": role},
            user_id=uid,
        )
        return {"project_id": project_id, "user_id": member_user_id, "role": role, "added_at": now}

    def check_permission(self, project_id: str, user_id: str, required_role: str = "editor") -> bool:
        hierarchy = {"viewer": 1, "editor": 2, "owner": 3, "admin": 3}
        req_lvl = hierarchy.get(required_role, 2)
        member = self._db.qml_project_members.find_one({"project_id": project_id, "user_id": user_id})
        if member and hierarchy.get(member.get("role", ""), 0) >= req_lvl:
            return True
        usr = self._db.qml_users.find_one({"user_id": user_id})
        if usr and usr.get("global_role") in {"owner", "admin"}:
            return True
        return False

    def get_storage_and_migration_status(self, user_id: Optional[str] = None) -> Dict[str, Any]:
        uid = self._uid(user_id)
        db_stats = self._db.command("dbStats")
        size_bytes = int(
            db_stats.get("totalSize")
            or (db_stats.get("storageSize", 0) + db_stats.get("indexSize", 0))
            or db_stats.get("dataSize", 0)
        )
        counts = {
            "dataset_versions": self._db.qml_datasets.count_documents({"user_id": uid}),
            "experiment_runs": self._db.qml_runs.count_documents({"user_id": uid}),
            "quantum_jobs": self._db.qml_quantum_jobs.count_documents({"user_id": uid}),
            "tuning_studies": self._db.qml_tuning_studies.count_documents({"user_id": uid}),
            "workflows": self._db.qml_workflows.count_documents({"user_id": uid}),
            "model_versions": self._db.qml_model_registry.count_documents({"user_id": uid}),
            "inference_logs": self._db.qml_inference_logs.count_documents({"user_id": uid}),
            "audit_events": self._db.qml_audit_log.count_documents({"user_id": uid}),
            "projects": self._db.qml_projects.count_documents({"user_id": uid}),
        }
        return {
            "storage_engine": "mongodb (pymongo)",
            "db_name": self.db_name,
            "user_id": uid,
            "size_bytes": size_bytes,
            "size_mb": round(size_bytes / (1024 * 1024), 2),
            "migrations": [],
            "table_counts": counts,
        }

    def create_backup_snapshot(
        self,
        label: str = "Scheduled Platform Backup",
        created_by: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        uid = self._uid(user_id)
        creator = created_by or uid
        now = time.time()
        backup_id = f"bkp-{uuid.uuid4().hex[:10]}"
        status = self.get_storage_and_migration_status(user_id=uid)
        project_ids = [
            project["project_id"]
            for project in self._db.qml_projects.find({"user_id": uid})
            if project.get("project_id")
        ]
        backup_collections = (
            "qml_datasets",
            "qml_runs",
            "qml_quantum_jobs",
            "qml_tuning_studies",
            "qml_tuning_trials",
            "qml_workflows",
            "qml_workflow_step_cache",
            "qml_workflow_runs",
            "qml_model_registry",
            "qml_inference_logs",
            "qml_audit_log",
            "qml_users",
            "qml_projects",
            "qml_project_members",
        )
        collection_data: Dict[str, List[Dict[str, Any]]] = {}
        for collection_name in backup_collections:
            if collection_name == "qml_project_members":
                query = {"project_id": {"$in": project_ids}}
            else:
                query = {"user_id": uid}
            collection_data[collection_name] = [
                cleaned
                for document in getattr(self._db, collection_name).find(query)
                if (cleaned := self._clean(document))
            ]
        bundle = {
            "format": "qml-studio-user-backup-v1",
            "created_at": now,
            "database": self.db_name,
            "user_id": uid,
            "collections": collection_data,
        }
        bundle_json = json.dumps(bundle, indent=2, default=str)
        encoded_bundle = bundle_json.encode("utf-8")
        checksum = hashlib.sha256(encoded_bundle).hexdigest()[:16]
        table_counts = {name: len(documents) for name, documents in collection_data.items()}
        doc = {
            "user_id": uid,
            "backup_id": backup_id,
            "label": label,
            "checksum": checksum,
            "size_bytes": len(encoded_bundle),
            "table_counts": table_counts,
            "created_by": creator,
            "status": "completed",
            "metadata": status,
            "created_at": now,
        }
        self._db.qml_backups.insert_one(doc)
        self.record_audit(creator, "backup.created", "backup", backup_id, {"label": label}, user_id=uid)
        return {**(self._clean(doc) or doc), "bundle_json": bundle_json}

    def list_backups(self, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
        uid = self._uid(user_id)
        docs = list(self._db.qml_backups.find({"user_id": uid}).sort("created_at", DESCENDING).limit(20))
        backups = []
        for doc in docs:
            cleaned = self._clean(doc)
            if not cleaned:
                continue
            metadata = cleaned.get("metadata") or {}
            cleaned.setdefault("checksum", None)
            cleaned.setdefault("size_bytes", 0)
            cleaned.setdefault("table_counts", metadata.get("table_counts", {}))
            backups.append(cleaned)
        return backups


_global_store: Optional[StudioStore] = None
_global_store_lock = threading.Lock()


def get_store() -> StudioStore:
    """Return the singleton StudioStore instance."""
    global _global_store
    if _global_store is None:
        with _global_store_lock:
            if _global_store is None:
                _global_store = StudioStore()
    return _global_store
