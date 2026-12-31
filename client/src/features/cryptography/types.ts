export type Category = 'kem' | 'signature' | 'key-agreement' | 'aead' | 'hash' | 'password-hash';
export type Status = 'draft' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export interface Implementation {
  managed?: boolean;
  manifest?: { artifactDigest: string; implementationId: string; version: string; classification: string; author: string;
    resources: { memoryMiB: number; timeoutSeconds: number }; dependencies: { name: string; version: string }[] };
  protocolWireVersion?: 1;
  workerTarget?: { os: string; architecture: string };
  id: string; algorithmId: string; name: string; category: Category; family: string;
  parameterSet: string; standardization: string; securityClaim: string; library: string;
  libraryVersion: string; language: string; operations: string[]; available: boolean;
  unavailableReason?: string; custom: boolean; sourceReference: string; sourceRevision: string;
  optimization: string; artifactSizes: Record<string, number | null>; contractVersion: 1;
}
export interface Configuration {
  implementationIds: string[]; baselineImplementationId?: string; operations: string[];
  warmup: number; iterations: number; repetitions: number; messageSizes: number[];
  randomizeOrder: boolean; inputSeed: number; timeoutSeconds: number;
  profiling?: Profiling;
  evaluation?: Evaluation;
  protocol?: ProtocolPlan;
}
export interface Profiling { mode: 'standard' | 'hardware' | 'memory'; hardwareTarget?: 'counters' | 'energy'; cpu?: number }
export type MeasurementState = 'available' | 'unsupported-platform' | 'unsupported-hardware' | 'permission-denied'
  | 'profiler-not-installed' | 'measurement-failed' | 'insufficient-resolution' | 'not-selected';
export interface CapabilityMetric {
  id: string; supported: boolean; unit?: string; reason?: string; status?: MeasurementState;
  group?: string; collector?: string; version?: string;
}
export interface CaseProfile {
  mode: Profiling['mode']; batchWallNs: number; timerControlNs: number;
  overhead: Record<string, number>; caseEnvironment: Record<string, unknown>;
  collectors: { id: string; version: string; scope: string; raw: Record<string, unknown>; metrics: {
    id: string; unit: MetricUnit; group: string; direction: MetricDirection; status: MeasurementState; reason: string; value: number | null;
  }[] }[];
}
export interface Experiment {
  id: string; ownerId: string; name: string; description: string;
  experimentType: 'benchmark' | 'security' | 'protocol'; configuration: Configuration; status: Status;
  rowVersion: number; createdAt: string; updatedAt: string; latestJobId?: string; module: 'cryptography';
}
export interface CreateExperiment {
  name: string; description?: string; experimentType: 'benchmark' | 'security' | 'protocol'; configuration: Configuration;
}
export interface Statistics {
  count: number; min: number; max: number; mean: number; median: number; stddev: number;
  variance: number; q1: number; q3: number; iqr: number; p90: number; p95: number; p99: number;
  confidenceInterval95: [number, number] | null;
  standardError?: number | null;
  coefficientOfVariation?: number | null;
  medianAbsoluteDeviation?: number;
  inferenceStatus?: string;
  stability?: string;
}
export interface OperationResult {
  implementationId: string; operation: string; messageBytes: number | null; repetition: number;
  samplesNs: number[]; cpuSamplesNs: number[]; statistics: Statistics; cpuStatistics: Statistics;
  operationsPerSecond: number; peakMemoryBytes: number | null; artifactSizes: Record<string, number>;
  successCount: number; failureCount: number;
  processId?: number; executionOrder?: number; warmupCount?: number;
  baselineRssBytes?: number | null; incrementalPeakRssBytes?: number | null;
  profiling?: CaseProfile;
}
export type MetricUnit = 'ns' | 'bytes' | 'ops/s' | 'count' | '%' | 'Hz' | 'ratio' | 'count/op' | 'J' | 'J/op' | 'W' | 'ops/J';
export type MetricDirection = 'lower' | 'higher' | 'neutral';
export interface RepetitionAggregate {
  implementationId: string; operation: string; messageBytes: number | null;
  repetitions: number; successCount: number; failureCount: number;
  metrics: Record<string, { unit: MetricUnit; direction: MetricDirection; availableRepetitions: number; statistics: Statistics | null }>;
}
export interface BaselineComparison {
  implementationId: string; baselineImplementationId: string; operation: string; messageBytes: number | null;
  metric: string; unit: MetricUnit; direction: MetricDirection;
  value: number | null; baseline: number | null; absoluteDifference: number | null;
  percentDifference: number | null; ratio: number | null; reason: string | null;
}
export interface Finding {
  test: string; implementationId: string;
  status: 'PASS' | 'FAIL' | 'POTENTIAL ISSUE' | 'INCONCLUSIVE' | 'NOT SUPPORTED' | 'NOT RUN';
  methodology: string; expected: string; observed: string; evidence: string; limitations: string; reference: string;
}
export interface Result {
  schemaVersion: 1 | 2 | 3 | 4 | 5; engineVersion: string; configuration: Configuration;
  environment: Record<string, unknown>; implementations: Implementation[];
  operationResults: OperationResult[]; correctnessResults: Finding[]; securityFindings: Finding[];
  startedAt: string; finishedAt: string;
  protocolResult?: ProtocolResult;
  securityEvaluation?: { findings: EvaluationFinding[] };
  methodologyVersion?: string; aggregates?: RepetitionAggregate[]; baselineComparisons?: BaselineComparison[];
  profiling?: { configuration: Profiling; capabilities: CapabilityMetric[] };
}
export type ActiveRun = { id: string; experimentId: string; name: string; status: 'queued' | 'running' | 'cancelling' };

