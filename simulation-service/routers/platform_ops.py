"""
Stage 8: Team and Platform Operations Router (/api/qml/ops/*).

Exposes users, projects, RBAC permissions, quotas, audit history, storage config,
backups, health monitoring, deployment guides, and schema migrations.
"""
from __future__ import annotations

import time
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from typing import Literal, Optional

from qml_studio.execution import get_execution_service
from qml_studio.models import detect_frameworks
from storage.studio_store import get_current_user_id, get_store

router = APIRouter()


class CreateUserRequest(BaseModel):
    email: str
    display_name: str
    global_role: Literal["owner", "editor", "viewer"] = "editor"


class CreateProjectRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = ""
    max_runs: int = Field(500, ge=1)
    max_shots: int = Field(250000, ge=100)
    max_concurrent_jobs: int = Field(10, ge=1)
    max_storage_mb: int = Field(1024, ge=16)


class UpdateQuotasRequest(BaseModel):
    max_runs: int = Field(..., ge=1)
    max_shots: int = Field(..., ge=100)
    max_concurrent_jobs: int = Field(..., ge=1)
    max_storage_mb: int = Field(..., ge=16)


class SetMemberRoleRequest(BaseModel):
    user_id: str
    role: Literal["owner", "editor", "viewer"] = "editor"


class CreateBackupRequest(BaseModel):
    label: str = "Manual Platform Snapshot"


@router.get("/health")
async def ops_health():
    """Detailed platform health check (SQLite DB latency, async worker, frameworks)."""
    t0 = time.time()
    st = get_store()
    storage = st.get_storage_and_migration_status()
    db_latency_ms = round((time.time() - t0) * 1000.0, 2)
    exec_svc = get_execution_service()
    worker_alive = bool(exec_svc._worker_thread and exec_svc._worker_thread.is_alive())
    jobs = st.list_execution_jobs(limit=100)
    failed_jobs = sum(1 for j in jobs if j["status"] == "FAILED")
    active_jobs = sum(1 for j in jobs if j["status"] in ("QUEUED", "VALIDATING", "RUNNING"))

    return {
        "status": "healthy" if worker_alive else "degraded",
        "db_latency_ms": db_latency_ms,
        "worker_alive": worker_alive,
        "active_jobs": active_jobs,
        "failed_jobs_recent": failed_jobs,
        "storage": storage,
        "frameworks": detect_frameworks(),
        "timestamp": time.time(),
    }


@router.get("/overview")
async def ops_overview():
    """Consolidated team, project, quota, storage, backup, and audit snapshot."""
    st = get_store()
    health = await ops_health()
    return {
        "health": health,
        "users": st.list_users(),
        "projects": st.list_projects(),
        "audit_logs": st.list_audit_log(limit=60),
        "backups": st.list_backups(),
        "deployment_modes": [
            {
                "mode": "Local Multi-Service Dev",
                "services": "FastAPI (:8000) + Express Gateway (:3001) + Vite SPA (:5173)",
                "storage": "MongoDB (configured with MONGODB_URI and MONGODB_DB_NAME)",
                "command": "python -m uvicorn main:app --port 8000 && npm run dev",
            },
            {
                "mode": "Docker Compose Production Stack",
                "services": "mongo:7 + simulation + server + client (nginx :80)",
                "storage": "MongoDB 7 on a persistent Docker volume",
                "command": "docker-compose up --build -d",
            },
            {
                "mode": "Standalone Python SDK",
                "services": "In-process `qml_studio` package using the configured MongoDB database",
                "storage": "MongoDB (configured with MONGODB_URI and MONGODB_DB_NAME)",
                "command": "pip install -e ./simulation-service",
            },
        ],
    }


@router.post("/users")
async def create_platform_user(req: CreateUserRequest):
    try:
        st = get_store()
        u = st.create_user(req.email, req.display_name, req.global_role)
        st.record_audit(get_current_user_id(), "user.created", "user", u["user_id"], {"email": req.email, "role": req.global_role})
        return u
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/projects")
async def create_project(req: CreateProjectRequest):
    try:
        return get_store().create_project(
            name=req.name,
            description=req.description,
            max_runs=req.max_runs,
            max_shots=req.max_shots,
            max_concurrent_jobs=req.max_concurrent_jobs,
            max_storage_mb=req.max_storage_mb,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.put("/projects/{project_id}/quotas")
async def update_quotas(project_id: str, req: UpdateQuotasRequest):
    updated = get_store().update_project_quotas(
        project_id,
        max_runs=req.max_runs,
        max_shots=req.max_shots,
        max_concurrent_jobs=req.max_concurrent_jobs,
        max_storage_mb=req.max_storage_mb,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Project not found.")
    return updated


@router.post("/projects/{project_id}/members")
async def update_project_member(project_id: str, req: SetMemberRoleRequest):
    try:
        return get_store().set_project_member_role(project_id, req.user_id, req.role)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/audit")
async def get_audit_history(limit: int = 100):
    return get_store().list_audit_log(limit=limit)


@router.get("/backups")
async def list_backups():
    return get_store().list_backups()


@router.post("/backups")
async def create_backup(req: Optional[CreateBackupRequest] = None):
    r = req or CreateBackupRequest()
    return get_store().create_backup_snapshot(label=r.label)
