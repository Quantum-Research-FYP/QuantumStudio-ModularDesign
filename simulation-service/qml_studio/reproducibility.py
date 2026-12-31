"""
Stage 2: Reproducibility, Run Manifests, Environment Metadata, and Lineage Helpers.
"""
from __future__ import annotations

import hashlib
import importlib.metadata
import os
import platform
import subprocess
import sys
import time
from typing import Any, Dict, List, Optional

from storage.studio_store import compute_sha256

SDK_VERSION = "1.0.0"
MANIFEST_SCHEMA_VERSION = "2.0.0"


def _pkg_version(dist_name: str) -> Optional[str]:
    try:
        return importlib.metadata.version(dist_name)
    except Exception:
        return None


def capture_environment_metadata() -> Dict[str, Any]:
    """Capture deterministic Python & ML/QML library environment metadata."""
    packages = {}
    for pkg in (
        "numpy",
        "scipy",
        "scikit-learn",
        "torch",
        "qiskit",
        "qiskit-aer",
        "qiskit-ibm-runtime",
        "qiskit-machine-learning",
        "pennylane",
        "fastapi",
        "pydantic",
    ):
        ver = _pkg_version(pkg)
        if ver:
            packages[pkg] = ver

    return {
        "python_version": sys.version.split()[0],
        "platform": platform.platform(),
        "machine": platform.machine(),
        "packages": packages,
    }


def capture_code_metadata(entry_point: str = "qml_studio_sdk", extra_source: Optional[str] = None) -> Dict[str, Any]:
    """Capture SDK version, git revision (if inside a git repo), and config/code hash."""
    git_commit = None
    git_dirty = None
    try:
        cwd = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        git_commit = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=cwd,
            stderr=subprocess.DEVNULL,
            timeout=1.5,
        ).decode("utf-8").strip()
    except Exception:
        git_commit = None

    code_hash = hashlib.sha256((extra_source or entry_point).encode("utf-8")).hexdigest()[:16]
    return {
        "sdk_name": "qml-studio-sdk",
        "sdk_version": SDK_VERSION,
        "entry_point": entry_point,
        "git_commit": git_commit,
        "git_dirty": git_dirty,
        "code_hash": code_hash,
    }


def build_run_manifest(
    run_id: str,
    dataset_version: Optional[Dict[str, Any]],
    model_family: str,
    model_name: str,
    framework: str,
    config: Dict[str, Any],
    parent_run_id: Optional[str] = None,
    rerun_of_run_id: Optional[str] = None,
    entry_point: str = "qml_studio_sdk",
) -> Dict[str, Any]:
    """Construct an immutable Stage 2 Run Manifest capturing data, split, preprocessing, model, and env."""
    ds_ver = dataset_version or {}
    split_cfg = ds_ver.get("split_config", {})
    prep_cfg = ds_ver.get("preprocessing_config", {})

    train_indices = split_cfg.get("train_indices", [])
    test_indices = split_cfg.get("test_indices", [])

    manifest = {
        "manifest_version": MANIFEST_SCHEMA_VERSION,
        "run_id": run_id,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "lineage": {
            "dataset_id": ds_ver.get("dataset_id"),
            "dataset_version_id": ds_ver.get("dataset_version_id"),
            "dataset_version": ds_ver.get("version"),
            "parent_dataset_version_id": ds_ver.get("parent_version_id"),
            "parent_run_id": parent_run_id,
            "rerun_of_run_id": rerun_of_run_id,
        },
        "dataset": {
            "name": ds_ver.get("name", config.get("dataset_name", "unknown")),
            "source_type": ds_ver.get("source_type", "unknown"),
            "data_hash": ds_ver.get("data_hash"),
            "n_samples": ds_ver.get("n_samples"),
            "n_features": ds_ver.get("n_features"),
            "feature_names": ds_ver.get("feature_names", []),
        },
        "split": {
            "split_seed": split_cfg.get("split_seed", config.get("random_seed", 42)),
            "test_split": split_cfg.get("test_split", 0.3),
            "stratify": split_cfg.get("stratify", True),
            "n_train": len(train_indices) if train_indices else len(ds_ver.get("X_train", [])),
            "n_test": len(test_indices) if test_indices else len(ds_ver.get("X_test", [])),
            "train_indices_hash": compute_sha256(train_indices)[:12] if train_indices else None,
            "test_indices_hash": compute_sha256(test_indices)[:12] if test_indices else None,
        },
        "preprocessing": prep_cfg,
        "model": {
            "model_family": model_family,
            "model_name": model_name,
            "framework": framework,
            "config": config,
        },
        "environment": capture_environment_metadata(),
        "code": capture_code_metadata(entry_point=entry_point, extra_source=compute_sha256(config)),
    }
    manifest["manifest_hash"] = compute_sha256(manifest)[:16]
    return manifest


