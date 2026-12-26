import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Download, Loader2, RefreshCw, X } from 'lucide-react';
import { downloadExport } from './api';
import type { ActiveRun, ExportFormat, Finding } from './types';
import { errorMessage } from './utils';

export function PageTitle({ eyebrow, title, description, actions, breadcrumb }: {
  eyebrow?: string; title: string; description?: string; actions?: ReactNode; breadcrumb?: ReactNode;
}) {
  return <header className="crypto-page-title"><div>{breadcrumb}{eyebrow && <span className="crypto-eyebrow">{eyebrow}</span>}<h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="crypto-actions">{actions}</div>}</header>;
}
export function Panel({ title, subtitle, children, className = '' }: { title: string; subtitle?: string; children: ReactNode; className?: string }) {
  return <section className={`crypto-panel ${className}`}><header><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</header>{children}</section>;
}
const experimentSteps = { 1: 'Choose targets', 2: 'Configure', 3: 'Name & run' };
export function ExperimentStep({ step, subtitle, children }: { step: keyof typeof experimentSteps; subtitle?: string; children: ReactNode }) {
  return <Panel title={`${step}. ${experimentSteps[step]}`} subtitle={subtitle}>{children}</Panel>;
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="crypto-empty"><h3>{title}</h3>{children && <p>{children}</p>}</div>;
}
export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <div className={`crypto-notice ${error ? 'crypto-notice-error' : ''}`} role={error ? 'alert' : 'note'}><AlertCircle size={16} aria-hidden="true"/><div>{children}</div></div>;
}
export function ActiveRunNotice({ run }: { run: ActiveRun }) {
  return <Notice><span role="status">{run.name} is {run.status}. You can start another test when this run ends.{' '}
    {run.status !== 'cancelling' && <Link to={`/cryptography/experiments/${encodeURIComponent(run.experimentId)}?job=${encodeURIComponent(run.id)}`}>View current run</Link>}</span></Notice>;
}
export function ResourceState({ loading, error, retry, hasData = false }: { loading: boolean; error?: string; retry: () => void; hasData?: boolean }) {
  return <>{loading && <p className="crypto-loading" role="status"><Loader2 size={16} className="crypto-spin" aria-hidden="true"/>{hasData ? 'Refreshing retained data…' : 'Loading research data…'}</p>}{error && <Notice error>{error} {hasData && 'Previously loaded data is retained.'} <button className="crypto-button" onClick={retry}><RefreshCw size={14}/>Retry</button></Notice>}</>;
}
export function StatusBadge({ value }: { value: string }) {
  const tone = ['completed', 'PASS', 'available'].includes(value) ? 'good' : ['failed', 'FAIL', 'POTENTIAL ISSUE'].includes(value) ? 'bad' : ['running', 'queued'].includes(value) ? 'active' : 'neutral';
  return <span className={`crypto-status crypto-status-${tone}`}>{value}</span>;
}
export function ExportButton({ experimentId, security, protocol }: {
  experimentId: string; security?: boolean; protocol?: boolean;
}) {
  const [format, setFormat] = useState<ExportFormat>('json');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function download() {
    setBusy(true); setError('');
    try { await downloadExport(experimentId, format); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return <div className="crypto-export">
    <div className="crypto-actions">
      <span className="crypto-select-control">
        <select aria-label="Export format" value={format} onChange={e => setFormat(e.target.value as ExportFormat)}>
          <option value="json">Full result JSON</option>
          {protocol ? <>
            <option value="protocol-summary.csv">Protocol summary CSV</option>
            <option value="protocol-raw.csv">Raw protocol CSV</option>
            <option value="protocol-traffic.csv">Traffic CSV</option>
            <option value="protocol-resources.csv">Participant resources CSV</option>
            <option value="protocol-config.json">Protocol configuration JSON</option>
          </> : security ? <>
            <option value="security-findings.csv">Security findings CSV</option>
            <option value="security-raw.csv">Raw timing CSV</option>
          </> : <>
            <option value="summary.csv">Summary CSV</option>
            <option value="raw.csv">Raw samples CSV</option>
            <option value="aggregates.csv">Repetition aggregates CSV</option>
            <option value="baseline.csv">Baseline comparisons CSV</option>
            <option value="profiling.csv">Profiling CSV</option>
          </>}
          <option value="environment.json">Environment JSON</option>
          <option value="report.html">HTML report</option>
        </select>
      </span>
      <button type="button" className="crypto-button" disabled={busy} onClick={() => void download()}>
        <Download size={14} aria-hidden="true"/>{busy ? 'Exporting…' : 'Export'}
      </button>
    </div>
    {error && <Notice error>{error}</Notice>}
  </div>;
}
export function Modal({ title, children, onClose, busy = false, className = '', breadcrumb }: {
  title: string; children: ReactNode; onClose: () => void; busy?: boolean; className?: string; breadcrumb?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement;
    node?.showModal();
    return () => {
      node?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className={`crypto-modal ${className}`} aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header className="crypto-modal-header">
      {breadcrumb}
      <div className="crypto-modal-title">
        <h2>{title}</h2>
        <button type="button" className="crypto-button" aria-label="Close dialog" autoFocus={breadcrumb ? true : undefined} disabled={busy} onClick={onClose}><X size={18} aria-hidden="true"/></button>
      </div>
    </header>
    {breadcrumb ? <div className="crypto-modal-body">{children}</div> : children}
  </dialog>;
}
export function Findings({ findings, security = false }: { findings: Finding[]; security?: boolean }) {
  return <>{security && <Notice>These are bounded implementation and robustness checks, not a security proof, certification, cryptanalysis, or a security score. A PASS applies only to the named test and inputs; unsupported and inconclusive checks remain explicit.</Notice>}
    {!findings.length ? <Empty title={security ? 'No security findings recorded' : 'No correctness findings recorded'}>No conclusion can be drawn from an unmeasured test.</Empty> : <div className="crypto-table-wrap"><table><caption>{security ? 'Security evaluation findings' : 'Correctness checks'} — expand evidence for methodology and limitations</caption><thead><tr><th>Implementation</th><th>Test</th><th>State</th><th>Evidence</th></tr></thead><tbody>{findings.map((finding, index) => <tr key={`${finding.implementationId}-${finding.test}-${index}`}><td>{finding.implementationId}</td><td>{finding.test}</td><td><StatusBadge value={finding.status}/></td><td><details><summary>Methodology & evidence</summary><dl className="crypto-metadata">{(['methodology', 'expected', 'observed', 'evidence', 'limitations', 'reference'] as const).map(key => <div key={key}><dt>{key}</dt><dd>{typeof finding[key] === 'string' ? finding[key] || 'Not provided' : JSON.stringify(finding[key])}</dd></div>)}</dl></details></td></tr>)}</tbody></table></div>}</>;
}
export function JsonView({ value, label = 'JSON data' }: { value: unknown; label?: string }) {
  return <pre className="crypto-code" tabIndex={0} aria-label={label}>{JSON.stringify(value, null, 2)}</pre>;
}
