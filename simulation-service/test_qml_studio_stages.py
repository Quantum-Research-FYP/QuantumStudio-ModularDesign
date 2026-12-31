"""
End-to-end verification tests for QML Experiment Studio Stages 1-4.
"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from qml_studio import (
    HybridQuantumClassifier,
    QMLStudioClient,
    QuantumKernelEstimator,
    SklearnPipelineAdapter,
    VQCEstimator,
    get_framework_adapter,
)
from qml_studio.execution import IBMQuantumAdapter, LocalSimulatorAdapter, QuantumExecutionService
from qml_studio.models import TORCH_AVAILABLE
from storage.studio_store import StudioStore


class TestQMLStudioStages(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "test_studio.db")
        self.client = QMLStudioClient(db_path=self.db_path)

    def tearDown(self) -> None:
        if self.client.exec_service:
            self.client.exec_service.stop_worker()
        self.tmpdir.cleanup()

    @unittest.skipIf(TORCH_AVAILABLE, "The fallback is only active without PyTorch.")
    def test_hybrid_fallback_reports_missing_torch_dependency(self) -> None:
        with self.assertRaisesRegex(ImportError, "PyTorch is required for hybrid models"):
            HybridQuantumClassifier(input_dim=2)

    def test_stage1_and_stage2_fixed_split_compare_reproduce_lineage(self) -> None:
        # Stage 1 & 2: Register v1 and v2 in Dataset Registry
        ds_v1 = self.client.import_dataset(
            name="Moons Study",
            dataset_type="moons",
            n_samples=80,
            noise=0.1,
            normalization="minmax",
            test_split=0.25,
            split_seed=123,
        )
        self.assertEqual(ds_v1["version"], 1)
        self.assertEqual(ds_v1["split_config"]["split_seed"], 123)
        self.assertEqual(len(ds_v1["split_config"]["train_indices"]), 60)
        self.assertEqual(len(ds_v1["split_config"]["test_indices"]), 20)

        ds_v2 = self.client.import_dataset(
            name="Moons Study",
            dataset_type="moons",
            n_samples=80,
            noise=0.1,
            normalization="zscore",
            test_split=0.25,
            split_seed=123,
        )
        self.assertEqual(ds_v2["version"], 2)

        # Stage 1: Classical baseline + QML models on exact same fixed split
        c_run = self.client.run_classical_baseline(
            dataset_version_id=ds_v1["dataset_version_id"],
            estimator_key="random_forest",
            run_name="RF Baseline",
        )
        q_vqc = self.client.run_qml_model(
            dataset_version_id=ds_v1["dataset_version_id"],
            model_type="vqc",
            max_iter=12,
            run_name="VQC Simulator",
        )
        q_qke = self.client.run_qml_model(
            dataset_version_id=ds_v1["dataset_version_id"],
            model_type="qke",
            run_name="QKE Simulator",
        )

        self.assertEqual(c_run["status"], "COMPLETED")
        self.assertEqual(q_vqc["status"], "COMPLETED")
        self.assertEqual(q_qke["status"], "COMPLETED")
        self.assertGreaterEqual(c_run["metrics"]["test_accuracy"], 50.0)
        self.assertTrue(len(q_vqc["logs"]) >= 3)

        # Reopen run from fresh client instance pointing at same DB
        reopened_client = QMLStudioClient(db_path=self.db_path)
        try:
            reopened = reopened_client.get_run(q_vqc["run_id"])
            self.assertIsNotNone(reopened)
            self.assertEqual(reopened["dataset_version_id"], ds_v1["dataset_version_id"])
            self.assertEqual(reopened["metrics"]["test_accuracy"], q_vqc["metrics"]["test_accuracy"])

            # Compare runs on identical split
            cmp = reopened_client.compare_runs([c_run["run_id"], q_vqc["run_id"], q_qke["run_id"]])
            self.assertTrue(cmp["same_dataset_split"])
            self.assertEqual(len(cmp["runs"]), 3)

            # Stage 2: Manifest, Rerun & Lineage
            manifest = reopened_client.get_manifest(q_vqc["run_id"])
            self.assertEqual(manifest["split"]["split_seed"], 123)
            self.assertIn("packages", manifest["environment"])
            self.assertIn("manifest_hash", manifest)

            reproduced = reopened_client.rerun(q_vqc["run_id"])
            self.assertEqual(reproduced["rerun_of_run_id"], q_vqc["run_id"])
            self.assertEqual(reproduced["dataset_version_id"], ds_v1["dataset_version_id"])

            lineage = reopened_client.get_lineage(q_vqc["run_id"])
            node_types = {n["type"] for n in lineage["nodes"]}
            self.assertTrue({"dataset", "dataset_version", "run", "result", "rerun"}.issubset(node_types))
        finally:
            if reopened_client.exec_service:
                reopened_client.exec_service.stop_worker()

    def test_stage3_consistent_interfaces_and_pytorch_hybrid_training(self) -> None:
        ds = self.client.import_dataset(
            name="Hybrid XOR",
            dataset_type="xor",
            n_samples=60,
            noise=0.05,
            split_seed=7,
        )

        # Consistent BaseQMLModel interface across Sklearn, QML, and Hybrid PyTorch
        clf = SklearnPipelineAdapter(estimator_key="svm_rbf")
        vqc = VQCEstimator(max_iter=8, reps=1)
        qke = QuantumKernelEstimator(reps=1)
        hybrid = HybridQuantumClassifier(
            input_dim=ds["n_features"],
            hidden_dim=6,
            n_qubits=2,
            n_layers=1,
            encoding="angle",
            ansatz="RealAmplitudes",
            framework_adapter="pennylane",
            epochs=8,
            learning_rate=0.05,
        )

        # Track initial quantum weights to verify parameter-shift autograd updates them
        w_before = hybrid.quantum_layer.weights.detach().clone()

        for model in (clf, vqc, qke, hybrid):
            run = self.client.execute_model(model, ds["dataset_version_id"])
            self.assertEqual(run["status"], "COMPLETED")
            insp = model.inspect()
            self.assertIn("classical_components", insp)
            self.assertIn("quantum_components", insp)
            self.assertGreaterEqual(len(model.get_training_history()), 1)

        w_after = hybrid.quantum_layer.weights.detach().clone()
        delta = float((w_after - w_before).abs().sum().item())
        self.assertGreater(delta, 0.0, "QuantumLayer weights should update via parameter-shift autograd")

        h_insp = hybrid.inspect()
        self.assertEqual(h_insp["quantum_components"]["framework_adapter"], "pennylane")
        self.assertIn("OPENQASM 2.0", h_insp["quantum_components"]["circuit_qasm"])
        self.assertIsNotNone(get_framework_adapter("qiskit"))

    def test_stage4_async_quantum_execution_compat_creds_and_cancel(self) -> None:
        bell_qasm = """OPENQASM 2.0;
