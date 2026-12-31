import React, { useState, useEffect, useCallback, useRef } from 'react';
import { api } from '../services/api';
import {
  QuantumBackendInfo,
  CompatibilityReport,
  ExecutionJobRecord,
  CredentialsStatus,
  TabType,
} from '../types';
import {
  Server, Zap, RefreshCw, ShieldCheck, AlertTriangle, XCircle, Key, Trash2, Terminal,
  CheckCircle2, Clock, Ban, HelpCircle, Info, Lightbulb, X as CloseIcon, ArrowRight, Cpu,
} from 'lucide-react';
import { useToast } from '../context/ToastContext';

interface HardwareLabProps {
  initialCircuitQasm?: string;
  onNavigateTab?: (tab: TabType) => void;
  advanced?: boolean;
}

/* ───────────────────────────── Content ───────────────────────────── */

const PRIMARY = 'var(--primary, var(--color-primary))';
const MUTED = 'var(--text-muted, var(--color-text-muted))';
const GREEN = 'var(--emerald, var(--color-green-text))';
const RED = 'var(--coral, var(--color-red-text))';
const AMBER = 'var(--amber, var(--color-gold-text))';
const ACTIVE_STATUSES = ['QUEUED', 'VALIDATING', 'RUNNING'];

const DEFAULT_BELL_QASM = `OPENQASM 2.0;
include "qelib1.inc";
qreg q[2];
creg c[2];
h q[0];
cx q[0],q[1];
measure q[0] -> c[0];
measure q[1] -> c[1];`;

const SAMPLE_VQC_QASM = `OPENQASM 2.0;
include "qelib1.inc";
qreg q[2];
creg c[2];
ry(1.04720) q[0];
ry(2.09440) q[1];
cx q[0],q[1];
ry(0.45000) q[0];
rz(-0.32000) q[1];
cx q[0],q[1];
measure q[0] -> c[0];
measure q[1] -> c[1];`;

const EXAMPLES = [
  { id: 'bell', label: 'Bell pair', qasm: DEFAULT_BELL_QASM, desc: 'Two qubits linked together (entangled). You should see roughly half 00 and half 11, and almost never 01 or 10.' },
  { id: 'vqc', label: 'Sample VQC circuit', qasm: SAMPLE_VQC_QASM, desc: 'A small trainable-style circuit with rotations and entangling gates. The outcomes depend on the angles.' },
];

const STATUS_LABELS: Record<string, string> = {
  QUEUED: 'Queued', VALIDATING: 'Checking', RUNNING: 'Running', COMPLETED: 'Completed', FAILED: 'Failed', CANCELLED: 'Cancelled',
};

const BACKEND_HELP: Record<string, string> = {
  aer_simulator: 'An ideal simulator with no hardware noise. Results match theory apart from random shot noise.',
  statevector_simulator: 'Computes exact probabilities with no shot noise. Good for checking what a circuit should do.',
  noisy_simulator: 'Simulates hardware errors so results look more like a real quantum device.',
};

const TIPS: Record<string, string> = {
  mode: 'Beginner hides the circuit editor, advanced credential fields and logs until you need them. Advanced shows everything.',
  provider: 'Where the circuit runs: a simulator on your server, or real IBM quantum hardware through your IBM account.',
  backend: 'The specific simulator or quantum computer that runs the circuit.',
  shots: 'How many times the circuit is run and measured. More shots give smoother percentages but take longer.',
  circuit: 'The circuit written as text in OpenQASM, a standard language for quantum circuits. Use an example or paste your own.',
  qubits: 'A qubit is the quantum version of a bit. The backend must have at least as many qubits as your circuit uses.',
  measure: 'A measurement turns a qubit into a 0 or 1 you can read. A circuit without measurements returns no results.',
  compat: 'Checks that the backend can run your circuit (size, supported gates and so on) before you submit it.',
  submit: 'Sends the circuit to the job queue. It runs in the background, so you can keep working while you wait.',
  queue: 'Every job you submit is saved here with its status and submission time. Jobs stay in the list after you close the page.',
  status: 'Queued means waiting, Checking and Running mean in progress, and Completed, Failed or Cancelled mean it is finished. Cancelling a running live IBM job only records a local request; it cannot stop work already submitted to IBM.',
  results: 'Each row is a possible measurement outcome and how often it occurred across all shots.',
  creds: 'Your IBM Quantum account details. They are needed only for real IBM hardware, not for the local simulators.',
  token: 'A secret key from your IBM Quantum account that proves the jobs are yours. It is sent to your backend server and stored there.',
  channel: 'Which type of IBM account you use. Most users keep the default.',
  instance: 'Optional. Selects a specific IBM hub, group and project, or a cloud instance, to run jobs under.',
  logs: 'Messages recorded while the job was validated and executed.',
};

/* ───────────────────────────── Helpers ───────────────────────────── */

const analyzeQasm = (q: string) => {
  const qregs = [...q.matchAll(/qreg\s+\w+\s*\[\s*(\d+)\s*\]/g)];
  const q3 = [...q.matchAll(/qubit\s*\[\s*(\d+)\s*\]/g)];
  const qubits = [...qregs, ...q3].reduce((s, m) => s + Number(m[1]), 0);
  const lines = q.split('\n').map((l) => l.trim()).filter(Boolean);
  const gates = lines.filter((l) => /^[a-z][a-z0-9_]*(\(.*\))?\s+[a-z]/i.test(l) && !/^(OPENQASM|include|qreg|creg|qubit|bit|measure|barrier|gate|if|reset)\b/i.test(l)).length;
  const twoQ = lines.filter((l) => /^(cx|cz|cy|ch|swap|crx|cry|crz|cp|ccx|rzz)\b/i.test(l)).length;
  return {
    empty: !q.trim(), qubits, gates, twoQ,
    hasMeasure: /\bmeasure\b/.test(q),
    version: /OPENQASM\s+3/.test(q) ? '3.0' : /OPENQASM\s+2/.test(q) ? '2.0' : null,
  };
};