export interface Job {
  id: string; experimentId?: string; status: Exclude<Status, 'draft'>;
  progress: { completed: number; total: number; operation?: string; connectionsCompleted?: number; connectionsFailed?: number; lastVerifiedTarget?: string };
  createdAt: string; startedAt?: string; finishedAt?: string; error?: string; logs: string[]; result?: Result;
}
export interface Capabilities {
  protocols?: ProtocolCapabilities;
  securityEvaluators?: EvaluationCapability[];
  engineVersion: string; metrics: CapabilityMetric[]; cpuAffinity?: number[];
  limits: { maxIterations: number; maxRepetitions: number; maxCases: number; maxSamples?: number; timeoutSeconds: number };
  workers: { total: number; active: number; available: number };
}
export interface Overview {
  registeredImplementations: number; completedExperiments: number; activeJobs: number;
  availableWorkers: number | null; recentExperiments: Experiment[];
  service: { enabled: boolean; connected: boolean };
}
export interface Comparison {
  items: { experiment: Experiment; result: Result }[]; comparable: boolean; workloadMatched?: boolean; warnings: string[];
}
export interface Registration {
  implementationId: string; name: string; version: string; description: string; researcher: string;
  sourceReference: string; license: string; language: string; contractVersion: 1;
  operations: string[]; sourceRevision: string;
}
export interface Validation {
  valid: boolean; executable: boolean; checks: { name: string; passed: boolean; message: string }[];
}
export type ExportFormat = 'protocol-summary.csv' | 'protocol-raw.csv' | 'protocol-traffic.csv' | 'protocol-resources.csv' | 'protocol-config.json' | 'security-findings.csv' | 'security-raw.csv' | 'json' | 'summary.csv' | 'raw.csv' | 'aggregates.csv' | 'baseline.csv' | 'profiling.csv' | 'environment.json' | 'report.html';