def build_lineage_graph(
    run: Dict[str, Any],
    dataset_version: Optional[Dict[str, Any]],
    related_runs: Optional[List[Dict[str, Any]]] = None,
    execution_job: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Build a structured lineage graph connecting Dataset -> Version/Split -> Run -> Result/Reruns/Job."""
    nodes: List[Dict[str, Any]] = []
    edges: List[Dict[str, str]] = []

    ds_ver_id = run.get("dataset_version_id") or (dataset_version or {}).get("dataset_version_id")
    if dataset_version:
        nodes.append({
            "id": dataset_version["dataset_id"],
            "type": "dataset",
            "label": dataset_version["name"],
            "meta": {
                "source_type": dataset_version.get("source_type"),
                "n_samples": dataset_version.get("n_samples"),
                "n_features": dataset_version.get("n_features"),
            },
        })
        nodes.append({
            "id": dataset_version["dataset_version_id"],
            "type": "dataset_version",
            "label": f"v{dataset_version.get('version', 1)} ({dataset_version.get('data_hash', '')[:8]})",
            "meta": {
                "split_seed": dataset_version.get("split_config", {}).get("split_seed"),
                "test_split": dataset_version.get("split_config", {}).get("test_split"),
                "normalization": dataset_version.get("preprocessing_config", {}).get("normalization"),
            },
        })
        edges.append({"from": dataset_version["dataset_id"], "to": dataset_version["dataset_version_id"], "relation": "has_version"})
        if dataset_version.get("parent_version_id"):
            edges.append({"from": dataset_version["parent_version_id"], "to": dataset_version["dataset_version_id"], "relation": "repreprocessed_from"})

    run_node_id = run["run_id"]
    nodes.append({
        "id": run_node_id,
        "type": "run",
        "label": f"{run.get('model_name')} ({run.get('model_family')})",
        "meta": {
            "name": run.get("name"),
            "status": run.get("status"),
            "framework": run.get("framework"),
            "manifest_hash": (run.get("manifest") or {}).get("manifest_hash"),
        },
    })
    if ds_ver_id and dataset_version:
        edges.append({"from": ds_ver_id, "to": run_node_id, "relation": "trained_on_split"})

    if run.get("rerun_of_run_id"):
        edges.append({"from": run["rerun_of_run_id"], "to": run_node_id, "relation": "reproduced_from"})

    if run.get("metrics"):
        res_id = f"result-{run_node_id}"
        nodes.append({
            "id": res_id,
            "type": "result",
            "label": f"Test Acc: {run['metrics'].get('test_accuracy', '—')}%",
            "meta": run["metrics"],
        })
        edges.append({"from": run_node_id, "to": res_id, "relation": "produced_result"})

    if execution_job:
        job_id = execution_job["job_id"]
        nodes.append({
            "id": job_id,
            "type": "quantum_job",
            "label": f"{execution_job.get('backend_name')} ({execution_job.get('status')})",
            "meta": {
                "provider": execution_job.get("provider"),
                "shots": execution_job.get("shots"),
            },
        })
        edges.append({"from": run_node_id, "to": job_id, "relation": "executed_on_quantum_service"})

    sibling_reruns = []
    for other in related_runs or []:
        if other["run_id"] != run_node_id:
            if other.get("rerun_of_run_id") == run_node_id:
                sibling_reruns.append(other["run_id"])
                nodes.append({
                    "id": other["run_id"],
                    "type": "rerun",
                    "label": f"Rerun {other['run_id'][-6:]}",
                    "meta": {
                        "status": other.get("status"),
                        "test_accuracy": (other.get("metrics") or {}).get("test_accuracy"),
                    },
                })
                edges.append({"from": run_node_id, "to": other["run_id"], "relation": "reproduced_as"})

    return {
        "run_id": run_node_id,
        "dataset_version_id": ds_ver_id,
        "nodes": nodes,
        "edges": edges,
        "reproduced_children": sibling_reruns,
    }
