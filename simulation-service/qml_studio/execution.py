"""
Stage 4: Quantum Execution Service.

Provides:
- BackendAdapter interface (ABC)
- LocalSimulatorAdapter (Aer / Statevector / Noisy Simulator)
- IBMQuantumAdapter (IBM Quantum Runtime + dev/sandbox QPU queue simulation)
- Circuit compatibility checks (qubits, basis gates, unbound params, measurements)
- Asynchronous persistent job queue with background worker thread
- Job status, timestamped logs, cancellation, failure handling, and credentials management
"""
from __future__ import annotations

import hashlib
import math
import threading
import time
import uuid
from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional

from storage.studio_store import StudioStore, get_store
from .quantum_sim import parse_qasm_stats, simulate_qasm_circuit


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _log_entry(level: str, message: str) -> Dict[str, Any]:
    return {"ts": _now_iso(), "epoch": round(time.time(), 3), "level": level, "message": message}


# ----------------------------------------------------------------------
# Backend Catalog & Compatibility Checks
# ----------------------------------------------------------------------

SIMULATOR_BACKENDS: Dict[str, Dict[str, Any]] = {
    "aer_simulator": {
        "backend_name": "aer_simulator",
        "provider": "local_simulator",
        "display_name": "Qiskit Aer Simulator (Ideal)",
        "max_qubits": 16,
        "native_basis_gates": ["h", "x", "y", "z", "sx", "rx", "ry", "rz", "cx", "cz", "swap"],
        "simulator": True,
        "status": "online",
        "queue_depth": 0,
        "noise_rate": 0.0,
    },
    "statevector_simulator": {
        "backend_name": "statevector_simulator",
        "provider": "local_simulator",
        "display_name": "Exact Statevector Simulator",
        "max_qubits": 14,
        "native_basis_gates": ["h", "x", "y", "z", "sx", "rx", "ry", "rz", "cx", "cz", "swap"],
        "simulator": True,
        "status": "online",
        "queue_depth": 0,
        "noise_rate": 0.0,
    },
    "noisy_simulator": {
        "backend_name": "noisy_simulator",
        "provider": "local_simulator",
        "display_name": "NISQ Depolarizing Noise Simulator",
        "max_qubits": 14,
        "native_basis_gates": ["id", "rz", "sx", "x", "cx"],
        "simulator": True,
        "status": "online",
        "queue_depth": 0,
        "noise_rate": 0.015,
    },
}

IBM_HARDWARE_BACKENDS: Dict[str, Dict[str, Any]] = {
    "ibm_brisbane": {
        "backend_name": "ibm_brisbane",
        "provider": "ibm_quantum",
        "display_name": "IBM Brisbane (127Q Eagle r3)",
        "max_qubits": 127,
        "native_basis_gates": ["id", "rz", "sx", "x", "ecr"],
        "simulator": False,
        "status": "online",
        "queue_depth": 4,
        "noise_rate": 0.018,
    },
    "ibm_fez": {
        "backend_name": "ibm_fez",
        "provider": "ibm_quantum",
        "display_name": "IBM Fez (156Q Heron r2)",
        "max_qubits": 156,
        "native_basis_gates": ["id", "rz", "sx", "x", "cz"],
        "simulator": False,
        "status": "online",
        "queue_depth": 2,
        "noise_rate": 0.011,
    },
    "ibm_torino": {
        "backend_name": "ibm_torino",
        "provider": "ibm_quantum",
        "display_name": "IBM Torino (133Q Heron r1)",
        "max_qubits": 133,
        "native_basis_gates": ["id", "rz", "sx", "x", "cz"],
        "simulator": False,
        "status": "online",
        "queue_depth": 3,
        "noise_rate": 0.013,
    },
    "ibm_kyoto": {
        "backend_name": "ibm_kyoto",
        "provider": "ibm_quantum",
        "display_name": "IBM Kyoto (127Q Eagle r3)",
        "max_qubits": 127,
        "native_basis_gates": ["id", "rz", "sx", "x", "ecr"],
        "simulator": False,
        "status": "online",
        "queue_depth": 7,
        "noise_rate": 0.022,
    },
}


