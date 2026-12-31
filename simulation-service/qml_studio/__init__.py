"""
QML Studio Python SDK (Stages 1-8).
"""
from .client import QMLStudioClient
from .models import (
    BaseQMLModel,
    SklearnBaselineModel,
    SklearnPipelineAdapter,
    VQCEstimator,
    QuantumKernelEstimator,
    QuantumLayer,
    HybridQuantumClassifier,
    FrameworkAdapter,
    QiskitAdapter,
    PennyLaneAdapter,
    get_framework_adapter,
    detect_frameworks,
)
from .execution import (
    BackendAdapter,
    LocalSimulatorAdapter,
    IBMQuantumAdapter,
    QuantumExecutionService,
    check_circuit_compatibility,
    get_backend_catalog,
)
from .reproducibility import (
    capture_environment_metadata,
    capture_code_metadata,
    build_run_manifest,
    build_lineage_graph,
)
from .tuning import run_quantum_tuning_study, compute_pareto_indices
from .workflows import execute_workflow, ensure_default_workflows
from .registry import (
    register_model_from_run,
    run_batch_inference,
    refresh_async_inference,
    export_model_bundle,
)

__version__ = "2.0.0"

__all__ = [
    "QMLStudioClient",
    "BaseQMLModel",
    "SklearnBaselineModel",
    "SklearnPipelineAdapter",
    "VQCEstimator",
    "QuantumKernelEstimator",
    "QuantumLayer",
    "HybridQuantumClassifier",
    "FrameworkAdapter",
    "QiskitAdapter",
    "PennyLaneAdapter",
    "get_framework_adapter",
    "detect_frameworks",
    "BackendAdapter",
    "LocalSimulatorAdapter",
    "IBMQuantumAdapter",
    "QuantumExecutionService",
    "check_circuit_compatibility",
    "get_backend_catalog",
    "capture_environment_metadata",
    "capture_code_metadata",
    "build_run_manifest",
    "build_lineage_graph",
    "run_quantum_tuning_study",
    "compute_pareto_indices",
    "execute_workflow",
    "ensure_default_workflows",
    "register_model_from_run",
    "run_batch_inference",
    "refresh_async_inference",
    "export_model_bundle",
]
