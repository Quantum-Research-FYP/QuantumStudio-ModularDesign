export type TabType =
  | 'datalab'
  | 'encodinglab'
  | 'modellab'
  | 'ansatzdesigner'
  | 'ansatzsearch'
  | 'reuploading'
  | 'barrenplateau'
  | 'hardwarelab'
  | 'benchmark'
  | 'analysis'
  | 'experiments'
  | 'reports'
  | 'tuninglab'
  | 'workflowslab'
  | 'modelregistry'
  | 'platformops';

export type WorkflowPillar = 'data' | 'circuit' | 'training' | 'evaluation';

export interface ToastMessage {
  id: string;
  type: 'info' | 'success' | 'warning' | 'error';
  title?: string;
  message: string;
  duration?: number;
}

export interface TrainingStatsState {
  trainAcc: number;
  testAcc: number;
  loss: number;
  modelType: string;
  epochs?: number;
  timestamp: number;
}

export interface ResearchPreset {
  id: string;
  title: string;
  badge: string;
  category: string;
  pillColor: string;
  description: string;
  datasetConfig: DatasetConfig;
  targetTab: TabType;
  modelConfig?: Partial<ModelConfig>;
  specs: {
    qubits: number;
    encoding: string;
    ansatz?: string;
    hardware?: string;
  };
}

export interface DatasetConfig {
  dataset_type: 'moons' | 'circles' | 'blobs' | 'xor' | 'spiral' | 'linear' | 'iris' | 'breast_cancer' | 'wine' | 'digits' | 'custom_csv';
  n_samples: number;
  noise: number;
  normalization: 'minmax' | 'minmax_1' | 'minmax_symmetric' | 'zscore' | 'norm2' | 'none';
  n_features: number;
  test_split?: number;
  split_seed?: number;
  stratify?: boolean;
  dim_reduction?: 'pca' | 'select' | 'none';
}

export interface DatasetStatistics {
  min: number;
  max: number;
  mean: number;
  std: number;
}

export interface QuantumReadinessSpecs {
  n_qubits_angle: number;
  n_qubits_amplitude: number;
  hilbert_space_dim: number;
  angle_overflow_risk: boolean;
  l2_normalized: boolean;
  value_range_description: string;
  domain_min?: number;
  domain_max?: number;
}

export interface CSVParsedPreview {
  columns: string[];
  num_rows_estimated: number;
  numeric_columns: string[];
  categorical_columns: string[];
  suggested_target: string | null;
  sample_rows: Record<string, any>[];
}

export interface SplitConfig {
  test_split: number;
  split_seed: number;
  stratify: boolean;
  train_indices: number[];
  test_indices: number[];
}

export interface DatasetResponse {
  dataset_version_id?: string;
  dataset_id?: string;
  name?: string;
  version?: number;
  data_hash?: string;
  split_config?: SplitConfig;
  preprocessing_config?: Record<string, any>;
  X: number[][];
  y: number[];
  train_X: number[][];
  train_y: number[];
  test_X: number[][];
  test_y: number[];
  feature_names: string[];
  class_labels: number[];
  summary_stats?: Record<string, DatasetStatistics>;
  quantum_specs?: QuantumReadinessSpecs;
  explained_variance_ratio?: number | null;
  label_mapping?: Record<string, number>;
  raw_preview?: Array<Record<string, any>>;
  class_distribution?: Record<string, number>;
}

export interface RegisteredDatasetVersion {
  dataset_version_id: string;
  dataset_id: string;
  name: string;
  version: number;
  source_type: string;
  data_hash: string;
  n_samples: number;
  n_features: number;
  n_classes: number;
  feature_names: string[];
  class_labels: number[];
  preprocessing_config: Record<string, any>;
  split_config: SplitConfig;
  parent_version_id?: string | null;
  run_count: number;
  created_at: number;
  X?: number[][];
  y?: number[];
  X_train?: number[][];
  y_train?: number[];
  X_test?: number[][];
  y_test?: number[];
  summary_stats?: Record<string, DatasetStatistics>;
  quantum_specs?: QuantumReadinessSpecs;
}

export interface EncodingConfig {
  encoding_type:
    | 'angle'
    | 'angle_rx'
    | 'angle_rz'
    | 'amplitude'
    | 'dense'
    | 'basis'
    | 'phase'
    | 'zz_feature_map'
    | 'z_feature_map'
    | 'pauli_feature_map'
    | 'iqp'
    | 'hamiltonian';
  reps: number;
  entanglement: 'linear' | 'full' | 'circular';
}