const statusColor = (status: string) => {
  if (status === 'COMPLETED') return GREEN;
  if (status === 'FAILED') return RED;
  if (status === 'CANCELLED') return AMBER;
  return PRIMARY;
};

const formatJobTimestamp = (timestamp: number): string => {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—';
  const date = new Date(timestamp * 1000);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
};

const errorHint = (code?: string | null, msg?: string | null): string | null => {
  const t = `${code || ''} ${msg || ''}`.toLowerCase();
  if (t.includes('credential') || t.includes('token') || t.includes('auth')) return 'Check your IBM credentials (key button at the top of the page).';
  if (t.includes('qubit')) return 'Your circuit may use more qubits than this backend has. Try a smaller circuit or a larger backend.';
  if (t.includes('gate') || t.includes('basis')) return 'The circuit may use a gate this backend does not support. Run "Check compatibility" for details.';
  if (t.includes('qasm') || t.includes('parse') || t.includes('syntax')) return 'The circuit text could not be read. Try one of the examples to see the expected format.';
  return null;
};

/* ───────────────────────────── Small UI components ───────────────────────────── */

const InfoTip: React.FC<{ tip: string; label?: string }> = ({ tip, label }) => {
  const [open, setOpen] = useState(false);
  const text = TIPS[tip];
  if (!text) return null;
  return (
    <span style={{ position: 'relative', display: 'inline-flex', marginLeft: '0.35rem', verticalAlign: 'middle' }} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button" aria-label={`Help${label ? `: ${label}` : ''}`} aria-expanded={open}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
        style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'help', display: 'inline-flex', color: MUTED }}
      >
        <HelpCircle size={14} />
      </button>
      {open && (
        <span role="tooltip" style={{ position: 'absolute', top: '135%', left: '50%', transform: 'translateX(-50%)', zIndex: 60, width: 240, maxWidth: '70vw', padding: '0.55rem 0.75rem', borderRadius: 8, textAlign: 'left', background: 'var(--color-surface)', border: '1px solid var(--color-border-strong)', boxShadow: '0 6px 24px var(--color-shadow)', fontSize: '0.78rem', lineHeight: 1.45, color: 'var(--color-text-primary)', fontWeight: 400, textTransform: 'none' }}>
          {text}
        </span>
      )}
    </span>
  );
};

const FieldLabel: React.FC<{ tip?: string; children: React.ReactNode; right?: React.ReactNode }> = ({ tip, children, right }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem', gap: '0.5rem' }}>
    <div style={{ display: 'flex', alignItems: 'center' }}>
      <label className="form-label" style={{ margin: 0 }}>{children}</label>
      {tip && <InfoTip tip={tip} label={typeof children === 'string' ? children : undefined} />}
    </div>
    {right}
  </div>
);

const Notice: React.FC<{ tone: 'warn' | 'ok' | 'info'; children: React.ReactNode; action?: React.ReactNode }> = ({ tone, children, action }) => {
  const color = tone === 'warn' ? 'var(--color-gold-text)' : tone === 'ok' ? 'var(--color-green-text)' : 'var(--color-primary)';
  const Icon = tone === 'warn' ? AlertTriangle : tone === 'ok' ? CheckCircle2 : Info;
  return (
    <div role={tone === 'warn' ? 'alert' : 'status'} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', padding: '0.55rem 0.75rem', borderRadius: 8, border: `1px solid ${color}`, background: 'var(--color-surface-soft)', fontSize: '0.8rem' }}>
      <Icon size={16} style={{ color, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 160, color: 'var(--color-text-primary)' }}>{children}</div>
      {action}
    </div>
  );
};

/* ───────────────────────────── Component ───────────────────────────── */