include "qelib1.inc";
qreg q[2];
creg c[2];
h q[0];
cx q[0],q[1];
measure q[0] -> c[0];
measure q[1] -> c[1];"""

        # 1. Compatibility check (pass & fail cases)
        ok_compat = self.client.check_compatibility(bell_qasm, "aer_simulator", shots=512)
        self.assertTrue(ok_compat["compatible"])

        bad_qasm = "OPENQASM 2.0;\ninclude \"qelib1.inc\";\nqreg q[2];\nry(theta_unbound) q[0];"
        bad_compat = self.client.check_compatibility(bad_qasm, "aer_simulator", shots=512)
        self.assertFalse(bad_compat["compatible"])

        # 2. Local Simulator async job queue
        sim_job = self.client.submit_quantum_job(
            circuit_qasm=bell_qasm,
            provider="local_simulator",
            backend_name="aer_simulator",
            shots=512,
        )
        done_sim = self.client.wait_for_job(sim_job["job_id"], timeout_s=10.0)
        self.assertEqual(done_sim["status"], "COMPLETED")
        self.assertEqual(sum(done_sim["result"]["counts"].values()), 512)
        self.assertTrue(len(done_sim["logs"]) >= 3)

        # 3. Credentials required before IBM Quantum submission
        with self.assertRaises(PermissionError):
            self.client.submit_quantum_job(
                circuit_qasm=bell_qasm,
                provider="ibm_quantum",
                backend_name="ibm_brisbane",
                shots=256,
            )

        # Save encrypted credentials & verify raw token is masked
        saved_cred = self.client.save_credentials(
            provider="ibm_quantum",
            token="valid-secret-ibm-token-9999",
            channel="ibm_quantum",
        )
        self.assertTrue(saved_cred["configured"])
        self.assertNotIn("secret-ibm-token", saved_cred["masked_token"])

        # Submit IBM Quantum hardware job & retrieve asynchronously
        ibm_job = self.client.submit_quantum_job(
            circuit_qasm=bell_qasm,
            provider="ibm_quantum",
            backend_name="ibm_brisbane",
            shots=256,
        )
        done_ibm = self.client.wait_for_job(ibm_job["job_id"], timeout_s=12.0)
        self.assertEqual(done_ibm["status"], "COMPLETED")
        self.assertEqual(sum(done_ibm["result"]["counts"].values()), 256)

        # 4. Submit & cancel an active IBM job
        cancel_target = self.client.submit_quantum_job(
            circuit_qasm=bell_qasm,
            provider="ibm_quantum",
            backend_name="ibm_fez",
            shots=256,
        )
        cancelled = self.client.cancel_job(cancel_target["job_id"])
        final_cancelled = self.client.wait_for_job(cancelled["job_id"], timeout_s=10.0)
        self.assertEqual(final_cancelled["status"], "CANCELLED")

    def test_stage5_quantum_aware_tuning_pareto_and_budget(self) -> None:
        ds = self.client.import_dataset(name="Tuning Moons", dataset_type="moons", n_samples=60, split_seed=11)
        study = self.client.tune(
            dataset_version_id=ds["dataset_version_id"],
            name="Bounded Pareto Search",
            max_trials=4,
            max_total_shots=6000,
            cost_objective="circuit_depth",
            seed=11,
        )
        self.assertEqual(study["status"], "COMPLETED")
        self.assertGreaterEqual(len(study["trials"]), 2)
        self.assertLessEqual(study["budget"]["shots_consumed"], 6000)
        self.assertTrue(len(study["pareto_trial_ids"]) >= 1)
        self.assertIsNotNone(study["best_screened_trial_id"])

    def test_stage6_workflow_dag_caching_and_rerun_on_different_dataset(self) -> None:
        ds1 = self.client.import_dataset(name="WF Dataset A", dataset_type="moons", n_samples=50, split_seed=1)
        ds2 = self.client.import_dataset(name="WF Dataset B", dataset_type="circles", n_samples=50, split_seed=2)

        wf = self.client.save_workflow(
            name="Reusable QML Pipeline",
            steps=[
                {"step_id": "prep", "name": "Preprocess", "step_type": "preprocess", "depends_on": [], "config": {"normalization": "minmax"}},
                {"step_id": "rf", "name": "RF Baseline", "step_type": "classical_baseline", "depends_on": ["prep"], "config": {"estimator_key": "random_forest"}},
                {"step_id": "vqc", "name": "VQC Train", "step_type": "qml_train", "depends_on": ["prep"], "config": {"model_type": "vqc", "max_iter": 8}},
                {"step_id": "eval", "name": "Evaluate", "step_type": "evaluate", "depends_on": ["rf", "vqc"], "config": {"auto_register_best": True}},
            ],
        )

        # First execution: fresh computation
        run1 = self.client.run_workflow(wf["workflow_id"], dataset_version_id=ds1["dataset_version_id"], use_cache=True)
        self.assertEqual(run1["status"], "COMPLETED")
        self.assertFalse(run1["step_states"]["rf"]["cache_hit"])
        self.assertIsNotNone(run1["step_states"]["eval"]["output"]["registered_model_version_id"])

        # Second execution on same dataset: steps should hit deterministic cache
        run2 = self.client.run_workflow(wf["workflow_id"], dataset_version_id=ds1["dataset_version_id"], use_cache=True)
        self.assertEqual(run2["status"], "COMPLETED")
        self.assertTrue(run2["step_states"]["rf"]["cache_hit"])
        self.assertTrue(run2["step_states"]["vqc"]["cache_hit"])

        # Third execution on different dataset: cache miss -> executes on ds2
        run3 = self.client.run_workflow(wf["workflow_id"], dataset_version_id=ds2["dataset_version_id"], use_cache=True)
        self.assertEqual(run3["status"], "COMPLETED")
        self.assertFalse(run3["step_states"]["rf"]["cache_hit"])
        self.assertEqual(run3["dataset_version_id"], ds2["dataset_version_id"])

    def test_stage7_model_registry_export_and_sync_async_inference(self) -> None:
        from qml_studio.registry import refresh_async_inference

        ds = self.client.import_dataset(name="Registry DS", dataset_type="moons", n_samples=60, split_seed=9)
        vqc_run = self.client.run_qml_model(ds["dataset_version_id"], model_type="vqc", max_iter=10)

        mv1 = self.client.register_model(run_id=vqc_run["run_id"], model_name="Moons VQC", stage="staging")
        self.assertEqual(mv1["version"], 1)
        self.assertEqual(mv1["run_id"], vqc_run["run_id"])

        promoted = self.client.promote_model(mv1["model_version_id"], stage="production")
        self.assertEqual(promoted["stage"], "production")

        bundle = self.client.export_model(mv1["model_version_id"])
        self.assertEqual(bundle["export_schema"], "qml-model-bundle-v1")
        self.assertIn("documented_interface", bundle)

        # Sync batch inference
        sync_inf = self.client.predict(mv1["model_version_id"], inputs=[[0.5, 1.1], [2.2, 0.3]], execution_mode="sync_local")
        self.assertEqual(sync_inf["status"], "COMPLETED")
        self.assertEqual(len(sync_inf["predictions"]), 2)
        self.assertGreaterEqual(sync_inf["latency_ms"], 0.0)

        # Async quantum inference routed via Stage 4 execution queue
        async_inf = self.client.predict(
            mv1["model_version_id"],
            inputs=[[0.5, 1.1]],
            execution_mode="async_quantum",
            provider="local_simulator",
            backend_name="aer_simulator",
            shots=256,
        )
        self.assertIsNotNone(async_inf["execution_job_id"])
        done_job = self.client.wait_for_job(async_inf["execution_job_id"], timeout_s=10.0)
        self.assertEqual(done_job["status"], "COMPLETED")
        refreshed = refresh_async_inference(async_inf["inference_id"], store=self.client.store, exec_service=self.client.exec_service)
        self.assertEqual(refreshed["status"], "COMPLETED")

    def test_stage8_team_rbac_quotas_audit_backups_and_health(self) -> None:
        st = self.client.store
        assert st is not None

        # Users, projects & RBAC
        user = st.create_user("alice@qmlstudio.local", "Alice Quantum", "editor")
        proj = st.create_project("Team Alpha", max_runs=250, max_shots=50000)
        st.set_project_member_role(proj["project_id"], user["user_id"], "editor")
        self.assertTrue(st.check_permission(proj["project_id"], user["user_id"], "editor"))
        self.assertFalse(st.check_permission(proj["project_id"], user["user_id"], "owner"))

        # Quotas & audit
        updated_proj = st.update_project_quotas(proj["project_id"], 300, 60000, 8, 512)
        self.assertEqual(updated_proj["max_runs"], 300)
        audits = st.list_audit_log(limit=20)
        self.assertTrue(any(a["action"] == "quota.updated" for a in audits))

        # Backups, storage & migrations
        backup = self.client.create_backup("Stage 8 Test Backup")
        self.assertTrue(len(backup["checksum"]) == 16)
        self.assertGreater(backup["size_bytes"], 0)

        health = self.client.platform_health()
        self.assertEqual(health["status"], "healthy")
        self.assertTrue(health["worker_alive"])
        self.assertGreaterEqual(len(health["storage"]["migrations"]), 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