export interface QuantumStateVector {
  amplitudes: { state: string; real: number; imag: number; probability: number }[];
  n_qubits: number;
}

export interface ModelConfig {
  model_type: 'qke' | 'vqc' | 'qnn' | 'classical' | 'hybrid';
  ansatz: 'RealAmplitudes' | 'EfficientSU2' | 'TwoLocal' | 'PauliTwoLocal';
  feature_map: 'ZZFeatureMap' | 'ZFeatureMap' | 'PauliFeatureMap';
  reps: number;
  entanglement: 'linear' | 'full' | 'circular';
  optimizer: 'COBYLA' | 'SPSA' | 'ADAM';
  max_iter: number;
  learning_rate: number;
  classical_estimator?: string;
  hidden_dim?: number;
  n_qubits?: number;
  encoding?: string;
  framework_adapter?: 'qiskit' | 'pennylane';
}

export interface TrainingProgress {
  epoch: number;
  loss: number;
  accuracy: number;
}

export interface HardwareConfig {
  backend: 'aer_simulator' | 'fake_manila' | 'fake_quito' | 'fake_brisbane' | 'statevector_simulator';
  shots: number;
  optimization_level: number;
  noise_model: 'none' | 'depolarizing' | 'thermal' | 'readout';
  error_rate: number;
}

export interface TranspilationResult {
  depth: number;
  total_gates: number;
  cnot_count: number;
  single_qubit_gates: number;
  estimated_fidelity: number;
  circuit_ascii: string;
}

export interface ConfusionMatrixData {
  matrix: number[][];
  accuracy: number;
  precision: number;
  recall: number;
  f1_score: number;
}

export interface BarrenPlateauPoint {
  qubits: number;
  variance: number;
  gradient_mean: number;
  real_qiskit?: boolean;
  note?: string | null;
}

export interface AnsatzCandidate {
  name: string;
  type: string;
  reps: number;
  entanglement: string;
  depth: number;
  parameters: number;
  expressibility: number;
  entangling_capability: number;
  trainability_score: number;
  hardware_score: number;
}

export interface BenchmarkResult {
  model: string;
  type: 'Quantum' | 'Classical';
  train_accuracy: number;
  test_accuracy: number;
  f1_score: number;
  train_time_ms: number;
  n_parameters: number;
  advantage_score?: number;
}

export interface EncodingCostItem {
  id: string;
  name: string;
  qubits: number;
  depth: number;
  single_qubit_gates: number;
  two_qubit_gates: number;
  total_gates: number;
  state_prep_overhead: string;
  noise_exposure: number;
  main_concern: string;
  scaling_qubits: string;
  scaling_depth: string;
  recommended_use: string;
  description: string;
}

export interface EncodingCostResponse {
  n_features: number;
  input_features: number[];
  encodings: EncodingCostItem[];
  optimal_for_nisq: string;
  optimal_for_qubit_count: string;
  synthesis_summary: string;
}

export interface ReuploadingComparisonResponse {
  standard_vqc: {
    architecture: string;
    layers: number;
    parameter_count: number;
    circuit_depth: number;
    total_gates: number;
    two_qubit_gates: number;
    final_train_accuracy: number;
    final_test_accuracy: number;
    final_loss: number;
    gradient_variance: number;
    noise_sensitivity: number;
    expressibility_score: number;
    history: TrainingProgress[];
  };
  data_reuploading: {
    architecture: string;
    layers: number;
    parameter_count: number;
    circuit_depth: number;
    total_gates: number;
    two_qubit_gates: number;
    final_train_accuracy: number;
    final_test_accuracy: number;
    final_loss: number;
    gradient_variance: number;
    noise_sensitivity: number;
    expressibility_score: number;
    history: TrainingProgress[];
  };
  scientific_takeaway: string;
}

export interface LogEntry {
  ts: string;
  level: string;
  message: string;
}

export interface ModelInspection {
  model_family: string;
  model_name: string;
  framework: string;
  classical_components?: Array<Record<string, any>> | null;
  quantum_components?: {
    layer_name?: string;
    feature_map?: string;
    ansatz?: string;
    encoding?: string;
    entanglement?: string;
    framework_adapter?: string;
    n_qubits?: number;
    n_layers?: number;
    reps?: number;
    circuit_depth?: number;
    gate_counts?: Record<string, number>;
    total_gates?: number;
    two_qubit_gates?: number;
    circuit_qasm?: string;
    circuit_ascii?: string;
  } | null;
  parameter_count?: number | null;
  trainable_classical_params?: number;
  trainable_quantum_params?: number;
}

