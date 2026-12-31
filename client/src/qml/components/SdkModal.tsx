import React, { useState } from 'react';
import { Code, Copy, Check, X, Terminal, Layers, GitBranch, Cpu, Server, Sliders, GitMerge, Package, Shield } from 'lucide-react';
import { DatasetResponse } from '../types';

interface SdkModalProps {
  isOpen: boolean;
  onClose: () => void;
  dataset: DatasetResponse | null;
  datasetName: string;
}

export const SdkModal: React.FC<SdkModalProps> = ({ isOpen, onClose, dataset, datasetName }) => {
  const [stageTab, setStageTab] = useState<'stage1' | 'stage2' | 'stage3' | 'stage4' | 'stage5' | 'stage6' | 'stage7' | 'stage8'>('stage1');
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const dsVersionId = dataset?.dataset_version_id || 'ds-moons-v1';
  const splitSeed = dataset?.split_config?.split_seed ?? 42;

  const snippets: Record<typeof stageTab, { title: string; subtitle: string; code: string }> = {
    stage1: {
      title: 'Stage 1 — QML Experiment Studio SDK',
      subtitle: 'Import a dataset with a fixed train/test split, run a scikit-learn baseline + QML model, and compare runs.',
      code: `from qml_studio import QMLStudioClient

# Connect to QML Studio (or omit base_url for local SQLite mode)
client = QMLStudioClient(base_url="http://localhost:8000")

# 1. Import dataset with a fixed, saved train/test split
dataset = client.import_dataset(
    name="${datasetName}",
    dataset_type="moons",
    n_samples=120,
    normalization="minmax",
    test_split=0.3,
    split_seed=${splitSeed},
)
ds_ver_id = dataset["dataset_version_id"]

# 2. Run classical scikit-learn baseline on the exact same split
classical_run = client.run_classical_baseline(
    dataset_version_id=ds_ver_id,
    estimator_key="svm_rbf",
    run_name="Classical SVC (RBF) Baseline",
)

# 3. Run QML Variational Classifier (VQC) on simulator using the exact same split
qml_run = client.run_qml_model(
    dataset_version_id=ds_ver_id,
    model_type="vqc",
    feature_map="ZZFeatureMap",
    ansatz="RealAmplitudes",
    max_iter=30,
)

# 4. Inspect & compare runs
comparison = client.compare_runs([classical_run["run_id"], qml_run["run_id"]])
print("Same split verified:", comparison["same_dataset_split"])
print("Best run:", comparison["best_run_id"])`
    },
    stage2: {
      title: 'Stage 2 — Dataset Registry & Reproducibility',
      subtitle: 'Inspect dataset versions, run manifests, lineage graphs, and reproduce any run from saved config.',
      code: `from qml_studio import QMLStudioClient

client = QMLStudioClient(base_url="http://localhost:8000")

# 1. List registered dataset versions & split metadata
versions = client.list_datasets()
for v in versions:
    print(v["dataset_version_id"], "hash=", v["data_hash"], "seed=", v["split_config"]["split_seed"])

# 2. Retrieve full Run Manifest (data hash, split indices hash, env, code hash)
runs = client.list_runs()
target_run_id = runs[0]["run_id"]
manifest = client.get_manifest(target_run_id)
print("Manifest hash:", manifest["manifest_hash"])
print("Environment:", manifest["environment"]["packages"])

# 3. Inspect full Lineage (Dataset -> Version/Split -> Run -> Result)
lineage = client.get_lineage(target_run_id)
print("Lineage edges:", lineage["edges"])

# 4. Reproduce the exact experiment from its saved configuration
reproduced = client.rerun(target_run_id)
print("Reproduced run:", reproduced["run_id"], "Test Acc:", reproduced["metrics"]["test_accuracy"])`
    },
    stage3: {
      title: 'Stage 3 — Classical & Hybrid PyTorch Model SDK',
      subtitle: 'Build and train a PyTorch HybridQuantumClassifier with parameter-shift QuantumLayer and inspect components.',
      code: `from qml_studio import (
    QMLStudioClient,
    HybridQuantumClassifier,
    SklearnPipelineAdapter,
)

client = QMLStudioClient(base_url="http://localhost:8000")
ds = client.get_dataset("${dsVersionId}")

# Consistent interface across classical pipelines and PyTorch hybrid models
hybrid = HybridQuantumClassifier(
    input_dim=ds["n_features"],
    hidden_dim=8,
    n_qubits=2,
    n_layers=2,
    encoding="angle",
    ansatz="RealAmplitudes",
    entanglement="linear",
    framework_adapter="qiskit",  # or "pennylane"
    epochs=20,
    learning_rate=0.04,
)

# Train and track via SDK (with parameter-shift gradients)
run = client.execute_model(
    model=hybrid,
    dataset_version_id=ds["dataset_version_id"],
    run_name="Hybrid PyTorch QNN (Parameter-Shift)",
)

# Inspect both classical PyTorch layers and quantum circuit components
inspection = hybrid.inspect()
print("Classical layers:", inspection["classical_components"])
print("Quantum circuit depth:", inspection["quantum_components"]["circuit_depth"])
print(inspection["quantum_components"]["circuit_ascii"])
print("Training curve epochs:", len(hybrid.get_training_history()))`
    },
    stage4: {
      title: 'Stage 4 — Async Quantum Execution Service',
      subtitle: 'Check circuit compatibility, manage encrypted IBM credentials, submit async jobs, and retrieve results.',
      code: `from qml_studio import QMLStudioClient

client = QMLStudioClient(base_url="http://localhost:8000")

qasm = """OPENQASM 2.0;
include "qelib1.inc";
qreg q[2];
creg c[2];
h q[0];
cx q[0],q[1];
measure q[0] -> c[0];
measure q[1] -> c[1];"""

# 1. Check circuit compatibility before queueing
compat = client.check_compatibility(qasm, backend_name="ibm_brisbane", shots=1024)
print("Compatible:", compat["compatible"], "Est. depth:", compat["estimated_transpiled_depth"])

# 2. Save & validate IBM Quantum credentials (stored encrypted, masked on read)
client.save_credentials(provider="ibm_quantum", token="valid-dev-token-1234", channel="ibm_quantum")

# 3. Submit async hardware job (persists in queue; safe to close notebook/browser)
job = client.submit_quantum_job(
    circuit_qasm=qasm,
    provider="ibm_quantum",
    backend_name="ibm_brisbane",
    shots=1024,
)
print("Submitted async job:", job["job_id"], "status:", job["status"])

# 4. Retrieve results later (or wait / cancel)
completed = client.wait_for_job(job["job_id"], timeout_s=15.0)
print("Counts:", completed["result"]["counts"])`
    },
    stage5: {
      title: 'Stage 5 — Quantum-Aware Tuning & Pareto Screening',
      subtitle: 'Run bounded multi-objective Optuna/Pareto search over circuit settings and screen top candidates before hardware.',
      code: `from qml_studio import QMLStudioClient

client = QMLStudioClient(base_url="http://localhost:8000")

study = client.tune(
    dataset_version_id="${dsVersionId}",
    name="Pareto VQC/QKE Search",
    max_trials=8,
    max_total_shots=10000,
    cost_objective="circuit_depth",
)
print("Pareto trials:", study["pareto_trial_ids"])
print("Hardware-screened winner:", study["best_screened_trial_id"])`
    },
    stage6: {
      title: 'Stage 6 — Reusable Workflow Automation (DAG + Cache)',
      subtitle: 'Define connected pipeline steps with dependencies and cached outputs, then rerun with a different dataset.',
      code: `from qml_studio import QMLStudioClient

client = QMLStudioClient(base_url="http://localhost:8000")

wf = client.save_workflow(
    name="QML Benchmark DAG",
    steps=[
        {"step_id": "prep", "name": "Preprocess", "step_type": "preprocess", "depends_on": [], "config": {"normalization": "minmax"}},
        {"step_id": "rf", "name": "RF Baseline", "step_type": "classical_baseline", "depends_on": ["prep"], "config": {"estimator_key": "random_forest"}},
        {"step_id": "vqc", "name": "VQC Train", "step_type": "qml_train", "depends_on": ["prep"], "config": {"model_type": "vqc", "max_iter": 20}},
        {"step_id": "eval", "name": "Compare & Register", "step_type": "evaluate", "depends_on": ["rf", "vqc"], "config": {"auto_register_best": True}},
    ],
)
wf_run = client.run_workflow(wf["workflow_id"], dataset_version_id="${dsVersionId}", use_cache=True)
print("Workflow status:", wf_run["status"])`
    },
    stage7: {
      title: 'Stage 7 — Model Registry & Batch / Async Quantum Inference',
      subtitle: 'Register versioned models with run/dataset lineage, promote to production, export bundles, and run inference.',
      code: `from qml_studio import QMLStudioClient

client = QMLStudioClient(base_url="http://localhost:8000")
runs = client.list_runs()

# Register & promote a model version
mv = client.register_model(run_id=runs[0]["run_id"], model_name="Moons Champion", stage="staging")
client.promote_model(mv["model_version_id"], stage="production")

# Sync batch inference
sync_res = client.predict(mv["model_version_id"], inputs=[[0.5, 1.2], [2.1, 0.4]], execution_mode="sync_local")
print("Sync predictions:", sync_res["predictions"], "Latency ms:", sync_res["latency_ms"])

# Async quantum inference routed through execution queue
q_res = client.predict(mv["model_version_id"], inputs=[[0.5, 1.2]], execution_mode="async_quantum", provider="local_simulator", backend_name="aer_simulator")`
    },
    stage8: {
      title: 'Stage 8 — Team & Platform Operations',
      subtitle: 'Check platform health, storage migrations, and trigger verified JSON snapshot backups.',
      code: `from qml_studio import QMLStudioClient

client = QMLStudioClient(base_url="http://localhost:8000")

health = client.platform_health()
print("Status:", health["status"], "Worker alive:", health["worker_alive"])
print("Migrations:", health["storage"]["migrations"])

backup = client.create_backup(label="Pre-Release Snapshot")
print("Backup ID:", backup["backup_id"], "Checksum:", backup["checksum"])`
    }
  };

  const active = snippets[stageTab];

  const handleCopy = () => {
    navigator.clipboard.writeText(active.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--color-scrim)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1100,
        padding: '1rem'
      }}
      onClick={onClose}
    >
      <div
        className="glass-panel"
        style={{ width: '100%', maxWidth: '860px', maxHeight: '88vh', display: 'flex', flexDirection: 'column', gap: '1rem', background: 'var(--color-surface)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div className="panel-title">
            <Terminal size={18} style={{ color: 'var(--primary)' }} />
            <span>QML Studio Python SDK (`qml_studio`)</span>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={onClose} style={{ padding: '0.25rem 0.45rem' }}>
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {[
            { id: 'stage1', label: '1. Studio', icon: Layers },
            { id: 'stage2', label: '2. Repro', icon: GitBranch },
            { id: 'stage3', label: '3. Hybrid', icon: Cpu },
            { id: 'stage4', label: '4. Exec', icon: Server },
            { id: 'stage5', label: '5. Tuning', icon: Sliders },
            { id: 'stage6', label: '6. Workflows', icon: GitMerge },
            { id: 'stage7', label: '7. Registry', icon: Package },
            { id: 'stage8', label: '8. Ops', icon: Shield }
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                className={`btn btn-sm ${stageTab === tab.id ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setStageTab(tab.id as any)}
              >
                <Icon size={13} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>
          <strong style={{ color: 'var(--color-text-primary)' }}>{active.title}</strong> — {active.subtitle}
        </div>

        <div style={{ position: 'relative', flex: 1, overflow: 'auto', borderRadius: '8px', border: '1px solid var(--color-border)', background: '#0f172a' }}>
          <button
            className="btn btn-secondary btn-sm"
            onClick={handleCopy}
            style={{ position: 'absolute', top: '0.6rem', right: '0.6rem', zIndex: 2, fontSize: '0.75rem' }}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? 'Copied' : 'Copy Code'}</span>
          </button>
          <pre style={{ margin: 0, padding: '1.1rem', color: '#e2e8f0', fontSize: '0.78rem', lineHeight: 1.55, fontFamily: 'var(--font-mono)', overflowX: 'auto' }}>
            <code>{active.code}</code>
          </pre>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.75rem', color: 'var(--color-text-muted)', flexWrap: 'wrap', gap: '0.5rem' }}>
          <span>Install locally: <code style={{ background: 'var(--color-surface-soft)', padding: '0.15rem 0.4rem', borderRadius: '4px' }}>pip install -e ./simulation-service</code></span>
          <span className="tag-chip primary"><Code size={12} /> Active Split Seed: {splitSeed}</span>
        </div>
      </div>
    </div>
  );
};
