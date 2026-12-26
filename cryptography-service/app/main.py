from contextlib import asynccontextmanager
from secrets import compare_digest
from fastapi import Depends, FastAPI, Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from .protocols import capabilities as protocol_capabilities
from .evaluation import capabilities as evaluation_capabilities
from .algorithms.registry import catalog, describe
from .algorithms.sdk import example_artifact, example_manifest
from .benchmarking.environment import current_rss_bytes, peak_memory_bytes
from .benchmarking.collectors import affinity
from .benchmarking.profiling import capabilities as profiler_capabilities
from .config import ENGINE_VERSION, settings
from .schemas import JobInput
from .workers import WorkerManager


@asynccontextmanager
async def lifespan(app: FastAPI):
    config = settings()
    if len(config.token) < 24:
        raise RuntimeError("CRYPTO_SERVICE_TOKEN must contain at least 24 characters")
    app.state.config = config
    app.state.profiler_capabilities = profiler_capabilities()
    app.state.manager = WorkerManager(config)
    yield
    app.state.manager.close()


def authenticated(request: Request, authorization: str = Header(default="")):
    expected = "Bearer " + request.app.state.config.token
    if not compare_digest(authorization.encode(), expected.encode()):
        from fastapi import HTTPException
        raise HTTPException(status_code=401, detail="Internal service authentication required")


app = FastAPI(title="Cryptography Research Worker", version=ENGINE_VERSION, lifespan=lifespan,
    dependencies=[Depends(authenticated)], docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, _error: RequestValidationError):
    return JSONResponse(status_code=422, content={"error": "Invalid experiment configuration", "errorCode": "INVALID_EXPERIMENT_CONFIGURATION"})


@app.middleware("http")
async def bounded_body(request: Request, call_next):
    if request.method == "POST":
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 65536:
                return JSONResponse(status_code=413, content={"error": "Request too large", "errorCode": "RESOURCE_LIMIT_EXCEEDED"})
        # Starlette caches body for the downstream request after middleware inspection.
        request._body = bytes(body)
    return await call_next(request)


@app.get("/health")
def health(request: Request):
    manager = request.app.state.manager
    body = {"status": "ok" if manager.healthy() else "unavailable", "engineVersion": ENGINE_VERSION,
            "workers": manager.workers()}
    return body if manager.healthy() else JSONResponse(status_code=503, content=body)


@app.get("/capabilities")
def capabilities(request: Request):
    config = request.app.state.config
    has_peak = peak_memory_bytes() is not None
    has_baseline = current_rss_bytes() is not None
    metrics = [
        {"id": "wallClockLatency", "supported": True, "unit": "ns"},
        {"id": "cpuTime", "supported": True, "unit": "ns"},
        {"id": "operationsPerSecond", "supported": True, "unit": "ops/s"},
        {"id": "artifactSizes", "supported": True, "unit": "bytes"},
        {"id": "baselineRss", "supported": has_baseline, "unit": "bytes", "reason": "Resident process memory after setup"},
        {"id": "peakMemory", "supported": has_peak, "unit": "bytes", "reason": "Fresh case process high-water RSS, including setup and warmup"},
        {"id": "incrementalPeakRss", "supported": has_peak and has_baseline, "unit": "bytes",
         "reason": "Conditional on the case high-water mark resolving post-setup growth"},
    ]
    metrics.append({"id": "networkProtocols", "supported": True, "reason": "Dedicated local protocol workloads"})
    metrics.append({"id": "timingLeakage", "supported": True, "reason": "Dedicated public-input security evaluator"})
    for metric in ("sanitizers", "zeroization", "hardwareSideChannels"):
        metrics.append({"id": metric, "supported": False, "reason": "Dedicated native instrumentation or hardware is not installed; no estimate is substituted."})
    base_metrics = [{**metric, "group": "memory" if metric["id"] in ("baselineRss", "peakMemory", "incrementalPeakRss") else "performance",
                     "status": "available" if metric["supported"] else "profiler-not-installed" if metric["id"] in
                     ("timingLeakage", "sanitizers", "zeroization", "hardwareSideChannels") else "unsupported-platform"}
                    for metric in metrics]
    return {"engineVersion": ENGINE_VERSION, "metrics": base_metrics + request.app.state.profiler_capabilities,
        "securityEvaluators": evaluation_capabilities(), "protocols": protocol_capabilities(),
        "cpuAffinity": affinity(), "workers": request.app.state.manager.workers(),
        "limits": {"maxIterations": config.max_iterations, "maxRepetitions": config.max_repetitions,
            "maxCases": config.max_cases, "maxSamples": config.max_samples, "timeoutSeconds": config.timeout_seconds}}


@app.get("/algorithms")
@app.get("/implementations")
def implementations():
    return {"items": catalog()}


@app.get("/sdk")
def sdk():
    from pathlib import Path
    return {"manifest": example_manifest(), "artifact": example_artifact(),
            "interfaces": (Path(__file__).parent / "algorithms" / "interfaces.py").read_text(encoding="utf-8")}


@app.post("/implementations/{identifier}/validate")
def validate_implementation(identifier: str):
    try:
        meta = describe(identifier)
        return {"valid": True, "executable": meta["available"], "checks": [
            {"name": "Allowlist", "passed": True, "message": "Developer-installed reviewed factory"},
            {"name": "Adapter contract", "passed": meta["contractVersion"] == 1, "message": "Contract v1 with primitive-specific operations"},
            {"name": "Library availability", "passed": True, "message": f"{meta['library']} {meta['libraryVersion']}"},
        ]}
    except (ValueError, ImportError, OSError):
        return {"valid": False, "executable": False, "checks": [{"name": "Allowlist", "passed": False, "message": "Implementation is not installed in the reviewed registry"}]}


@app.post("/jobs")
def submit(job: JobInput, request: Request):
    try:
        return request.app.state.manager.submit(job)
    except (ValueError, ImportError, OSError):
        return JSONResponse(status_code=422, content={"error": "Unsupported implementation or invalid configuration", "errorCode": "INVALID_EXPERIMENT_CONFIGURATION"})
    except OverflowError:
        return JSONResponse(status_code=429, content={"error": "Worker admission budget exhausted", "errorCode": "RESOURCE_LIMIT_EXCEEDED"})
    except RuntimeError:
        return JSONResponse(status_code=503, content={"error": "Worker supervisor unavailable", "errorCode": "WORKER_UNAVAILABLE"})


@app.get("/jobs/{identifier}")
def get_job(identifier: str, request: Request):
    try:
        return request.app.state.manager.get(identifier)
    except KeyError:
        return JSONResponse(status_code=404, content={"error": "Worker job not found; interrupted runs must not be replayed automatically", "errorCode": "JOB_NOT_FOUND"})


@app.post("/jobs/{identifier}/cancel")
def cancel_job(identifier: str, request: Request):
    try:
        return request.app.state.manager.cancel(identifier)
    except KeyError:
        return JSONResponse(status_code=404, content={"error": "Worker job not found", "errorCode": "JOB_NOT_FOUND"})
