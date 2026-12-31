"""
Classical & Hybrid Model SDK Router (Stage 3).
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import Any, Dict, List, Optional

from qml_studio.client import QMLStudioClient
from qml_studio.models import (
    CLASSICAL_PRESETS,
    HybridQuantumClassifier,
    QuantumKernelEstimator,
    SklearnPipelineAdapter,
    VQCEstimator,
    detect_frameworks,
)

router = APIRouter()


class HybridTrainRequest(BaseModel):
    dataset_version_id: Optional[str] = None
    X_train: Optional[List[List[float]]] = None
    y_train: Optional[List[int]] = None
    X_test: Optional[List[List[float]]] = None
    y_test: Optional[List[int]] = None
    dataset_name: str = "Active Dataset"
    n_qubits: int = 2
    n_layers: int = 2
    hidden_dim: int = 8
    encoding: str = "angle"
    ansatz: str = "RealAmplitudes"
    entanglement: str = "linear"
    framework_adapter: str = "qiskit"
    epochs: int = 18
    learning_rate: float = 0.04
    random_seed: int = 42
    run_name: Optional[str] = None
    save_run: bool = True


class InspectModelRequest(BaseModel):
    model_family: str = "hybrid"  # classical | qml | hybrid
    model_key: str = "hybrid_qnn"
    input_dim: int = 2
    hidden_dim: int = 8
    n_qubits: int = 2
    n_layers: int = 2
    encoding: str = "angle"
    ansatz: str = "RealAmplitudes"
    entanglement: str = "linear"
    feature_map: str = "ZZFeatureMap"
    framework_adapter: str = "qiskit"


@router.get("/frameworks")
async def get_frameworks():
    """Return available ML/QML frameworks and classical estimator presets."""
    return {
        "frameworks": detect_frameworks(),
        "classical_presets": [
            {"id": k, "label": v["label"]} for k, v in CLASSICAL_PRESETS.items()
        ],
    }


@router.post("/inspect")
async def inspect_model_architecture(req: InspectModelRequest):
    """Inspect classical and quantum components of any supported SDK model without training."""
    try:
        fam = req.model_family.lower()
        if fam == "classical":
            m = SklearnPipelineAdapter(estimator_key=req.model_key if req.model_key in CLASSICAL_PRESETS else "svm_rbf")
            return m.inspect()
        if fam == "hybrid":
            m = HybridQuantumClassifier(
                input_dim=req.input_dim,
                hidden_dim=req.hidden_dim,
                n_qubits=req.n_qubits,
                n_layers=req.n_layers,
                encoding=req.encoding,
                ansatz=req.ansatz,
                entanglement=req.entanglement,
                framework_adapter=req.framework_adapter,
            )
            return m.inspect()
        if req.model_key.lower() in ("qke", "qsvc"):
            m_qke = QuantumKernelEstimator(
                feature_map=req.feature_map,
                reps=req.n_layers,
                framework_adapter=req.framework_adapter,
            )
            m_qke.n_qubits_ = req.n_qubits
            return m_qke.inspect()
        m_vqc = VQCEstimator(
            feature_map=req.feature_map,
            ansatz=req.ansatz,
            entanglement=req.entanglement,
            reps=req.n_layers,
            framework_adapter=req.framework_adapter,
        )
        m_vqc.n_qubits_ = req.n_qubits
        return m_vqc.inspect()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/train")
async def train_hybrid_model(req: HybridTrainRequest):
    """Build and train a PyTorch Hybrid Quantum-Classical Model via the SDK."""
    try:
        sdk = QMLStudioClient()
        ds_ver_id = req.dataset_version_id
        if not ds_ver_id:
            if not req.X_train or not req.y_train:
                raise ValueError("Provide either dataset_version_id or X_train/y_train arrays.")
            # Auto-register ephemeral/ad-hoc dataset version so lineage & split are preserved
            X_all = list(req.X_train) + list(req.X_test or [])
            y_all = list(req.y_train) + list(req.y_test or [])
            test_ratio = max(0.1, min(0.5, len(req.X_test or []) / max(1, len(X_all))))
            ds = sdk.import_dataset(
                name=req.dataset_name or "Active Workspace Split",
                X=X_all,
                y=y_all,
                normalization="none",
                test_split=test_ratio,
                split_seed=req.random_seed,
                stratify=False,
            )
            ds_ver_id = ds["dataset_version_id"]

        run = sdk.run_hybrid_model(
            dataset_version_id=ds_ver_id,
            n_qubits=req.n_qubits,
            n_layers=req.n_layers,
            hidden_dim=req.hidden_dim,
            encoding=req.encoding,
            ansatz=req.ansatz,
            entanglement=req.entanglement,
            framework_adapter=req.framework_adapter,
            epochs=req.epochs,
            learning_rate=req.learning_rate,
            run_name=req.run_name,
            random_state=req.random_seed,
        )
        return run
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))
