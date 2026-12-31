from __future__ import annotations

import unittest
import threading
from types import SimpleNamespace
from typing import Any, Dict, List

from storage.studio_store import StudioStore


class _Cursor(list):
    def sort(self, key: str, direction: int) -> "_Cursor":
        super().sort(key=lambda doc: doc.get(key, 0), reverse=direction < 0)
        return self


class _MemoryCollection:
    def __init__(self) -> None:
        self.documents: List[Dict[str, Any]] = []

    @staticmethod
    def _matches(document: Dict[str, Any], query: Dict[str, Any]) -> bool:
        return all(document.get(key) == value for key, value in query.items())

    def replace_one(self, query: Dict[str, Any], replacement: Dict[str, Any], upsert: bool = False) -> None:
        for index, document in enumerate(self.documents):
            if self._matches(document, query):
                self.documents[index] = dict(replacement)
                return
        if upsert:
            self.documents.append(dict(replacement))

    def delete_many(self, query: Dict[str, Any]) -> None:
        self.documents = [doc for doc in self.documents if not self._matches(doc, query)]

    def insert_many(self, documents: List[Dict[str, Any]]) -> None:
        self.documents.extend(dict(doc) for doc in documents)

    def find_one(
        self, query: Dict[str, Any], sort: List[tuple[str, int]] | None = None
    ) -> Dict[str, Any] | None:
        matches = [dict(doc) for doc in self.documents if self._matches(doc, query)]
        if sort:
            for key, direction in reversed(sort):
                matches.sort(key=lambda doc: doc.get(key, 0), reverse=direction < 0)
        return matches[0] if matches else None

    def find(self, query: Dict[str, Any]) -> _Cursor:
        return _Cursor(dict(doc) for doc in self.documents if self._matches(doc, query))

    def insert_one(self, document: Dict[str, Any]) -> None:
        self.documents.append(dict(document))


def _store() -> StudioStore:
    store = StudioStore.__new__(StudioStore)
    store._lock = threading.RLock()
    store._db = SimpleNamespace(
        qml_tuning_studies=_MemoryCollection(),
        qml_tuning_trials=_MemoryCollection(),
        qml_workflow_runs=_MemoryCollection(),
        qml_workflows=_MemoryCollection(),
        qml_model_registry=_MemoryCollection(),
    )
    return store


