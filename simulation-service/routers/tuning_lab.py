"""
Stage 5: Quantum-Aware Tuning Router (/api/qml/tuning/*).
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from typing import Any, Dict, List, Optional

from qml_studio.client import QMLStudioClient
from qml_studio.tuning import DEFAULT_SEARCH_SPACE, run_quantum_tuning_study
from storage.studio_store import get_store

router = APIRouter()


class RunTuningRequest(BaseModel):
    dataset_version_id: Optional[str] = None
    X_train: Optional[List[List[float]]] = None
    y_train: Optional[List[int]] = None
    X_test: Optional[List[List[float]]] = None
    y_test: Optional[List[int]] = None
    dataset_name: str = "Active Dataset"
    name: str = "Quantum-Aware Pareto Study"
    search_space: Optional[Dict[str, List[Any]]] = None
    max_trials: int = Field(6, ge=2, le=30)
    max_time_s: float = Field(30.0, ge=2.0, le=180.0)
    max_total_shots: int = Field(12000, ge=512, le=200000)
    cost_objective: str = "circuit_depth"
    seed: int = 42


@router.get("/search-space")
async def get_default_search_space():
    """Return default quantum-aware hyperparameter & circuit search space."""
    return {"default_search_space": DEFAULT_SEARCH_SPACE}


@router.get("/studies")
async def list_tuning_studies():
    """List saved tuning studies and trials."""
    return get_store().list_tuning_studies()


@router.get("/studies/{study_id}")
async def get_tuning_study(study_id: str):
    study = get_store().get_tuning_study(study_id)
    if not study:
        raise HTTPException(status_code=404, detail=f"Tuning study '{study_id}' not found.")
    return study


@router.post("/run")
async def run_tuning_study(req: RunTuningRequest):
    """Run a bounded multi-objective search and simulator screening."""
    try:
        st = get_store()
        ds_ver_id = req.dataset_version_id
        if not ds_ver_id:
            sdk = QMLStudioClient()
            if req.X_train and req.y_train:
                X_all = list(req.X_train) + list(req.X_test or [])
                y_all = list(req.y_train) + list(req.y_test or [])
                test_ratio = max(0.1, min(0.5, len(req.X_test or []) / max(1, len(X_all))))
                ds = sdk.import_dataset(
                    name=req.dataset_name or "Tuning Split",
                    X=X_all,
                    y=y_all,
                    normalization="none",
                    test_split=test_ratio,
                    split_seed=req.seed,
                    stratify=False,
                )
                ds_ver_id = ds["dataset_version_id"]
            else:
                datasets = st.list_dataset_versions()
                if datasets:
                    ds_ver_id = datasets[0]["dataset_version_id"]
                else:
                    ds = sdk.import_dataset(name="Moons Benchmark", dataset_type="moons", split_seed=req.seed)
                    ds_ver_id = ds["dataset_version_id"]

        return run_quantum_tuning_study(
            dataset_version_id=ds_ver_id,
            name=req.name,
            search_space=req.search_space,
            max_trials=req.max_trials,
            max_time_s=req.max_time_s,
            max_total_shots=req.max_total_shots,
            cost_objective=req.cost_objective,
            seed=req.seed,
            store=st,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/studies/{study_id}/promote-trial/{trial_id}")
async def promote_screened_trial(study_id: str, trial_id: str):
    """Run the selected trial's model again and save the result as a tracked experiment."""
    st = get_store()
    study = st.get_tuning_study(study_id)
    if not study:
        raise HTTPException(status_code=404, detail="Study not found.")
    trial = next((t for t in study["trials"] if t["trial_id"] == trial_id), None)
    if not trial:
        raise HTTPException(status_code=404, detail="Trial not found in study.")

    p = trial["params"]
    sdk = QMLStudioClient()
    run = sdk.run_qml_model(
        dataset_version_id=study["dataset_version_id"],
        model_type=p.get("model_type", "vqc"),
        feature_map=p.get("feature_map", "ZZFeatureMap"),
        ansatz=p.get("ansatz", "RealAmplitudes"),
        entanglement=p.get("entanglement", "linear"),
        optimizer=p.get("optimizer", "SPSA"),
        reps=int(p.get("reps", 2)),
        max_iter=25,
        run_name=f"Screened Trial #{trial['trial_number']} ({study['name'][:18]})",
    )
    return {"study_id": study_id, "trial_id": trial["trial_id"], "run": run}
