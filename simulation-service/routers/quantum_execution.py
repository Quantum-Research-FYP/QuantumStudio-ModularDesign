"""
Quantum Execution Service Router (Stage 4).

Exposes backend adapters, compatibility checks, async job queue submission,
live status & log polling, job cancellation, and encrypted credentials management.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from typing import Optional

from qml_studio.execution import (
    IBMQuantumAdapter,
    check_circuit_compatibility,
    get_backend_catalog,
    get_execution_service,
)
from storage.studio_store import get_store

router = APIRouter()


class CompatibilityRequest(BaseModel):
    circuit_qasm: str
    backend_name: str = "aer_simulator"
    shots: int = 1024


class SubmitJobRequest(BaseModel):
    circuit_qasm: str
    provider: str = "local_simulator"
    backend_name: str = "aer_simulator"
    shots: int = Field(1024, ge=1, le=100_000)
    run_id: Optional[str] = None


class SaveCredentialsRequest(BaseModel):
    provider: str = "ibm_quantum"
    token: str
    channel: str = "ibm_quantum"
    instance: Optional[str] = None


@router.get("/backends")
async def list_execution_backends(provider: Optional[str] = None):
    """List available simulator & quantum hardware backends via backend adapters."""
    creds = get_store().get_credentials_masked("ibm_quantum")
    return {
        "backends": get_backend_catalog(provider),
        "ibm_credentials_configured": bool(creds),
    }


@router.post("/compatibility-check")
async def run_compatibility_check(req: CompatibilityRequest):
    """Validate OpenQASM circuit compatibility against a target backend."""
    return check_circuit_compatibility(req.circuit_qasm, req.backend_name, req.shots)


@router.post("/jobs")
async def submit_execution_job(req: SubmitJobRequest):
    """Submit a circuit asynchronously to the persistent quantum execution queue."""
    svc = get_execution_service()
    try:
        return svc.submit_job(
            circuit_qasm=req.circuit_qasm,
            provider=req.provider,
            backend_name=req.backend_name,
            shots=req.shots,
            run_id=req.run_id,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/jobs")
async def list_execution_jobs(limit: int = 50):
    """List persisted quantum execution jobs (survives browser/notebook exit)."""
    return {"jobs": get_execution_service().list_jobs(limit=limit)}


@router.get("/jobs/{job_id}")
async def get_execution_job(job_id: str):
    """Fetch current job status, logs, compatibility report, and measurement results."""
    job = get_execution_service().get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail=f"Job '{job_id}' not found.")
    return job


@router.post("/jobs/{job_id}/cancel")
async def cancel_execution_job(job_id: str):
    """Cancel a queued or running quantum execution job."""
    try:
        return get_execution_service().cancel_job(job_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/credentials")
async def get_credentials_status(provider: str = "ibm_quantum"):
    """Return masked provider credentials status (never exposes raw token)."""
    creds = get_store().get_credentials_masked(provider)
    if not creds:
        return {"provider": provider, "configured": False}
    return creds


@router.post("/credentials")
async def save_provider_credentials(req: SaveCredentialsRequest):
    """Validate and securely store provider credentials encrypted at rest."""
    val = IBMQuantumAdapter.validate_credentials(req.token, req.channel, req.instance)
    if not val["valid"]:
        raise HTTPException(status_code=400, detail=val["message"])
    saved = get_store().save_credentials(
        provider=req.provider,
        token=req.token,
        channel=req.channel,
        instance=req.instance,
        mode=val["mode"],
        validated=True,
        validation_message=val["message"],
    )
    return saved


@router.delete("/credentials/{provider}")
async def delete_provider_credentials(provider: str):
    """Delete stored provider credentials."""
    removed = get_store().delete_credentials(provider)
    return {"provider": provider, "deleted": removed}