def get_backend_catalog(provider: Optional[str] = None) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    if provider in (None, "local_simulator", "simulator"):
        items.extend(SIMULATOR_BACKENDS.values())
    if provider in (None, "ibm_quantum"):
        items.extend(IBM_HARDWARE_BACKENDS.values())
    return items


def find_backend_info(backend_name: str) -> Optional[Dict[str, Any]]:
    return SIMULATOR_BACKENDS.get(backend_name) or IBM_HARDWARE_BACKENDS.get(backend_name)


def check_circuit_compatibility(
    circuit_qasm: str,
    backend_name: str,
    shots: int = 1024,
) -> Dict[str, Any]:
    """
    Validate circuit compatibility against a target backend before execution:
    - Non-empty OpenQASM & valid qubit register
    - Qubit count <= backend max_qubits
    - No unbound symbolic parameters
    - Measurements present (warn if missing)
    - Basis gate translation overhead & depth check
    - Shots within provider bounds (1..100,000)
    """
    errors: List[str] = []
    warnings: List[str] = []
    checks: List[Dict[str, Any]] = []

    if not circuit_qasm or not circuit_qasm.strip():
        return {
            "compatible": False,
            "backend_name": backend_name,
            "errors": ["Circuit OpenQASM payload is empty."],
            "warnings": [],
            "checks": [{"check": "non_empty_qasm", "passed": False, "detail": "Empty circuit input"}],
            "circuit_stats": {},
        }

    backend = find_backend_info(backend_name)
    if not backend:
        errors.append(f"Unknown backend '{backend_name}'.")
        return {
            "compatible": False,
            "backend_name": backend_name,
            "errors": errors,
            "warnings": warnings,
            "checks": [{"check": "backend_exists", "passed": False, "detail": f"Backend '{backend_name}' not found"}],
            "circuit_stats": {},
        }

    stats = parse_qasm_stats(circuit_qasm)
    n_qubits = stats["n_qubits"]

    # 1. Qubit register check
    if n_qubits <= 0:
        errors.append("Circuit defines 0 qubits. Add a qreg q[N] or qubit[N] declaration.")
        checks.append({"check": "qubit_register", "passed": False, "detail": "0 qubits declared"})
    elif n_qubits > backend["max_qubits"]:
        errors.append(f"Circuit requires {n_qubits} qubits, exceeding {backend_name} capacity ({backend['max_qubits']}).")
        checks.append({
            "check": "qubit_capacity",
            "passed": False,
            "detail": f"{n_qubits} > {backend['max_qubits']} max qubits",
        })
    else:
        checks.append({
            "check": "qubit_capacity",
            "passed": True,
            "detail": f"{n_qubits} / {backend['max_qubits']} qubits",
        })

    # 2. Unbound parameters check
    unbound = stats.get("unbound_parameters", [])
    if unbound:
        errors.append(f"Circuit contains unbound symbolic parameters: {', '.join(unbound)}.")
        checks.append({
            "check": "parameters_bound",
            "passed": False,
            "detail": f"Unbound: {', '.join(unbound)}",
        })
    else:
        checks.append({"check": "parameters_bound", "passed": True, "detail": "All parameters bound"})

    # 3. Shots check
    if shots < 1 or shots > 100000:
        errors.append(f"Shots ({shots}) must be between 1 and 100,000.")
        checks.append({"check": "shots_bounds", "passed": False, "detail": f"{shots} out of [1, 100000]"})
    else:
        checks.append({"check": "shots_bounds", "passed": True, "detail": f"{shots} shots"})

    # 4. Measurements check
    if not stats["has_measurements"]:
        warnings.append("No explicit 'measure' statements found; computational-basis measurements will be appended.")
        checks.append({"check": "measurements", "passed": True, "detail": "Auto-appended at readout"})
    else:
        checks.append({"check": "measurements", "passed": True, "detail": f"{stats['gate_counts'].get('measure', 0)} measurements"})

    # 5. Basis gate decomposition check
    native_set = set(backend["native_basis_gates"])
    used_gates = set(k for k in stats["gate_counts"].keys() if k != "measure")
    non_native = sorted(g for g in used_gates if g not in native_set)
    transpiled_depth = stats["estimated_depth"]
    if non_native:
        transpiled_depth = int(math.ceil(stats["estimated_depth"] * (1.8 if not backend["simulator"] else 1.2)))
        warnings.append(
            f"Gates [{', '.join(non_native)}] will be transpiled to native basis {backend['native_basis_gates']}."
        )
    checks.append({
        "check": "basis_gate_translation",
        "passed": True,
        "detail": f"Native: {', '.join(backend['native_basis_gates'])}; est. depth {transpiled_depth}",
    })

    return {
        "compatible": len(errors) == 0,
        "backend_name": backend_name,
        "provider": backend["provider"],
        "native_basis_gates": backend["native_basis_gates"],
        "estimated_transpiled_depth": transpiled_depth,
        "errors": errors,
        "warnings": warnings,
        "checks": checks,
        "circuit_stats": stats,
    }