export interface ExperimentEntity {
  id: string;
  run_id?: string;
  name: string;
  research_question: string;
  hypothesis: string;
  dataset_id?: string | null;
  dataset_version_id?: string | null;
  dataset_name: string;
  split_seed?: number | null;
  model_family?: 'classical' | 'qml' | 'hybrid' | string;
  model_type: string;
  model_name?: string;
  framework?: string;
  n_qubits: number;
  depth: number;
  ansatz: string;
  encoding: string;
  optimizer: string;
  backend: string;
  shots: number;
  random_seed: number;
  config?: Record<string, any>;
  status: 'DRAFT' | 'CONFIGURED' | 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'ANALYZED' | 'PUBLISHED' | 'FAILED' | 'CANCELLED';
  created_at: number;
  started_at?: number | null;
  completed_at?: number | null;
  training_history?: TrainingProgress[];
  logs?: LogEntry[];
  model_inspection?: ModelInspection | null;
  manifest?: Record<string, any>;
  rerun_of_run_id?: string | null;
  execution_job_id?: string | null;
  metrics?: {
    train_accuracy: number;
    test_accuracy: number;
    f1_score?: number;
    precision?: number;
    recall?: number;
    final_loss: number;
    gradient_variance: number;
    circuit_depth: number;
    total_gates: number;
    two_qubit_gates: number;
    parameter_count?: number | null;
    train_time_ms?: number;
    execution_time_ms: number;
  };
}

export interface LineageGraph {
  run_id: string;
  dataset_version_id?: string | null;
  nodes: Array<{
    id: string;
    type: string;
    label: string;
    meta?: Record<string, any>;
  }>;
  edges: Array<{
    from: string;
    to: string;
    relation: string;
  }>;
  reproduced_children: string[];
}

export interface QuantumBackendInfo {
  backend_name: string;
  provider: 'local_simulator' | 'ibm_quantum';
  display_name: string;
  max_qubits: number;
  native_basis_gates: string[];
  simulator: boolean;
  status: string;
  queue_depth: number;
  noise_rate: number;
}

export interface CompatibilityReport {
  compatible: boolean;
  backend_name: string;
  provider?: string;
  native_basis_gates?: string[];
  estimated_transpiled_depth?: number;
  errors: string[];
  warnings: string[];
  checks: Array<{ check: string; passed: boolean; detail: string }>;
  circuit_stats?: Record<string, any>;
}

export interface ExecutionJobRecord {
  job_id: string;
  run_id?: string | null;
  provider: string;
  backend_name: string;
  circuit_qasm: string;
  circuit_metadata: Record<string, any>;
  compatibility: CompatibilityReport;
  shots: number;
  status: 'QUEUED' | 'VALIDATING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  provider_job_id?: string | null;
  logs: LogEntry[];
  result?: {
    counts: Record<string, number>;
    probabilities: Record<string, number>;
    shots: number;
    n_qubits: number;
    depth: number;
    backend_used: string;
    execution_time_ms: number;
  } | null;
  error_code?: string | null;
  error_message?: string | null;
  cancel_requested: boolean;
  created_at: number;
  updated_at: number;
  started_at?: number | null;
  completed_at?: number | null;
  cancelled_at?: number | null;
}

export interface CredentialsStatus {
  provider: string;
  configured: boolean;
  masked_token?: string;
  channel?: string;
  instance?: string | null;
  mode?: string;
  validated?: boolean;
  validation_message?: string;
  updated_at?: number;
}

export interface MultiLevelExplanation {
  circuit_level: {
    title: string;
    explanation: string;
    gate_breakdown: string;
  };
  model_level: {
    title: string;
    explanation: string;
    trainability_verdict: string;
  };
  hardware_level: {
    title: string;
    explanation: string;
    noise_exposure_verdict: string;
  };
  research_level: {
    title: string;
    explanation: string;
    formal_conclusion: string;
  };
}

export interface AcademicReport {
  title: string;
  date_generated: string;
  sections: { num: number; heading: string; content: string }[];
  full_markdown: string;
}

// === STAGE 5: QUANTUM-AWARE TUNING ===
export interface TuningTrial {
  trial_id: string;
  study_id: string;
  trial_number: number;
  params: Record<string, any>;
  val_accuracy: number;
  circuit_depth: number;
  shots: number;
  execution_time_ms: number;
  two_qubit_gates: number;
  is_pareto: boolean;
  screened_for_hardware: boolean;
  run_id?: string | null;
  status: string;
  created_at: number;
}

