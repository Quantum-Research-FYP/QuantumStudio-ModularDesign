"""
Stage 7: Model Registry & Inference Router (/api/qml/registry/*).
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from typing import Any, Dict, List, Optional

from qml_studio.registry import (
    export_model_bundle,
    refresh_async_inference,
    register_model_from_run,
    run_batch_inference,
)
from storage.studio_store import get_store

router = APIRouter()


class RegisterModelRequest(BaseModel):
    run_id: str
    model_name: Optional[str] = None
    stage: str = "staging"
    description: str = ""


class UpdateStageRequest(BaseModel):
    stage: str = "production"


class BatchPredictRequest(BaseModel):
    inputs: List[List[float]]
    execution_mode: str = "sync_local"  # sync_local | async_quantum
    provider: str = "local_simulator"
    backend_name: str = "aer_simulator"
    shots: int = Field(512, ge=1, le=100_000)


@router.get("/models")
async def list_registered_models(model_name: Optional[str] = None):
    """List versioned model records with lineage and metrics."""
    return get_store().list_model_versions(model_name=model_name)


@router.post("/models/register")
async def register_model(req: RegisterModelRequest):
    """Register a versioned model from a completed experiment run."""
    try:
        mv = register_model_from_run(
            run_id=req.run_id,
            model_name=req.model_name,
            stage=req.stage,
            description=req.description,
            store=get_store(),
        )
        # Omit large base64 artifact in list/create summary response if not needed, keep metadata
        return {k: v for k, v in mv.items() if k != "artifact"}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/models/{model_version_id}")
async def get_model_version(model_version_id: str):
    mv = get_store().get_model_version(model_version_id, include_artifact=False)
    if not mv:
        raise HTTPException(status_code=404, detail=f"Model version '{model_version_id}' not found.")
    return mv


@router.patch("/models/{model_version_id}/stage")
async def update_model_stage(model_version_id: str, req: UpdateStageRequest):
    """Promote or archive a model version (staging | production | archived)."""
    if req.stage not in ("staging", "production", "archived"):
        raise HTTPException(status_code=400, detail="Stage must be staging, production, or archived.")
    st = get_store()
    updated = st.update_model_stage(model_version_id, req.stage)
    if not updated:
        raise HTTPException(status_code=404, detail="Model version not found.")
    st.record_audit("usr-admin", "model.stage_changed", "model_version", model_version_id, {"stage": req.stage})
    return updated


@router.get("/models/{model_version_id}/export")
async def export_model(model_version_id: str):
    """Export versioned model bundle with lineage, circuit QASM, and documented inference interface."""
    try:
        return export_model_bundle(model_version_id, store=get_store())
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/models/{model_version_id}/predict")
async def predict_with_model(model_version_id: str, req: BatchPredictRequest):
    """Run batch inference (sync_local) or asynchronous quantum inference (async_quantum)."""
    try:
        return run_batch_inference(
            model_version_id=model_version_id,
            inputs=req.inputs,
            execution_mode=req.execution_mode,
            provider=req.provider,
            backend_name=req.backend_name,
            shots=req.shots,
            store=get_store(),
        )
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/inference/logs")
async def list_inference_logs(model_version_id: Optional[str] = None, limit: int = 50):
    """List inference execution logs and latency measurements."""
    return get_store().list_inference_logs(model_version_id=model_version_id, limit=limit)


@router.get("/inference/{inference_id}")
async def get_inference_status(inference_id: str):
    """Refresh and retrieve an asynchronous quantum inference result."""
    try:
        return refresh_async_inference(inference_id, store=get_store())
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