export const HardwareLab: React.FC<HardwareLabProps> = ({ initialCircuitQasm, onNavigateTab, advanced = false }) => {
  const { showToast } = useToast();
  const [showGuide, setShowGuide] = useState<boolean>(true);
  const [backends, setBackends] = useState<QuantumBackendInfo[]>([]);
  const [backendsOffline, setBackendsOffline] = useState<boolean>(false);
  const [provider, setProvider] = useState<'local_simulator' | 'ibm_quantum'>('local_simulator');
  const [backendName, setBackendName] = useState<string>('aer_simulator');
  const [shots, setShots] = useState<number>(1024);
  const [circuitQasm, setCircuitQasm] = useState<string>(initialCircuitQasm || DEFAULT_BELL_QASM);
  const [fromModel, setFromModel] = useState<boolean>(!!(initialCircuitQasm && initialCircuitQasm.trim()));

  const [compatReport, setCompatReport] = useState<CompatibilityReport | null>(null);
  const [checkingCompat, setCheckingCompat] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [confirmQpu, setConfirmQpu] = useState<boolean>(false);

  const [jobs, setJobs] = useState<ExecutionJobRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [submittedJob, setSubmittedJob] = useState<ExecutionJobRecord | null>(null);
  const [jobFilter, setJobFilter] = useState<'all' | 'active' | 'completed' | 'failed'>('all');
  const [showAllOutcomes, setShowAllOutcomes] = useState<boolean>(false);

  const [credStatus, setCredStatus] = useState<CredentialsStatus>({ provider: 'ibm_quantum', configured: false });
  const [ibmTokenInput, setIbmTokenInput] = useState<string>('');
  const [ibmChannel, setIbmChannel] = useState<string>('ibm_quantum');
  const [ibmInstance, setIbmInstance] = useState<string>('');
  const [savingCreds, setSavingCreds] = useState<boolean>(false);
  const [showCredsPanel, setShowCredsPanel] = useState<boolean>(false);
  const [confirmDeleteCreds, setConfirmDeleteCreds] = useState<boolean>(false);

  const prevStatus = useRef<Record<string, string>>({});

  /* ── Incoming circuit from Model Lab / Runs ── */
  useEffect(() => {
    if (initialCircuitQasm && initialCircuitQasm.trim()) {
      setCircuitQasm(initialCircuitQasm);
      setFromModel(true);
      setCompatReport(null);
    }
  }, [initialCircuitQasm]);

  /* ── Loading ── */
  const loadBackendsAndCreds = useCallback(async () => {
    try {
      const [bRes, cRes] = await Promise.all([api.listExecutionBackends(), api.getCredentialsStatus('ibm_quantum')]);
      setBackends(bRes.backends || []);
      setCredStatus(cRes);
      setBackendsOffline(false);
    } catch {
      setBackendsOffline(true);
    }
  }, []);

  const loadJobs = useCallback(async (keepId?: string) => {
    try {
      const list = await api.listExecutionJobs(40);
      setJobs(list);
      setSelectedId((prev) => keepId || prev || list[0]?.job_id || null);
    } catch {
      // transient poll errors are ignored; the next poll retries
    }
  }, []);

  useEffect(() => {
    loadBackendsAndCreds();
    loadJobs();
  }, []);

  // Poll while any job is active
  const hasActive = jobs.some((j) => ACTIVE_STATUSES.includes(j.status));
  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(() => loadJobs(), 1500);
    return () => clearInterval(timer);
  }, [hasActive, loadJobs]);

  // Tell the user when a job they were waiting for finishes
  useEffect(() => {
    jobs.forEach((j) => {
      const prev = prevStatus.current[j.job_id];
      if (prev && ACTIVE_STATUSES.includes(prev) && !ACTIVE_STATUSES.includes(j.status)) {
        if (j.status === 'COMPLETED') showToast(`Job ${j.job_id} finished.`, 'success', 'Job completed');
        else if (j.status === 'FAILED') showToast(j.error_message || `Job ${j.job_id} failed.`, 'error', 'Job failed');
      }
      prevStatus.current[j.job_id] = j.status;
    });
  }, [jobs]);

  const providerBackends = backends.filter((b) => b.provider === provider);

  // Keep the selected backend valid for the loaded catalog
  useEffect(() => {
    if (providerBackends.length > 0 && !providerBackends.some((b) => b.backend_name === backendName)) {
      setBackendName(providerBackends[0].backend_name);
    }
  }, [backends, provider]);

  const selectedBackend = providerBackends.find((b) => b.backend_name === backendName);
  const selectedJob = jobs.find((j) => j.job_id === selectedId) || (submittedJob && submittedJob.job_id === selectedId ? submittedJob : null);

  /* ── Actions ── */
  const handleProviderChange = (next: 'local_simulator' | 'ibm_quantum') => {
    setProvider(next);
    const first = backends.find((b) => b.provider === next);
    setBackendName(first ? first.backend_name : next === 'ibm_quantum' ? 'ibm_brisbane' : 'aer_simulator');
    setCompatReport(null);
    setConfirmQpu(false);
  };

  const editCircuit = (text: string, fromUser = true) => {
    setCircuitQasm(text);
    setCompatReport(null);
    if (fromUser) setFromModel(false);
  };

  const handleCheckCompatibility = async () => {
    setCheckingCompat(true);
    try {
      const report = await api.checkCircuitCompatibility(circuitQasm, backendName, shots);
      setCompatReport(report);
      if (report.compatible) showToast(`Your circuit can run on ${backendName}.`, 'success', 'Compatible');
      else showToast(report.errors[0] || 'This circuit cannot run on the selected backend.', 'error', 'Not compatible');
    } catch (err: any) {
      showToast(err.message || 'The compatibility check failed.', 'error', 'Error');
    } finally {
      setCheckingCompat(false);
    }
  };

  const submitJob = async () => {
    setConfirmQpu(false);
    setSubmitting(true);
    try {
      const job = await api.submitExecutionJob({ circuit_qasm: circuitQasm, provider, backend_name: backendName, shots });
      setSubmittedJob(job);
      setSelectedId(job.job_id);
      setShowAllOutcomes(false);
      await loadJobs(job.job_id);
      if (job.status === 'FAILED') showToast(job.error_message || 'The job failed its checks.', 'error', 'Job failed');
      else showToast(`Job ${job.job_id} was added to the queue on ${backendName}.`, 'success', 'Job submitted');
    } catch (err: any) {
      showToast(err.message || 'Could not submit the job.', 'error', 'Submission error');
      if (String(err.message || '').toLowerCase().includes('credential')) setShowCredsPanel(true);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitClick = () => {
    if (provider === 'ibm_quantum') setConfirmQpu(true);
    else submitJob();
  };

  const handleCancelJob = async (job: ExecutionJobRecord) => {
    try {
      const updated = await api.cancelExecutionJob(job.job_id);
      setSubmittedJob(updated);
      await loadJobs(updated.job_id);
      const liveIbmJob = job.provider === 'ibm_quantum' && job.status === 'RUNNING';
      showToast(
        liveIbmJob
          ? `Stop requested locally for ${job.job_id}. IBM may continue running the submitted job.`
          : `Cancel request sent for ${job.job_id}.`,
        'info',
        liveIbmJob ? 'Provider job may continue' : 'Cancelling',
      );
    } catch (err: any) {
      showToast(err.message || 'Could not cancel the job.', 'error', 'Cancel error');
    }
  };

  const handleSaveCredentials = async () => {
    if (!ibmTokenInput.trim()) {
      showToast('Paste your IBM Quantum API token first.', 'info', 'Token needed');
      return;
    }
    setSavingCreds(true);
    try {
      const res = await api.saveCredentials({ provider: 'ibm_quantum', token: ibmTokenInput.trim(), channel: ibmChannel, instance: ibmInstance.trim() || undefined });
      setCredStatus(res);
      setIbmTokenInput('');
      showToast(res.validation_message || 'Credentials saved and encrypted.', 'success', 'Credentials saved');
    } catch (err: any) {
      showToast(err.message || 'The credentials could not be validated.', 'error', 'Invalid credentials');
    } finally {
      setSavingCreds(false);
    }
  };

  const handleDeleteCredentials = async () => {
    setConfirmDeleteCreds(false);
    try {
      await api.deleteCredentials('ibm_quantum');
      setCredStatus({ provider: 'ibm_quantum', configured: false });
      showToast('IBM Quantum credentials were removed.', 'info', 'Credentials cleared');
    } catch (err: any) {
      showToast(err.message || 'Could not remove the credentials.', 'error', 'Error');
    }
  };

  /* ── Derived ── */
  const info = analyzeQasm(circuitQasm);
  const activeExample = EXAMPLES.find((e) => e.qasm === circuitQasm);
  const tooManyQubits = !!selectedBackend && info.qubits > selectedBackend.max_qubits;
  const needsCreds = provider === 'ibm_quantum' && !credStatus.configured;
  const canSubmit = !submitting && !info.empty && !needsCreds && !tooManyQubits;

  const counts = {
    active: jobs.filter((j) => ACTIVE_STATUSES.includes(j.status)).length,
    completed: jobs.filter((j) => j.status === 'COMPLETED').length,
    failed: jobs.filter((j) => j.status === 'FAILED').length,
  };
  const visibleJobs = jobs.filter((j) =>
    jobFilter === 'all' ? true
      : jobFilter === 'active' ? ACTIVE_STATUSES.includes(j.status)
        : jobFilter === 'completed' ? j.status === 'COMPLETED'
          : j.status === 'FAILED',
  );

  const outcomes = selectedJob?.result
    ? Object.entries(selectedJob.result.probabilities || {}).map(([bits, p]) => ({ bits, p: Number(p) })).sort((a, b) => b.p - a.p)
    : [];
  const shownOutcomes = showAllOutcomes ? outcomes : outcomes.slice(0, 8);
  const topOutcome = outcomes[0];
  const exactBackend = !!selectedJob?.result?.backend_used && selectedJob.result.backend_used.toLowerCase().includes('statevector');
  const shotNoise = topOutcome && selectedJob?.result ? Math.sqrt((topOutcome.p * (1 - topOutcome.p)) / Math.max(1, selectedJob.result.shots)) * 100 : null;
  const mutedSm: React.CSSProperties = { fontSize: '0.78rem', color: MUTED };

  const editor = (
    <textarea
      rows={9} className="form-control" aria-label="Circuit in OpenQASM"
      style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}
      value={circuitQasm} onChange={(e) => editCircuit(e.target.value)} spellCheck={false}
    />
  );

  /* ───────────────────────────── Render ───────────────────────────── */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Header */}
      <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ fontSize: '1.2rem', margin: 0 }}>Quantum Execution</h2>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
            Run a quantum circuit on a simulator or on real IBM quantum hardware. Jobs run in the background, and their results are saved here.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => {
              if (initialCircuitQasm && initialCircuitQasm.trim()) {
                setCircuitQasm(initialCircuitQasm);
                setFromModel(true);
                showToast('Loaded circuit from Model Lab.', 'success', 'Circuit Loaded');
              } else if (onNavigateTab) {
                showToast('No circuit sent from Model Lab yet. Click "View Quantum Circuit" in Model Lab first.', 'info', 'No Model Circuit');
                onNavigateTab('modellab');
              }
            }}
            title="Import the latest circuit from Model Lab"
          >
            <Cpu size={14} /><span>Load Circuit from Model Lab</span>
          </button>

          <span style={{ display: 'inline-flex', alignItems: 'center' }}>
            <button className={`btn btn-sm ${credStatus.configured ? 'btn-secondary' : 'btn-accent'}`} onClick={() => setShowCredsPanel((v) => !v)} aria-expanded={showCredsPanel}>
              <Key size={14} />
              <span>{credStatus.configured ? `IBM account: ${credStatus.masked_token}` : 'Connect IBM account'}</span>
            </button>
            <InfoTip tip="creds" label="IBM account" />
          </span>
          <button className="btn btn-secondary btn-sm" onClick={() => loadJobs()}><RefreshCw size={14} /><span>Refresh queue</span></button>
        </div>
      </div>

      {showGuide && (
        <div className="glass-panel" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Lightbulb size={18} style={{ color: 'var(--color-gold-text)', flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1, fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-text-primary)' }}>New here?</strong> (1) Choose where to run, a simulator is the safe start. (2) Load a circuit from the examples or from a model run. (3) Press <strong>Submit job</strong>. (4) Read the results on the right. Hover any <HelpCircle size={12} style={{ verticalAlign: 'middle' }} /> icon for a plain-language explanation.
          </div>
          <button className="btn btn-secondary btn-sm" aria-label="Dismiss guide" style={{ padding: '0.2rem' }} onClick={() => setShowGuide(false)}><CloseIcon size={14} /></button>
        </div>
      )}

      {backendsOffline && (
        <Notice tone="warn" action={<button className="btn btn-secondary btn-sm" onClick={loadBackendsAndCreds}>Try again</button>}>
          The list of backends could not be loaded, so default names are shown. They may not match what your server really offers.
        </Notice>
      )}

      {/* Credentials */}
      {showCredsPanel && (
        <div className="glass-panel" style={{ borderLeft: '4px solid var(--secondary, var(--color-purple-fill))' }}>
          <div className="panel-header">
            <div className="panel-title">
              <Key size={18} style={{ color: 'var(--secondary, var(--color-purple-fill))' }} />
              <span>IBM Quantum account</span>
              <InfoTip tip="creds" label="IBM account" />
            </div>
            {credStatus.configured && <span className="tag-chip primary" style={{ fontSize: '0.75rem' }}>{credStatus.mode} · {credStatus.masked_token}</span>}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'flex-end' }}>
            <div style={{ flex: '1.5 1 240px', minWidth: 0 }}>
              <FieldLabel tip="token">API token</FieldLabel>
              <input type="password" autoComplete="off" className="form-control" placeholder="Paste your IBM Quantum API token" value={ibmTokenInput} onChange={(e) => setIbmTokenInput(e.target.value)} />
            </div>
            {advanced && (
              <>
                <div style={{ flex: '1 1 140px', minWidth: 0 }}>
                  <FieldLabel tip="channel">Channel</FieldLabel>
                  <select className="form-select" value={ibmChannel} onChange={(e) => setIbmChannel(e.target.value)}>
                    <option value="ibm_quantum">ibm_quantum</option>
                    <option value="ibm_cloud">ibm_cloud</option>
                  </select>
                </div>
                <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                  <FieldLabel tip="instance">Instance (optional)</FieldLabel>
                  <input type="text" className="form-control" placeholder="hub/group/project or CRN" value={ibmInstance} onChange={(e) => setIbmInstance(e.target.value)} />
                </div>
              </>
            )}
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              <button className="btn btn-primary btn-sm" onClick={handleSaveCredentials} disabled={savingCreds}>{savingCreds ? 'Validating…' : 'Save and validate'}</button>
              {credStatus.configured && (
                confirmDeleteCreds ? (
                  <>
                    <button className="btn btn-secondary btn-sm" onClick={handleDeleteCredentials}>Yes, remove</button>
                    <button className="btn btn-secondary btn-sm" onClick={() => setConfirmDeleteCreds(false)}>Keep</button>
                  </>
                ) : (
                  <button className="btn btn-secondary btn-sm" onClick={() => setConfirmDeleteCreds(true)} aria-label="Remove credentials" title="Remove credentials"><Trash2 size={14} /></button>
                )
              )}
            </div>
          </div>

          <div style={{ ...mutedSm, marginTop: '0.6rem', lineHeight: 1.5 }}>
            The token is sent to your backend server and stored there encrypted. Only use this on a server you control.
            {advanced && <> For testing without a real IBM account, your backend also accepts its sandbox development token.</>}
          </div>
          {credStatus.validation_message && <div style={{ marginTop: '0.4rem', fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>Status: <strong>{credStatus.validation_message}</strong></div>}
        </div>
      )}

      {/* Summary cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
        <div className="metric-card" style={{ borderLeft: `3px solid ${PRIMARY}` }}>
          <span className="metric-card-label">Jobs<InfoTip tip="queue" label="Jobs" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.4rem' }}>{jobs.length}</div>
          <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginTop: '0.4rem' }}>
            <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Active: {counts.active}</span>
            <span className="tag-chip" style={{ fontSize: '0.75rem', color: GREEN }}>Completed: {counts.completed}</span>
            <span className="tag-chip" style={{ fontSize: '0.75rem', color: counts.failed ? RED : undefined }}>Failed: {counts.failed}</span>
          </div>
        </div>

        <div className="metric-card" style={{ borderLeft: '3px solid var(--color-purple-fill)' }}>
          <span className="metric-card-label">Selected backend<InfoTip tip="backend" label="Backend" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.1rem', overflowWrap: 'anywhere' }}>{selectedBackend?.display_name || backendName}</div>
          <div style={{ ...mutedSm, marginTop: '0.35rem', lineHeight: 1.45 }}>
            {selectedBackend ? <>Up to {selectedBackend.max_qubits} qubits{selectedBackend.queue_depth > 0 ? `, ${selectedBackend.queue_depth} jobs waiting` : ''}.</> : 'Details unavailable.'}
          </div>
        </div>

        <div className="metric-card" style={{ borderLeft: `3px solid ${needsCreds ? AMBER : GREEN}` }}>
          <span className="metric-card-label">IBM account<InfoTip tip="creds" label="IBM account" /></span>
          <div className="metric-card-value" style={{ fontSize: '1.1rem' }}>{credStatus.configured ? 'Connected' : 'Not connected'}</div>
          <div style={{ ...mutedSm, marginTop: '0.35rem', lineHeight: 1.45 }}>
            {credStatus.configured ? 'Real IBM hardware is available.' : 'Simulators work without an account. Connect one to use real IBM hardware.'}
          </div>
          {!credStatus.configured && <button className="btn btn-secondary btn-sm" style={{ marginTop: '0.4rem', fontSize: '0.75rem' }} onClick={() => setShowCredsPanel(true)}>Connect account</button>}
        </div>
      </div>

      <div className="grid-sidebar">
        {/* Left: backend + circuit */}
        <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 }}>
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <div className="panel-title">
              <Server size={18} style={{ color: PRIMARY }} />
              <span>Where to run and what to run</span>
            </div>
          </div>

          <div>
            <FieldLabel tip="provider">Run on</FieldLabel>
            <div role="group" aria-label="Run on" style={{ display: 'flex', gap: '0.4rem' }}>
              <button aria-pressed={provider === 'local_simulator'} className={`btn btn-sm ${provider === 'local_simulator' ? 'btn-primary' : 'btn-secondary'}`} style={{ flex: 1 }} onClick={() => handleProviderChange('local_simulator')}>Simulator</button>
              <button aria-pressed={provider === 'ibm_quantum'} className={`btn btn-sm ${provider === 'ibm_quantum' ? 'btn-primary' : 'btn-secondary'}`} style={{ flex: 1 }} onClick={() => handleProviderChange('ibm_quantum')}>Real IBM hardware</button>
            </div>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <FieldLabel tip="backend">Backend</FieldLabel>
            <select className="form-select" value={backendName} onChange={(e) => { setBackendName(e.target.value); setCompatReport(null); setConfirmQpu(false); }}>
              {providerBackends.length > 0 ? (
                providerBackends.map((b) => <option key={b.backend_name} value={b.backend_name}>{b.display_name} (up to {b.max_qubits} qubits{b.queue_depth > 0 ? `, ${b.queue_depth} waiting` : ''})</option>)
              ) : provider === 'ibm_quantum' ? (
                <>
                  <option value="ibm_brisbane">IBM Brisbane (127 qubits)</option>
                  <option value="ibm_fez">IBM Fez (156 qubits)</option>
                  <option value="ibm_torino">IBM Torino (133 qubits)</option>
                </>
              ) : (
                <>
                  <option value="aer_simulator">Qiskit Aer Simulator (ideal)</option>
                  <option value="statevector_simulator">Exact Statevector Simulator</option>
                  <option value="noisy_simulator">Noisy Simulator (hardware-like errors)</option>
                </>
              )}
            </select>
            <div style={{ ...mutedSm, marginTop: '0.4rem', lineHeight: 1.45 }}>
              {provider === 'ibm_quantum'
                ? 'Real quantum hardware: results include noise, and jobs may wait in a queue for minutes or longer.'
                : BACKEND_HELP[backendName] || 'A simulator that runs on your server.'}
            </div>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <div className="slider-label-row">
              <span style={{ display: 'inline-flex', alignItems: 'center' }}>Shots<InfoTip tip="shots" label="Shots" /></span>
              <span className="slider-val-badge">{shots}</span>
            </div>
            <input type="range" min={128} max={8192} step={128} className="range-slider" aria-label="Shots" value={shots} onChange={(e) => { setShots(Number(e.target.value)); setCompatReport(null); }} />
          </div>

          {/* Circuit */}
          <div>
            <FieldLabel tip="circuit" right={fromModel ? <span className="tag-chip primary" style={{ fontSize: '0.72rem' }}>Loaded from a model run</span> : undefined}>Circuit</FieldLabel>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
              {EXAMPLES.map((ex) => (
                <button key={ex.id} aria-pressed={activeExample?.id === ex.id} className={`btn btn-sm ${activeExample?.id === ex.id ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: '0.78rem' }} onClick={() => { editCircuit(ex.qasm, false); setFromModel(false); }}>{ex.label}</button>
              ))}
            </div>
            <div style={{ ...mutedSm, marginBottom: '0.5rem', lineHeight: 1.45 }}>
              {activeExample ? activeExample.desc : fromModel ? 'This circuit came from the model you trained.' : 'Your own circuit.'}
            </div>

            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
              <span className="tag-chip" style={{ fontSize: '0.75rem' }}>{info.qubits} qubit{info.qubits === 1 ? '' : 's'}<InfoTip tip="qubits" label="Qubits" /></span>
              <span className="tag-chip" style={{ fontSize: '0.75rem' }}>about {info.gates} gates ({info.twoQ} two-qubit)</span>
              <span className="tag-chip" style={{ fontSize: '0.75rem', color: info.hasMeasure ? undefined : AMBER }}>{info.hasMeasure ? 'Has measurements' : 'No measurements'}<InfoTip tip="measure" label="Measurements" /></span>
              {info.version && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>OpenQASM {info.version}</span>}
            </div>

            {advanced ? editor : (
              <details>
                <summary style={{ cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.4rem' }}>View or edit the circuit (OpenQASM)</summary>
                {editor}
              </details>
            )}
          </div>

          {/* Warnings that block or affect submission */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {info.empty && <Notice tone="warn">The circuit is empty. Load an example or paste your own.</Notice>}
            {!info.empty && !info.hasMeasure && <Notice tone="warn">This circuit has no measurements, so a run would return no results. Add <code>measure</code> lines for the qubits you want to read.</Notice>}
            {tooManyQubits && selectedBackend && <Notice tone="warn">This circuit uses {info.qubits} qubits but {selectedBackend.display_name} supports up to {selectedBackend.max_qubits}. Choose a larger backend or a smaller circuit.</Notice>}
            {needsCreds && <Notice tone="warn" action={<button className="btn btn-secondary btn-sm" onClick={() => setShowCredsPanel(true)}>Connect account</button>}>Real IBM hardware needs your IBM account. Connect it first, or choose a simulator.</Notice>}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.5rem' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center' }}>
              <button className="btn btn-secondary btn-sm" style={{ flex: 1 }} onClick={handleCheckCompatibility} disabled={checkingCompat || info.empty}>
                <ShieldCheck size={14} /><span>{checkingCompat ? 'Checking…' : 'Check compatibility'}</span>
              </button>
              <InfoTip tip="compat" label="Compatibility check" />
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center' }}>
              <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={handleSubmitClick} disabled={!canSubmit}>
                {submitting ? <RefreshCw size={14} className="animate-spin" /> : <Zap size={14} />}<span>{submitting ? 'Submitting…' : 'Submit job'}</span>
              </button>
              <InfoTip tip="submit" label="Submit job" />
            </span>
          </div>

          {confirmQpu && (
            <Notice
              tone="info"
              action={
                <span style={{ display: 'inline-flex', gap: '0.4rem' }}>
                  <button className="btn btn-primary btn-sm" onClick={submitJob}>Submit to IBM</button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setConfirmQpu(false)}>Cancel</button>
                </span>
              }
            >
              This sends your circuit to real IBM hardware under your account. It may wait in IBM's queue for a while, and usage can count against your plan.
            </Notice>
          )}

          {compatReport && (
            <div style={{ padding: '0.75rem', borderRadius: 8, background: 'var(--color-surface-soft)', border: `1px solid ${compatReport.compatible ? 'var(--color-green-border)' : 'var(--color-red-border)'}`, fontSize: '0.8rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700, color: compatReport.compatible ? GREEN : RED, marginBottom: '0.45rem' }}>
                {compatReport.compatible ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                <span>{compatReport.compatible ? `Ready to run on ${compatReport.backend_name}` : 'This circuit cannot run on this backend'}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                {compatReport.checks.map((c, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', color: c.passed ? 'var(--color-text-secondary)' : RED }}>
                    <span>{c.passed ? '✓' : '✗'} {c.check}</span>
                    <span style={{ fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>{c.detail}</span>
                  </div>
                ))}
              </div>
              {compatReport.errors.map((e, idx) => <div key={`e${idx}`} style={{ marginTop: '0.35rem', color: RED }}>{e}</div>)}
              {compatReport.warnings.map((w, idx) => (
                <div key={idx} style={{ marginTop: '0.35rem', color: AMBER, display: 'flex', gap: '0.3rem', alignItems: 'center' }}><AlertTriangle size={12} /><span>{w}</span></div>
              ))}
            </div>
          )}
        </div>

        {/* Right: queue + monitor */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', minWidth: 0 }}>
          <div className="glass-panel">
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <div className="panel-title">
                <Clock size={18} style={{ color: PRIMARY }} />
                <span>Job queue ({visibleJobs.length})</span>
                <InfoTip tip="queue" label="Job queue" />
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                {hasActive && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Updating automatically</span>}
                <select className="form-select" style={{ width: 'auto', padding: '0.25rem 0.5rem' }} aria-label="Filter jobs" value={jobFilter} onChange={(e) => setJobFilter(e.target.value as any)}>
                  <option value="all">All jobs</option>
                  <option value="active">Active</option>
                  <option value="completed">Completed</option>
                  <option value="failed">Failed</option>
                </select>
              </div>
            </div>

            <div style={{ maxHeight: 280, overflow: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
              <table>
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Where</th>
                    <th>Shots</th>
                    <th>Submitted</th>
                    <th>Status<InfoTip tip="status" label="Status" /></th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleJobs.map((job) => {
                    const isActive = ACTIVE_STATUSES.includes(job.status);
                    const isSel = selectedId === job.job_id;
                    return (
                      <tr
                        key={job.job_id} tabIndex={0} aria-selected={isSel}
                        style={{ background: isSel ? 'var(--color-primary-soft)' : 'transparent', cursor: 'pointer' }}
                        onClick={() => { setSelectedId(job.job_id); setShowAllOutcomes(false); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') { setSelectedId(job.job_id); setShowAllOutcomes(false); } }}
                      >
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem', fontWeight: 600 }} title={job.job_id}>{job.job_id.length > 14 ? `…${job.job_id.slice(-10)}` : job.job_id}</td>
                        <td style={{ fontSize: '0.8rem' }}>
                          <div>{job.backend_name}</div>
                          <div style={{ fontSize: '0.75rem', color: MUTED }}>{job.provider === 'ibm_quantum' ? 'IBM hardware' : 'Simulator'}</div>
                        </td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{job.shots}</td>
                        <td style={{ fontSize: '0.8rem', color: MUTED, whiteSpace: 'nowrap' }}>{formatJobTimestamp(job.created_at)}</td>
                        <td><span className="tag-chip" style={{ fontSize: '0.75rem', color: statusColor(job.status), borderColor: statusColor(job.status) }}>{STATUS_LABELS[job.status] || job.status}</span></td>
                        <td onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          {isActive ? (
                            <button className="btn btn-secondary btn-sm" style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem' }} onClick={() => handleCancelJob(job)}><Ban size={12} /><span>{job.provider === 'ibm_quantum' && job.status === 'RUNNING' ? 'Request stop' : 'Cancel'}</span></button>
                          ) : (
                            <span style={{ fontSize: '0.78rem', color: MUTED }}>{job.result ? `${job.result.execution_time_ms} ms` : (job.error_code || 'Done')}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {visibleJobs.length === 0 && (
                    <tr><td colSpan={6} style={{ textAlign: 'center', color: MUTED, padding: '1.5rem' }}>{jobs.length === 0 ? 'No jobs yet. Choose a circuit on the left and press Submit job.' : 'No jobs match this filter.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {selectedJob ? (
            <div className="glass-panel" style={{ borderLeft: `4px solid ${statusColor(selectedJob.status)}` }}>
              <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
                <div className="panel-title" style={{ minWidth: 0 }}>
                  <Terminal size={18} style={{ color: PRIMARY }} />
                  <span style={{ overflowWrap: 'anywhere' }}>Job {selectedJob.job_id}</span>
                </div>
                <span className="tag-chip" style={{ fontSize: '0.75rem', color: statusColor(selectedJob.status), borderColor: statusColor(selectedJob.status) }}>{STATUS_LABELS[selectedJob.status] || selectedJob.status}</span>
              </div>

              {ACTIVE_STATUSES.includes(selectedJob.status) && (
                <div style={{ marginBottom: '0.85rem' }}>
                  <Notice tone="info">This job is {selectedJob.status === 'QUEUED' ? 'waiting in the queue' : 'being processed'}. The page updates by itself, and you can keep working.</Notice>
                </div>
              )}

              {selectedJob.error_message && (
                <div role="alert" style={{ padding: '0.65rem', borderRadius: 6, background: 'var(--color-red-soft)', border: '1px solid var(--color-red-border)', color: 'var(--color-red-text)', fontSize: '0.82rem', marginBottom: '0.85rem', lineHeight: 1.5 }}>
                  <strong>{selectedJob.error_code || 'Error'}:</strong> {selectedJob.error_message}
                  {errorHint(selectedJob.error_code, selectedJob.error_message) && <div style={{ marginTop: '0.3rem' }}>{errorHint(selectedJob.error_code, selectedJob.error_message)}</div>}
                </div>
              )}

              {selectedJob.result && (
                <div style={{ marginBottom: '1rem' }}>
                  {topOutcome && (
                    <div style={{ marginBottom: '0.75rem' }}>
                      <Notice tone="ok">
                        <strong>Most common outcome: |{topOutcome.bits}⟩ ({Math.round(topOutcome.p * 1000) / 10}%).</strong>{' '}
                        {exactBackend
                          ? 'This backend computes exact probabilities, so there is no shot noise.'
                          : shotNoise !== null ? `With ${selectedJob.result.shots} shots, each percentage can vary by about ±${(Math.round(shotNoise * 10) / 10)}% from run to run.` : ''}
                      </Notice>
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.8rem', color: 'var(--color-text-secondary)', marginBottom: '0.5rem' }}>
                    <span>Ran on: <strong>{selectedJob.result.backend_used}</strong></span>
                    <span>{selectedJob.result.shots} shots · {selectedJob.result.execution_time_ms} ms</span>
                  </div>

                  <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.4rem', display: 'inline-flex', alignItems: 'center' }}>Measurement outcomes<InfoTip tip="results" label="Measurement outcomes" /></div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    {shownOutcomes.map(({ bits, p }) => {
                      const count = selectedJob.result?.counts?.[bits] ?? 0;
                      const pct = Math.round(p * 1000) / 10;
                      return (
                        <div key={bits}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', fontFamily: 'var(--font-mono)' }}>
                            <span>|{bits}⟩</span>
                            <span>{count} shots ({pct}%)</span>
                          </div>
                          <div className="compare-bar-track" style={{ marginTop: '0.2rem' }}>
                            <div className="compare-bar-fill" style={{ width: `${pct}%`, background: PRIMARY }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {outcomes.length > 8 && (
                    <button className="btn btn-secondary btn-sm" style={{ marginTop: '0.6rem', fontSize: '0.78rem' }} onClick={() => setShowAllOutcomes((v) => !v)}>
                      {showAllOutcomes ? 'Show top 8 only' : `Show all ${outcomes.length} outcomes`}
                    </button>
                  )}
                  <div style={{ ...mutedSm, marginTop: '0.6rem', lineHeight: 1.45 }}>
                    For Qiskit counts with one classical register, bits display as c[n-1]...c[0], so c[0] is rightmost. The NumPy fallback follows that order for standard q[i] -&gt; c[i] measurements but does not honor custom qubit-to-classical-bit mappings.
                  </div>
                </div>
              )}

              <details open={advanced}>
                <summary style={{ cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600, display: 'flex', alignItems: 'center' }}>Execution log<InfoTip tip="logs" label="Execution log" /></summary>
                <div style={{ marginTop: '0.4rem', maxHeight: 160, overflowY: 'auto', background: '#0f172a', color: '#cbd5e1', padding: '0.65rem', borderRadius: 8, fontFamily: 'var(--font-mono)', fontSize: '0.75rem', lineHeight: 1.5 }}>
                  {(selectedJob.logs || []).length > 0 ? (selectedJob.logs || []).map((lg, i) => (
                    <div key={i}>
                      <span style={{ color: '#64748b' }}>[{lg.ts?.slice(11, 19) || '--:--:--'}]</span>{' '}
                      <span style={{ color: lg.level === 'ERROR' ? '#f87171' : lg.level === 'WARN' ? '#fbbf24' : '#38bdf8' }}>{lg.level}</span>{' '}
                      <span>{lg.message}</span>
                    </div>
                  )) : <div>No log lines yet.</div>}
                </div>
              </details>
            </div>
          ) : (
            <div className="glass-panel" style={{ textAlign: 'center', padding: '1.5rem', ...mutedSm }}>Select a job to see its results and log.</div>
          )}
        </div>
      </div>

      {onNavigateTab && (
        <div className="workflow-next-steps-card glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', padding: '1rem 1.25rem' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 600 }}>What next?</h4>
            <p style={{ margin: '0.2rem 0 0', ...mutedSm }}>Go back to your saved runs to pick another circuit to execute, or train a new model.</p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary btn-sm" onClick={() => onNavigateTab('experiments')}>Back to Runs & Compare</button>
            <button className="btn btn-primary btn-sm" onClick={() => onNavigateTab('modellab')}><Cpu size={14} /><span>Train a model</span><ArrowRight size={14} /></button>
          </div>
        </div>
      )}
    </div>
  );
};