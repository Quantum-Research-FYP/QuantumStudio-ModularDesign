"""
Dataset Registry & Versioning Router (Stage 1 & Stage 2).
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import Any, Dict, List, Optional
import numpy as np
from sklearn.model_selection import train_test_split

from engines.dataset_generator import apply_normalization, compute_quantum_specs, compute_summary_stats
from qml_studio.client import QMLStudioClient
from storage.studio_store import get_store

router = APIRouter()


class RegisterDatasetRequest(BaseModel):
    name: str
    source_type: str = "synthetic"
    X: Optional[List[List[float]]] = None
    y: Optional[List[int]] = None
    dataset_type: str = "moons"
    n_samples: int = 120
    noise: float = 0.12
    n_features: int = 2
    normalization: str = "minmax"
    test_split: float = 0.3
    split_seed: int = 42
    stratify: bool = True
    feature_names: Optional[List[str]] = None


class RepreprocessRequest(BaseModel):
    normalization: str = "minmax"
    test_split: Optional[float] = None
    split_seed: Optional[int] = None


def _ensure_seeded_datasets() -> None:
    store = get_store()
    if not store.list_dataset_versions():
        sdk = QMLStudioClient()
        sdk.import_dataset(
            name="Moons Benchmark",
            dataset_type="moons",
            n_samples=120,
            noise=0.12,
            normalization="minmax",
            test_split=0.3,
            split_seed=42,
        )
        sdk.import_dataset(
            name="Iris Benchmark",
            dataset_type="iris",
            n_samples=100,
            noise=0.0,
            normalization="minmax",
            test_split=0.3,
            split_seed=42,
        )


@router.get("/list")
async def list_registered_datasets(name: Optional[str] = None):
    """List all registered datasets and versions."""
    _ensure_seeded_datasets()
    return get_store().list_dataset_versions(name=name)


@router.post("/register")
async def register_dataset(req: RegisterDatasetRequest):
    """Register a dataset version with preprocessing config and saved split indices/seed."""
    try:
        sdk = QMLStudioClient()
        ds = sdk.import_dataset(
            name=req.name,
            X=req.X,
            y=req.y,
            dataset_type=req.dataset_type,
            n_samples=req.n_samples,
            noise=req.noise,
            n_features=req.n_features,
            normalization=req.normalization,
            test_split=req.test_split,
            split_seed=req.split_seed,
            stratify=req.stratify,
            feature_names=req.feature_names,
        )
        return ds
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/{dataset_version_id}")
async def get_registered_dataset(dataset_version_id: str, include_arrays: bool = True):
    """Retrieve a registered dataset version with its saved train/test split indices."""
    _ensure_seeded_datasets()
    ds = get_store().get_dataset_version(dataset_version_id, include_arrays=include_arrays)
    if not ds:
        raise HTTPException(status_code=404, detail=f"Dataset version '{dataset_version_id}' not found.")
    return ds


@router.get("/{dataset_version_id}/versions")
async def list_versions_for_dataset(dataset_version_id: str):
    """List all versions sharing the same dataset name."""
    store = get_store()
    ds = store.get_dataset_version(dataset_version_id, include_arrays=False)
    if not ds:
        raise HTTPException(status_code=404, detail="Dataset not found.")
    return store.list_dataset_versions(name=ds["name"])


@router.post("/{dataset_version_id}/repreprocess")
async def repreprocess_dataset(dataset_version_id: str, req: RepreprocessRequest):
    """Create a new immutable dataset version from an existing dataset with updated preprocessing or split."""
    store = get_store()
    orig = store.get_dataset_version(dataset_version_id, include_arrays=True)
    if not orig:
        raise HTTPException(status_code=404, detail="Dataset version not found.")

    X_arr = np.asarray(orig["X"], dtype=np.float64)
    y_arr = np.asarray(orig["y"], dtype=np.int64)
    X_norm = apply_normalization(X_arr, req.normalization)

    orig_split = orig["split_config"]
    split_seed = int(req.split_seed if req.split_seed is not None else orig_split.get("split_seed", 42))
    test_split = float(req.test_split if req.test_split is not None else orig_split.get("test_split", 0.3))
    stratify = bool(orig_split.get("stratify", True))

    if req.split_seed is None and req.test_split is None and orig_split.get("train_indices") and orig_split.get("test_indices"):
        train_idx = [int(i) for i in orig_split["train_indices"]]
        test_idx = [int(i) for i in orig_split["test_indices"]]
    else:
        indices = np.arange(len(X_norm))
        strat_target = y_arr if (stratify and len(np.unique(y_arr)) > 1 and min(np.bincount(y_arr)) >= 2) else None
        tr, te = train_test_split(indices, test_size=test_split, random_state=split_seed, stratify=strat_target)
        train_idx = [int(i) for i in tr]
        test_idx = [int(i) for i in te]

    X_train = X_norm[train_idx]
    y_train = y_arr[train_idx]
    X_test = X_norm[test_idx]
    y_test = y_arr[test_idx]

    prep_cfg = {**orig["preprocessing_config"], "normalization": req.normalization}
    return store.register_dataset_version(
        name=orig["name"],
        source_type=orig["source_type"],
        X=X_norm.tolist(),
        y=y_arr.tolist(),
        X_train=X_train.tolist(),
        y_train=y_train.tolist(),
        X_test=X_test.tolist(),
        y_test=y_test.tolist(),
        feature_names=orig["feature_names"],
        class_labels=orig["class_labels"],
        preprocessing_config=prep_cfg,
        split_config={
            "test_split": test_split,
            "split_seed": split_seed,
            "stratify": stratify,
            "train_indices": train_idx,
            "test_indices": test_idx,
        },
        summary_stats=compute_summary_stats(X_norm, orig["feature_names"]),
        quantum_specs=compute_quantum_specs(X_norm, y_arr, req.normalization),
        explained_variance_ratio=orig.get("explained_variance_ratio"),
        raw_preview=orig.get("raw_preview"),
        class_distribution=orig.get("class_distribution"),
        parent_version_id=orig["dataset_version_id"],
    )