export type EvaluationID = 'conformance' | 'timing' | 'memory-safety' | 'robustness' | 'secret-handling' | 'hardware-security';
export interface Evaluation {
  tests: EvaluationID[]; samplesPerClass: number; robustnessCases: number; environment: 'local-reviewed-worker';
}
export interface EvaluationCapability {
  id: EvaluationID; title: string; version: string; supported: boolean; requirement: string; limitations: string;
  categories: string[]; implementationTypes: string[];
}
export interface TimingSeries {
  raw: [0 | 1, number][];
  statistics: { t: number | null; degreesOfFreedom: number | null; differenceNs: number;
    cohenD: number | null; confidenceInterval95Ns: [number, number] | null };
}
export interface EvaluationTrial extends Partial<TimingSeries> {
  repetition: number; outcome: 'completed' | 'timeout' | 'unexpected-exception' | 'process-exit';
  processId?: number;
  controls?: { positive: TimingSeries; negative: TimingSeries }; classes?: string; operation?: string; seed?: number;
  checks?: Finding[];
  cases?: { case: number; mutation: string; outcome: string; inputBytes: number | null;
    syntheticInputHex: string | null; publicInputSha256: string | null }[];
}
export interface EvaluationFinding {
  evaluator: EvaluationID; version: string; category: string; check?: 'native-zeroization';
  implementationId: string; implementationVersion: string; methodology: string;
  status: Finding['status'] | 'NO SIGNIFICANT EVIDENCE DETECTED';
  expected: string; observed: string; limitations: string; reference: string;
  trials: EvaluationTrial[];
}

export type ProtocolKind = 'tls' | 'key-establishment';
export type ProtocolScenario = 'single' | 'repeated' | 'concurrent' | 'resumed' | 'transfer';
export type ProtocolAuth = 'rsa' | 'ecdsa' | 'ed25519' | 'none';
export interface ProtocolPlan {
  kind: ProtocolKind; scenario: ProtocolScenario; groups: string[]; baseline: string; authentication: ProtocolAuth;
  network: 'loopback'; payloadBytes: number; connections: number; concurrency: number; resources: boolean;
}
export interface ProtocolCapabilities {
  adapters: { version: number; kind: ProtocolKind; name: string; scenarios: ProtocolScenario[] }[];
  tls: { version: string | null; groups: string[]; authentication: Exclude<ProtocolAuth, 'none'>[] };
  network: { id: string; supported: boolean; reason: string }[];
  unavailable: string[];
}
export interface NegotiatedTLS {
  group: string; version: 'TLSv1.3'; cipher: string; resumed: boolean;
  signatureScheme?: number; signatureBytes?: number; certificateMessageBytes?: number;
}
export interface ProtocolSample {
  status: 'completed' | 'failed';
  tcpNs?: number; establishmentNs?: number; handshakeNs?: number; serverHandshakeNs?: number;
  firstResponseNs?: number; applicationNs?: number; applicationBytes?: number; certificateDerBytes?: number | null;
  clientSentBytes?: number; serverSentBytes?: number; clientReceivedBytes?: number; serverReceivedBytes?: number;
  clientHandshakeBytes?: number; serverHandshakeBytes?: number; clientCpuNs?: number | null; serverCpuNs?: number | null;
  clientStages?: Record<string, number>; serverStages?: Record<string, number>; negotiated?: NegotiatedTLS;
}
export interface ProtocolParticipant { processId: number; baselineRssBytes: number | null; peakRssBytes: number | null }
export interface ProtocolTrial {
  target: string; repetition: number; samples: ProtocolSample[]; batchNs: number; completed: number; failed: number;
  connectionsPerSecond: number; client: ProtocolParticipant; server: ProtocolParticipant;
}
export interface ProtocolResult {
  adapterVersion: number; provider: string | null; participantMemoryScope: string; trafficScope: string; limitations: string[];
  trials: ProtocolTrial[]; summaries: { target: string; metrics: Record<string, Statistics> }[];
  comparisons: { target: string; baseline: string; metric: string; value: number; baselineValue: number; percentDifference: number | null }[];
}