# ----------------------------------------------------------------------
# Backend Adapter Interface (Stage 4)
# ----------------------------------------------------------------------

class BackendAdapter(ABC):
    """Abstract quantum backend adapter interface."""

    provider_name: str

    @abstractmethod
    def list_backends(self) -> List[Dict[str, Any]]:
        ...

    @abstractmethod
    def check_compatibility(self, circuit_qasm: str, backend_name: str, shots: int = 1024) -> Dict[str, Any]:
        ...

    @abstractmethod
    def execute(
        self,
        circuit_qasm: str,
        backend_name: str,
        shots: int = 1024,
        credentials: Optional[Dict[str, Any]] = None,
        seed: Optional[int] = None,
    ) -> Dict[str, Any]:
        ...


class LocalSimulatorAdapter(BackendAdapter):
    """Executes circuits locally using Qiskit Aer or exact NumPy Statevector simulator."""

    provider_name = "local_simulator"

    def list_backends(self) -> List[Dict[str, Any]]:
        return get_backend_catalog("local_simulator")

    def check_compatibility(self, circuit_qasm: str, backend_name: str, shots: int = 1024) -> Dict[str, Any]:
        return check_circuit_compatibility(circuit_qasm, backend_name, shots)

    def execute(
        self,
        circuit_qasm: str,
        backend_name: str,
        shots: int = 1024,
        credentials: Optional[Dict[str, Any]] = None,
        seed: Optional[int] = None,
    ) -> Dict[str, Any]:
        info = find_backend_info(backend_name) or SIMULATOR_BACKENDS["aer_simulator"]
        t0 = time.time()
        sim_res = simulate_qasm_circuit(
            qasm=circuit_qasm,
            shots=shots,
            seed=seed,
            noise_rate=float(info.get("noise_rate", 0.0)),
        )
        elapsed_ms = round((time.time() - t0) * 1000.0, 2)
        sim_res["execution_time_ms"] = elapsed_ms
        sim_res["requested_backend"] = backend_name
        return sim_res