class TestQMLStoreContracts(unittest.TestCase):
    def test_round_trips_current_study_and_trial_fields(self) -> None:
        store = _store()
        saved = store.save_tuning_study(
            {
                "study_id": "study-current",
                "name": "Current tuning search",
                "dataset_version_id": "dataset-v1",
                "search_space": {"model_type": ["vqc"]},
                "objectives": ["val_accuracy (maximize)", "circuit_depth (minimize)"],
                "budget": {"trials_executed": 1, "shots_consumed": 512},
                "sampler": "pareto_quasi_random_fallback",
                "status": "COMPLETED",
                "pareto_trial_ids": ["study-current-t1"],
                "best_screened_trial_id": "study-current-t1",
                "created_at": 1000,
                "completed_at": 1010,
            },
            [
                {
                    "trial_id": "study-current-t1",
                    "trial_number": 1,
                    "params": {"model_type": "vqc"},
                    "val_accuracy": 87.5,
                    "circuit_depth": 8,
                    "two_qubit_gates": 3,
                    "shots": 512,
                    "execution_time_ms": 12.5,
                    "is_pareto": True,
                    "screened_for_hardware": True,
                    "status": "COMPLETE",
                    "created_at": 1001,
                }
            ],
            user_id="test-user",
        )

        self.assertFalse(saved["is_legacy"])
        self.assertEqual(saved["name"], "Current tuning search")
        self.assertEqual(saved["dataset_version_id"], "dataset-v1")
        self.assertEqual(saved["pareto_trial_ids"], ["study-current-t1"])
        self.assertEqual(saved["budget"]["shots_consumed"], 512)
        self.assertEqual(saved["trials"][0]["val_accuracy"], 87.5)
        self.assertTrue(saved["trials"][0]["is_pareto"])
        self.assertTrue(saved["trials"][0]["screened_for_hardware"])

    def test_marks_old_studies_without_current_trial_metrics_as_legacy(self) -> None:
        store = _store()
        store._db.qml_tuning_studies.documents.append(
            {
                "user_id": "test-user",
                "study_id": "study-old",
                "study_name": "QML Tuning Study",
                "n_trials": 1,
                "created_at": 1000,
            }
        )
        store._db.qml_tuning_trials.documents.append(
            {
                "user_id": "test-user",
                "study_id": "study-old",
                "trial_id": "trial-old",
                "trial_number": 1,
                "metrics": {},
            }
        )

        studies = store.list_tuning_studies(user_id="test-user")

        self.assertEqual(len(studies), 1)
        self.assertTrue(studies[0]["is_legacy"])
        self.assertEqual(studies[0]["name"], "QML Tuning Study")
        self.assertEqual(studies[0]["n_trials"], 1)
        self.assertEqual(studies[0]["trials"], [])
        self.assertEqual(len(store._db.qml_tuning_trials.documents), 1)

    def test_workflow_run_retains_step_failure_diagnostics(self) -> None:
        store = _store()
        saved = store.save_workflow_run(
            {
                "wf_run_id": "wf-run-1",
                "workflow_id": "workflow-1",
                "workflow_name": "Pipeline",
                "dataset_version_id": "dataset-v1",
                "config_overrides": {},
                "status": "FAILED",
                "step_states": {
                    "evaluate": {
                        "step_id": "evaluate",
                        "name": "Evaluate & Register",
                        "step_type": "evaluate",
                        "depends_on": ["train"],
                        "status": "FAILED",
                        "error": "Model registration failed",
                        "duration_ms": 12,
                    }
                },
                "created_at": 1000,
                "duration_ms": 25,
                "completed_at": 1000.025,
            },
            user_id="test-user",
        )

        self.assertEqual(saved["wf_run_id"], "wf-run-1")
        self.assertEqual(saved["workflow_run_id"], "wf-run-1")
        self.assertEqual(saved["workflow_name"], "Pipeline")
        self.assertEqual(saved["dataset_version_id"], "dataset-v1")
        self.assertEqual(saved["step_states"]["evaluate"]["error"], "Model registration failed")
        self.assertEqual(saved["duration_ms"], 25)
        self.assertEqual(store.list_workflow_runs(user_id="test-user"), [saved])

    def test_normalizes_legacy_workflow_run_ids_and_names(self) -> None:
        store = _store()
        store._db.qml_workflows.documents.append(
            {
                "user_id": "test-user",
                "workflow_id": "workflow-old",
                "name": "Old pipeline",
            }
        )
        store._db.qml_workflow_runs.documents.append(
            {
                "user_id": "test-user",
                "workflow_run_id": "legacy-run",
                "workflow_id": "workflow-old",
                "status": "FAILED",
                "created_at": 1000,
            }
        )

        runs = store.list_workflow_runs(user_id="test-user")

        self.assertEqual(runs[0]["wf_run_id"], "legacy-run")
        self.assertEqual(runs[0]["workflow_name"], "Old pipeline")
        self.assertEqual(runs[0]["step_states"], {})

    def test_model_registration_persists_registry_metadata(self) -> None:
        store = _store()
        saved = store.register_model_version(
            model_name="Workflow Champion",
            model_family="hybrid",
            framework="pennylane",
            run_id="run-1",
            dataset_version_id="dataset-v1",
            manifest_hash="manifest-hash",
            metrics={"test_accuracy": 92.5},
            inspection={"quantum_components": {"n_qubits": 2}},
            artifact={"kind": "pytorch_hybrid_state"},
            stage="staging",
            description="Registered by workflow.",
            user_id="test-user",
        )

        self.assertEqual(saved["model_family"], "hybrid")
        self.assertEqual(saved["framework"], "pennylane")
        self.assertEqual(saved["manifest_hash"], "manifest-hash")
        self.assertEqual(saved["inspection"]["quantum_components"]["n_qubits"], 2)
        self.assertTrue(saved["model_id"].startswith("model-"))
        self.assertEqual(saved["version"], 1)

        next_version = store.register_model_version(
            model_name="Workflow Champion",
            model_family="hybrid",
            framework="pennylane",
            run_id="run-2",
            dataset_version_id="dataset-v1",
            metrics={},
            inspection={},
            artifact={"kind": "pytorch_hybrid_state"},
            user_id="test-user",
        )
        self.assertEqual(next_version["version"], 2)
        self.assertEqual(next_version["model_id"], saved["model_id"])


if __name__ == "__main__":
    unittest.main()