export interface TuningStudy {
  study_id: string;
  name: string;
  dataset_version_id: string;
  search_space: Record<string, any[]>;
  objectives: string[];
  budget: Record<string, any>;
  sampler: string;
  status: string;
  pareto_trial_ids: string[];
  best_screened_trial_id?: string | null;
  trials: TuningTrial[];
  created_at: number;
  completed_at?: number | null;
  is_legacy?: boolean;
  n_trials?: number;
}

// === STAGE 6: WORKFLOW AUTOMATION ===
export interface WorkflowStepDef {
  step_id: string;
  name: string;
  step_type: 'preprocess' | 'classical_baseline' | 'qml_train' | 'hybrid_train' | 'tune' | 'evaluate';
  depends_on: string[];
  config: Record<string, any>;
}

export interface WorkflowDef {
  workflow_id: string;
  name: string;
  description: string;
  steps: WorkflowStepDef[];
  created_at: number;
  updated_at: number;
}

export interface WorkflowStepState {
  step_id: string;
  name: string;
  step_type: string;
  depends_on: string[];
  status: string;
  cache_hit: boolean;
  cache_key?: string;
  run_id?: string | null;
  output?: Record<string, any>;
  error?: string;
  duration_ms: number;
}

export interface WorkflowRunRecord {
  wf_run_id: string;
  workflow_id: string;
  workflow_name: string;
  dataset_version_id?: string | null;
  config_overrides: Record<string, any>;
  status: string;
  step_states: Record<string, WorkflowStepState>;
  created_at: number;
  completed_at?: number | null;
}

// === STAGE 7: MODEL REGISTRY & INFERENCE ===
export interface RegisteredModelVersion {
  model_version_id: string;
  model_id: string;
  model_name: string;
  version: number;
  stage: 'staging' | 'production' | 'archived';
  model_family: string;
  framework: string;
  run_id: string;
  dataset_version_id?: string | null;
  manifest_hash?: string | null;
  metrics: Record<string, any>;
  inspection: ModelInspection;
  input_schema?: {
    n_features?: number;
    feature_names?: string[];
  };
  description?: string;
  created_at: number;
}

export interface InferenceLogRecord {
  inference_id: string;
  model_version_id: string;
  model_name: string;
  version: number;
  execution_mode: 'sync_local' | 'async_quantum';
  execution_job_id?: string | null;
  batch_size: number;
  inputs?: number[][];
  latency_ms: number;
  status: string;
  predictions: number[];
  probabilities: number[][];
  error_message?: string | null;
  quantum_job?: ExecutionJobRecord;
  created_at: number;
}

// === STAGE 8: TEAM & PLATFORM OPERATIONS ===
export interface PlatformOpsOverview {
  health: {
    status: string;
    db_latency_ms: number;
    worker_alive: boolean;
    active_jobs: number;
    failed_jobs_recent: number;
    storage: {
      storage_engine: string;
      db_name?: string;
      db_path?: string;
      journal_mode?: string;
      size_bytes?: number;
      size_mb: number;
      table_counts: Record<string, number>;
      migrations: Array<{ migration_id: string; description: string; applied_at: number }>;
    };
    frameworks: Record<string, boolean>;
  };
  users: Array<{ user_id: string; email: string; display_name: string; global_role: string; created_at: number }>;
  projects: Array<{
    project_id: string;
    name: string;
    description: string;
    max_runs: number;
    max_shots: number;
    max_concurrent_jobs: number;
    max_storage_mb: number;
    members: Array<{ user_id: string; role: string; email?: string; display_name?: string }>;
    usage?: { runs_used: number; shots_used: number; active_jobs: number; storage_mb: number };
  }>;
  audit_logs: Array<{
    audit_id: string;
    actor_user_id?: string;
    project_id?: string | null;
    action: string;
    entity_type?: string;
    entity_id?: string;
    detail?: Record<string, any>;
    created_at: number;
  }>;
  backups: Array<{
    backup_id: string;
    label: string;
    checksum?: string | null;
    size_bytes: number;
    table_counts?: Record<string, number>;
    created_by: string;
    created_at: number;
  }>;
  deployment_modes: Array<{
    mode: string;
    services: string;
    storage: string;
    command: string;
  }>;
}