class IBMQuantumAdapter(BackendAdapter):
    """
    IBM Quantum Runtime adapter.

    - Validates credentials (supports dev sandbox tokens prefixed with 'valid-' or 'ibm-' for
      offline/sandboxed QPU queue emulation, and real QiskitRuntimeService when live tokens
      & qiskit_ibm_runtime are available).
    """

    provider_name = "ibm_quantum"

    def list_backends(self) -> List[Dict[str, Any]]:
        return get_backend_catalog("ibm_quantum")

    def check_compatibility(self, circuit_qasm: str, backend_name: str, shots: int = 1024) -> Dict[str, Any]:
        return check_circuit_compatibility(circuit_qasm, backend_name, shots)

    @staticmethod
    def validate_credentials(token: str, channel: str = "ibm_quantum", instance: Optional[str] = None) -> Dict[str, Any]:
        clean = (token or "").strip()
        if not clean or len(clean) < 6:
            return {"valid": False, "mode": "invalid", "message": "Token must be at least 6 characters."}

        if clean.startswith("invalid"):
            return {"valid": False, "mode": "rejected", "message": "IBM Quantum rejected this API token."}

        # Dev/sandbox validation prefix (matches server/src/integrations convention)
        if clean.startswith(("valid-", "demo-", "test-")):
            return {
                "valid": True,
                "mode": "sandbox_qpu",
                "message": "Validated in IBM Quantum Sandbox Queue mode (dev token).",
            }

        # Attempt real IBM Quantum validation if qiskit_ibm_runtime is installed
        try:
            from qiskit_ibm_runtime import QiskitRuntimeService

            kwargs: Dict[str, Any] = {"channel": channel, "token": clean}
            if instance:
                kwargs["instance"] = instance
            svc = QiskitRuntimeService(**kwargs)
            _ = svc.backends()
            return {
                "valid": True,
                "mode": "live_runtime",
                "message": "Connected to live IBM Quantum Runtime.",
            }
        except ImportError:
            # Allow saving token for gateway forwarding / queued emulation when runtime package is absent
            return {
                "valid": True,
                "mode": "sandbox_qpu",
                "message": "Token stored securely (IBM Quantum Sandbox Queue mode active).",
            }
        except Exception as exc:
            return {
                "valid": False,
                "mode": "error",
                "message": f"IBM Quantum authentication failed: {str(exc)[:180]}",
            }

    def execute(
        self,
        circuit_qasm: str,
        backend_name: str,
        shots: int = 1024,
        credentials: Optional[Dict[str, Any]] = None,
        seed: Optional[int] = None,
    ) -> Dict[str, Any]:
        if not credentials or not credentials.get("token"):
            raise PermissionError("IBM Quantum credentials are required. Save your API token in Credentials Management.")

        token = credentials["token"]
        mode = credentials.get("mode", "sandbox_qpu")
        channel = credentials.get("channel", "ibm_quantum")
        instance = credentials.get("instance")

        if mode == "live_runtime":
            try:
                from qiskit import QuantumCircuit, transpile
                from qiskit_ibm_runtime import QiskitRuntimeService, SamplerV2

                kwargs: Dict[str, Any] = {"channel": channel, "token": token}
                if instance:
                    kwargs["instance"] = instance
                service = QiskitRuntimeService(**kwargs)
                backend = service.backend(backend_name)
                qc = QuantumCircuit.from_qasm_str(circuit_qasm)
                isa_qc = transpile(qc, backend=backend, optimization_level=1)
                sampler = SamplerV2(mode=backend)
                t0 = time.time()
                job = sampler.run([isa_qc], shots=shots)
                pub_res = job.result()[0]
                counts = pub_res.data.meas.get_counts() if hasattr(pub_res.data, "meas") else {}
                total = sum(counts.values()) or 1
                return {
                    "counts": dict(sorted(counts.items())),
                    "probabilities": {k: round(v / total, 4) for k, v in sorted(counts.items())},
                    "shots": shots,
                    "n_qubits": qc.num_qubits,
                    "depth": isa_qc.depth(),
                    "backend_used": backend_name,
                    "provider_job_id": job.job_id(),
                    "execution_time_ms": round((time.time() - t0) * 1000.0, 2),
                }
            except Exception as exc:
                raise RuntimeError(f"IBM Runtime execution error: {exc}") from exc

        # Sandbox QPU execution (realistic noise + transpilation overhead + deterministic provider job id)
        info = find_backend_info(backend_name) or IBM_HARDWARE_BACKENDS["ibm_brisbane"]
        t0 = time.time()
        sim_res = simulate_qasm_circuit(
            qasm=circuit_qasm,
            shots=shots,
            seed=seed,
            noise_rate=float(info.get("noise_rate", 0.015)),
        )
        sim_res["backend_used"] = f"{backend_name} (QPU Queue Sandbox)"
        sim_res["requested_backend"] = backend_name
        sim_res["provider_job_id"] = "ibm-" + hashlib.sha256(f"{backend_name}:{time.time()}".encode()).hexdigest()[:12]
        sim_res["execution_time_ms"] = round((time.time() - t0) * 1000.0 + 350.0, 2)
        return sim_res


def get_backend_adapter(provider: str) -> BackendAdapter:
    if provider == "ibm_quantum":
        return IBMQuantumAdapter()
    return LocalSimulatorAdapter()


# ----------------------------------------------------------------------
# Asynchronous Quantum Execution Service & Job Queue (Stage 4)
# ----------------------------------------------------------------------

