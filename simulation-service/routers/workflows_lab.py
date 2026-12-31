"""
Stage 6: Workflow Automation Router (/api/qml/workflows/*).
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import Any, Dict, List, Optional

from qml_studio.workflows import ensure_default_workflows, execute_workflow
from storage.studio_store import get_store

router = APIRouter()


class SaveWorkflowRequest(BaseModel):
    workflow_id: Optional[str] = None
    name: str
    description: str = ""
    steps: List[Dict[str, Any]]


class RunWorkflowRequest(BaseModel):
    dataset_version_id: Optional[str] = None
    config_overrides: Dict[str, Any] = {}
    use_cache: bool = True


@router.get("/list")
async def list_workflows():
    """List reusable workflow definitions."""
    st = get_store()
    ensure_default_workflows(st)
    return st.list_workflows()


@router.post("/save")
async def save_workflow(req: SaveWorkflowRequest):
    """Save or update a reusable workflow DAG."""
    try:
        st = get_store()
        saved = st.save_workflow({
            "workflow_id": req.workflow_id,
            "name": req.name,
            "description": req.description,
            "steps": req.steps,
        })
        st.record_audit("usr-admin", "workflow.saved", "workflow", saved["workflow_id"], {"name": saved["name"]})
        return saved
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/{workflow_id}/run")
async def run_workflow(workflow_id: str, req: Optional[RunWorkflowRequest] = None):
    """Execute a saved workflow with dependency ordering and cached outputs."""
    try:
        r = req or RunWorkflowRequest()
        return execute_workflow(
            workflow_id=workflow_id,
            dataset_version_id=r.dataset_version_id,
            config_overrides=r.config_overrides,
            use_cache=r.use_cache,
            store=get_store(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/runs")
async def list_workflow_runs(workflow_id: Optional[str] = None):
    """List executed workflow runs and their step states."""
    return get_store().list_workflow_runs(workflow_id=workflow_id)


@router.get("/runs/{wf_run_id}")
async def get_workflow_run(wf_run_id: str):
    wfr = get_store().get_workflow_run(wf_run_id)
    if not wfr:
        raise HTTPException(status_code=404, detail=f"Workflow run '{wf_run_id}' not found.")
    return wfr


@router.post("/runs/{wf_run_id}/rerun")
async def rerun_workflow_run(wf_run_id: str, req: Optional[RunWorkflowRequest] = None):
    """Rerun a workflow execution with optional new dataset or config overrides."""
    st = get_store()
    orig = st.get_workflow_run(wf_run_id)
    if not orig:
        raise HTTPException(status_code=404, detail=f"Workflow run '{wf_run_id}' not found.")
    r = req or RunWorkflowRequest()
    return execute_workflow(
        workflow_id=orig["workflow_id"],
        dataset_version_id=r.dataset_version_id or orig.get("dataset_version_id"),
        config_overrides=r.config_overrides or orig.get("config_overrides", {}),
        use_cache=r.use_cache,
        store=st,
    )