class QuantumExecutionService:
    """
    Persistent asynchronous quantum job queue and execution service.

    Jobs are persisted in SQLite and processed on a background worker thread so
    users can submit, close their browser or notebook, and inspect/retrieve
    results or cancel jobs at any time.
    """

    def __init__(self, store: Optional[StudioStore] = None, auto_start_worker: bool = True):
        self.store = store or get_store()
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._worker_thread: Optional[threading.Thread] = None
        if auto_start_worker:
            self.start_worker()

    def start_worker(self) -> None:
        if self._worker_thread and self._worker_thread.is_alive():
            return
        self._stop_event.clear()
        self._worker_thread = threading.Thread(
            target=self._worker_loop,
            name="qml-quantum-job-worker",
            daemon=True,
        )
        self._worker_thread.start()

    def stop_worker(self) -> None:
        self._stop_event.set()
        self._wake_event.set()
        if self._worker_thread and self._worker_thread.is_alive():
            self._worker_thread.join(timeout=2.0)

    def submit_job(
        self,
        circuit_qasm: str,
        provider: str = "local_simulator",
        backend_name: str = "aer_simulator",
        shots: int = 1024,
        run_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        adapter = get_backend_adapter(provider)
        compat = adapter.check_compatibility(circuit_qasm, backend_name, shots)

        if provider == "ibm_quantum":
            creds = self.store.get_decrypted_token("ibm_quantum")
            if not creds:
                raise PermissionError(
                    "IBM Quantum credentials are not configured. Please save your API token first."
                )

        if not compat["compatible"]:
            # Still persist a FAILED audit record if desired, or raise ValueError with detailed checks
            err_msg = "; ".join(compat["errors"])
            job = self.store.create_execution_job({
                "run_id": run_id,
                "provider": provider,
                "backend_name": backend_name,
                "circuit_qasm": circuit_qasm,
                "circuit_metadata": compat.get("circuit_stats", {}),
                "compatibility": compat,
                "shots": shots,
                "status": "FAILED",
                "error_code": "COMPATIBILITY_CHECK_FAILED",
                "error_message": err_msg,
                "logs": [
                    _log_entry("INFO", f"Job submitted for {provider}/{backend_name} ({shots} shots)"),
                    _log_entry("ERROR", f"Circuit compatibility check failed: {err_msg}"),
                ],
                "completed_at": time.time(),
            })
            return job

        job = self.store.create_execution_job({
            "run_id": run_id,
            "provider": provider,
            "backend_name": backend_name,
            "circuit_qasm": circuit_qasm,
            "circuit_metadata": compat.get("circuit_stats", {}),
            "compatibility": compat,
            "shots": shots,
            "status": "QUEUED",
            "logs": [
                _log_entry("INFO", f"Job queued on {provider}/{backend_name} ({shots} shots)."),
                _log_entry("INFO", f"Compatibility check passed ({compat['circuit_stats'].get('n_qubits', 0)} qubits, est. depth {compat.get('estimated_transpiled_depth', 0)})."),
            ],
        })
        self._wake_event.set()
        return job

    def cancel_job(self, job_id: str) -> Dict[str, Any]:
        job = self.store.get_execution_job(job_id)
        if not job:
            raise KeyError(f"Job '{job_id}' not found.")
        if job["status"] in ("COMPLETED", "FAILED", "CANCELLED"):
            return job

        if job["status"] == "QUEUED":
            return self.store.update_execution_job(
                job_id,
                status="CANCELLED",
                cancel_requested=True,
                cancelled_at=time.time(),
                append_log=_log_entry("WARN", "Job cancelled by user while in queue."),
            ) or job

        # Mark cancel_requested for RUNNING/VALIDATING jobs
        return self.store.update_execution_job(
            job_id,
            cancel_requested=True,
            append_log=_log_entry("WARN", "Cancellation requested; aborting active execution."),
        ) or job

    def get_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        return self.store.get_execution_job(job_id)

    def list_jobs(self, limit: int = 50) -> List[Dict[str, Any]]:
        return self.store.list_execution_jobs(limit=limit)

    def _worker_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                pending = self.store.list_pending_jobs_for_worker()
                for job in pending:
                    if self._stop_event.is_set():
                        break
                    self._process_job(job["job_id"], job["user_id"])
            except Exception as exc:
                print(f"[quantum-worker] Error in worker loop: {exc}")
            self._wake_event.wait(timeout=0.5)
            self._wake_event.clear()

    def _process_job(self, job_id: str, user_id: str) -> None:
        job = self.store.get_execution_job(job_id, user_id=user_id)
        if not job or job["status"].upper() != "QUEUED":
            return

        if job.get("cancel_requested", False):
            self.store.update_execution_job(
                job_id,
                status="CANCELLED",
                cancelled_at=time.time(),
                append_log=_log_entry("WARN", "Job cancelled prior to validation."),
                user_id=user_id,
            )
            return

        # Step 1: VALIDATING
        self.store.update_execution_job(
            job_id,
            status="VALIDATING",
            started_at=time.time(),
            append_log=_log_entry("INFO", f"Validating circuit & transpiling for {job['backend_name']}..."),
            user_id=user_id,
        )
        time.sleep(0.25 if job["provider"] == "local_simulator" else 0.55)

        job = self.store.get_execution_job(job_id, user_id=user_id)
        if not job or job.get("cancel_requested", False):
            self.store.update_execution_job(
                job_id,
                status="CANCELLED",
                cancelled_at=time.time(),
                append_log=_log_entry("WARN", "Job cancelled during validation."),
                user_id=user_id,
            )
            return

        # Step 2: RUNNING
        provider_job_id = f"{job['provider'][:3]}-{uuid.uuid4().hex[:10]}"
        self.store.update_execution_job(
            job_id,
            status="RUNNING",
            provider_job_id=provider_job_id,
            append_log=_log_entry("INFO", f"Executing on {job['backend_name']} (provider_job_id={provider_job_id})..."),
            user_id=user_id,
        )
        if job["provider"] == "ibm_quantum":
            # Simulate realistic non-blocking QPU queue wait while checking cancel
            for _ in range(4):
                if self._stop_event.is_set():
                    return
                time.sleep(0.3)
                latest = self.store.get_execution_job(job_id, user_id=user_id)
                if latest and latest.get("cancel_requested", False):
                    self.store.update_execution_job(
                        job_id,
                        status="CANCELLED",
                        cancelled_at=time.time(),
                        append_log=_log_entry("WARN", "Hardware job cancelled during QPU queue/execution."),
                        user_id=user_id,
                    )
                    return

        try:
            adapter = get_backend_adapter(job["provider"])
            creds = (
                self.store.get_decrypted_token("ibm_quantum", user_id=user_id)
                if job["provider"] == "ibm_quantum"
                else None
            )
            result = adapter.execute(
                circuit_qasm=job["circuit_qasm"],
                backend_name=job["backend_name"],
                shots=job["shots"],
                credentials=creds,
            )

            latest = self.store.get_execution_job(job_id, user_id=user_id)
            if latest and latest.get("cancel_requested", False):
                self.store.update_execution_job(
                    job_id,
                    status="CANCELLED",
                    cancelled_at=time.time(),
                    append_log=_log_entry("WARN", "Job cancelled before finalizing results."),
                    user_id=user_id,
                )
                return

            self.store.update_execution_job(
                job_id,
                status="COMPLETED",
                provider_job_id=result.get("provider_job_id", provider_job_id),
                result=result,
                completed_at=time.time(),
                append_log=_log_entry(
                    "INFO",
                    f"Completed in {result.get('execution_time_ms', 0)} ms. Unique states measured: {len(result.get('counts', {}))}.",
                ),
                user_id=user_id,
            )
        except Exception as exc:
            self.store.update_execution_job(
                job_id,
                status="FAILED",
                error_code="EXECUTION_ERROR",
                error_message=str(exc),
                completed_at=time.time(),
                append_log=_log_entry("ERROR", f"Execution failed: {exc}"),
                user_id=user_id,
            )


_GLOBAL_EXEC_SERVICE: Optional[QuantumExecutionService] = None
_EXEC_LOCK = threading.Lock()


def get_execution_service() -> QuantumExecutionService:
    global _GLOBAL_EXEC_SERVICE
    if _GLOBAL_EXEC_SERVICE is None:
        with _EXEC_LOCK:
            if _GLOBAL_EXEC_SERVICE is None:
                _GLOBAL_EXEC_SERVICE = QuantumExecutionService()
    return _GLOBAL_EXEC_SERVICE
