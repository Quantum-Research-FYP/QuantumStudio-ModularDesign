import React, { useState, useEffect, useRef } from 'react';
import { api } from '../services/api';
import { PlatformOpsOverview } from '../types';
import {
  Shield, Users, HardDrive, Activity, Download, RefreshCw, Plus, CheckCircle2, Server,
  HelpCircle, Info, AlertTriangle, CheckCircle, Lightbulb, X as CloseIcon, Copy,
} from 'lucide-react';
import { useToast } from '../context/ToastContext';

/* ───────────────────────────── Content ───────────────────────────── */

const PRIMARY = 'var(--primary, var(--color-primary))';
const MUTED = 'var(--text-muted, var(--color-text-muted))';
const GREEN = 'var(--emerald, var(--color-green-text))';
const RED = 'var(--coral, var(--color-red-text))';
const AMBER = 'var(--amber, var(--color-gold-text))';
const AUDIT_PAGE = 100;

type Role = 'owner' | 'editor' | 'viewer';
type QuotaKey = 'max_runs' | 'max_shots' | 'max_concurrent_jobs' | 'max_storage_mb';

const ROLE_HELP: Record<Role, string> = {
  owner: 'Owners usually manage members and limits as well as everything else in the project.',
  editor: 'Editors usually create and change runs, models and data, but do not manage members.',
  viewer: 'Viewers can look at everything but cannot change anything.',
};

const QUOTA_FIELDS: { key: QuotaKey; label: string; advancedOnly: boolean }[] = [
  { key: 'max_runs', label: 'Maximum runs', advancedOnly: false },
  { key: 'max_shots', label: 'Maximum quantum shots', advancedOnly: false },
  { key: 'max_concurrent_jobs', label: 'Maximum jobs at once', advancedOnly: true },
  { key: 'max_storage_mb', label: 'Maximum storage (MB)', advancedOnly: true },
];

const TIPS: Record<string, string> = {
  mode: 'Beginner shows plain summaries. Advanced also shows technical details such as database details, collection counts, checksums and raw audit data.',
  health: 'A quick check of whether the platform services are running normally.',
  worker: 'The background worker runs your queued jobs. If it is not alive, jobs will wait and not run.',
  latency: 'How long a database request takes. Lower is better; a sudden rise can mean the server is overloaded.',
  storage: 'How much disk space the platform database uses.',
  queue: 'Jobs that are running or waiting right now, and how many failed recently.',
  migrations: 'Migrations are small updates to the database structure that are applied when the app is upgraded.',
  project: 'A project groups runs, models and data. Members, roles and limits are set per project.',
  role: 'A role decides what a member can do in the project.',
  globalRole: 'The same role is also saved as the person\'s platform-wide role when you add them. Choose owner only for people who should have full control.',
  quota: 'Limits on how much a project can use. They protect shared resources from being used up by one project.',
  usage: 'How much of each limit the project has used so far.',
  backup: 'A backup is a snapshot of your platform data saved as a file you can keep somewhere safe.',
  checksum: 'A short fingerprint of the backup file. If the file changes or is damaged, the fingerprint no longer matches.',
  audit: 'A record of important actions such as role changes and backups. Entries are only added, never edited.',
  deploy: 'Different ways to run QML Studio, from a single laptop to a team server.',
  journal: 'The database\'s write-safety mode. This is a technical setting for administrators.',
};

/* ───────────────────────────── Helpers ───────────────────────────── */

const toDate = (v: any): Date | null => {
  if (v === undefined || v === null || v === '') return null;
  const d = typeof v === 'number' ? new Date(v < 1e11 ? v * 1000 : v) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const fmtTime = (v: any) => { const d = toDate(v); return d ? d.toLocaleString() : '—'; };
const humanize = (s: string) => String(s || '').replace(/[._:-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\w/, (c) => c.toUpperCase());
const shortId = (id?: string | null) => (id && id.length > 16 ? `…${id.slice(-10)}` : id || '');
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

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

const FieldLabel: React.FC<{ tip?: string; children: React.ReactNode }> = ({ tip, children }) => (
  <div style={{ display: 'flex', alignItems: 'center', marginBottom: '0.4rem' }}>
    <label className="form-label" style={{ margin: 0 }}>{children}</label>
    {tip && <InfoTip tip={tip} label={typeof children === 'string' ? children : undefined} />}
  </div>
);

const Notice: React.FC<{ tone: 'warn' | 'ok' | 'info'; children: React.ReactNode; action?: React.ReactNode }> = ({ tone, children, action }) => {
  const color = tone === 'warn' ? 'var(--color-gold-text)' : tone === 'ok' ? 'var(--color-green-text)' : 'var(--color-primary)';
  const Icon = tone === 'warn' ? AlertTriangle : tone === 'ok' ? CheckCircle : Info;
  return (
    <div role={tone === 'warn' ? 'alert' : 'status'} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', padding: '0.55rem 0.75rem', borderRadius: 8, border: `1px solid ${color}`, background: 'var(--color-surface-soft)', fontSize: '0.8rem' }}>
      <Icon size={16} style={{ color, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 160, color: 'var(--color-text-primary)' }}>{children}</div>
      {action}
    </div>
  );
};

const UsageBar: React.FC<{ label: string; used: number; max: number }> = ({ label, used, max }) => {
  const pct = max > 0 ? (used / max) * 100 : 0;
  const color = pct >= 100 ? RED : pct >= 80 ? AMBER : PRIMARY;
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.8rem' }}>
        <span>{label}</span>
        <span><strong>{used.toLocaleString()}</strong> of {max.toLocaleString()} ({Math.round(pct)}%)</span>
      </div>
      <div className="compare-bar-track" role="progressbar" aria-label={label} aria-valuenow={Math.min(100, Math.round(pct))} aria-valuemin={0} aria-valuemax={100}>
        <div className="compare-bar-fill" style={{ width: `${Math.min(100, pct)}%`, background: color }} />
      </div>
      {pct >= 80 && <div style={{ fontSize: '0.78rem', color, marginTop: '0.2rem' }}>{pct >= 100 ? 'Limit reached. New work in this area may be blocked.' : 'Getting close to the limit.'}</div>}
    </div>
  );
};

/* ───────────────────────────── Component ───────────────────────────── */

export const PlatformOpsLab: React.FC<{ advanced?: boolean }> = ({ advanced = false }) => {
  const { showToast } = useToast();
  const [showGuide, setShowGuide] = useState<boolean>(true);
  const [overview, setOverview] = useState<PlatformOpsOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(false);
  const [subTab, setSubTab] = useState<'team' | 'storage' | 'audit' | 'deploy'>('team');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [showCreateProject, setShowCreateProject] = useState<boolean>(false);
  const [newProjectName, setNewProjectName] = useState<string>('');
  const [newProjectDescription, setNewProjectDescription] = useState<string>('');
  const [projectError, setProjectError] = useState<string | null>(null);
  const [creatingProject, setCreatingProject] = useState<boolean>(false);

  // Members
  const [newUserEmail, setNewUserEmail] = useState<string>('');
  const [newUserName, setNewUserName] = useState<string>('');
  const [newUserRole, setNewUserRole] = useState<Role>('editor');
  const [selectedExistingUserId, setSelectedExistingUserId] = useState<string>('');
  const [existingUserRole, setExistingUserRole] = useState<Role>('editor');
  const [addingExisting, setAddingExisting] = useState<boolean>(false);
  const [addErrors, setAddErrors] = useState<string[]>([]);
  const [confirmOwnerAdd, setConfirmOwnerAdd] = useState<boolean>(false);
  const [adding, setAdding] = useState<boolean>(false);
  const [pendingRole, setPendingRole] = useState<{ userId: string; name: string; from: string; to: Role } | null>(null);
  const [roleBlocked, setRoleBlocked] = useState<string | null>(null);

  // Quotas
  const [quotaText, setQuotaText] = useState<Record<QuotaKey, string>>({ max_runs: '500', max_shots: '250000', max_concurrent_jobs: '10', max_storage_mb: '1024' });
  const [quotaDirty, setQuotaDirty] = useState<boolean>(false);
  const [savingQuota, setSavingQuota] = useState<boolean>(false);

  // Backups & audit
  const [backingUp, setBackingUp] = useState<boolean>(false);
  const [auditSearch, setAuditSearch] = useState<string>('');
  const [auditAction, setAuditAction] = useState<string>('all');
  const [auditLimit, setAuditLimit] = useState<number>(AUDIT_PAGE);

  const loadingRef = useRef<boolean>(false);

  /* ── Loading ── */
  const loadOverview = async (silent = false, preferredProjectId?: string) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    if (!silent) setLoading(true);
    try {
      const data = await api.getOpsOverview();
      setOverview(data);
      setLoadError(null);
      setLastUpdated(Date.now());
      setSelectedProjectId((prev) => (
        preferredProjectId && data.projects.some((p) => p.project_id === preferredProjectId)
          ? preferredProjectId
          : prev && data.projects.some((p) => p.project_id === prev)
            ? prev
            : data.projects[0]?.project_id || null
      ));
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load platform operations. Check that the backend is running.');
    } finally {
      loadingRef.current = false;
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => { loadOverview(); }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = setInterval(() => loadOverview(true), 30000);
    return () => clearInterval(id);
  }, [autoRefresh]);

  /* ── Derived ── */
  const health = overview?.health;
  const projects = overview?.projects || [];
  const project = projects.find((p) => p.project_id === selectedProjectId) || projects[0] || null;
  const members = project?.members || [];
  const ownerCount = members.filter((m) => m.role === 'owner').length;
  const healthy = health?.status === 'healthy' && !!health?.worker_alive;
  const storage = health?.storage;
  const isMongo = storage?.storage_engine.toLowerCase().includes('mongo') || false;
  const mutedSm: React.CSSProperties = { fontSize: '0.78rem', color: MUTED };
  const projectUsage = {
    runs_used: project?.usage?.runs_used ?? 0,
    shots_used: project?.usage?.shots_used ?? 0,
    active_jobs: project?.usage?.active_jobs ?? 0,
    storage_mb: project?.usage?.storage_mb ?? 0,
  };

  // Keep the quota form in step with the server unless the user is editing
  useEffect(() => {
    if (project && !quotaDirty) {
      setQuotaText({
        max_runs: String(project.max_runs),
        max_shots: String(project.max_shots),
        max_concurrent_jobs: String(project.max_concurrent_jobs),
        max_storage_mb: String(project.max_storage_mb),
      });
    }
  }, [project?.project_id, project?.max_runs, project?.max_shots, project?.max_concurrent_jobs, project?.max_storage_mb, quotaDirty]);

  const parsedQuota = (() => {
    const out: any = {}; const errors: string[] = [];
    QUOTA_FIELDS.forEach((f) => {
      const n = Number(quotaText[f.key]);
      if (!Number.isInteger(n) || n < 1) errors.push(`${f.label} must be a whole number of at least 1.`);
      out[f.key] = n;
    });
    return { values: out as Record<QuotaKey, number>, errors };
  })();
  const quotaWarnings: string[] = [];
  if (project) {
    if (parsedQuota.values.max_runs < projectUsage.runs_used) quotaWarnings.push(`The run limit is below the ${projectUsage.runs_used} runs already used, so new runs will be blocked.`);
    if (parsedQuota.values.max_shots < projectUsage.shots_used) quotaWarnings.push(`The shot limit is below the ${projectUsage.shots_used.toLocaleString()} shots already used, so new quantum work will be blocked.`);
  }

  const auditAll = [...(overview?.audit_logs || [])].sort((a: any, b: any) => (toDate(b.created_at)?.getTime() || 0) - (toDate(a.created_at)?.getTime() || 0));
  const auditActions = Array.from(new Set(auditAll.map((a) => a.action)));
  const auditFiltered = auditAll.filter((a) => {
    if (auditAction !== 'all' && a.action !== auditAction) return false;
    const q = auditSearch.trim().toLowerCase();
    return !q || `${a.actor_user_id} ${a.action} ${a.entity_type} ${a.entity_id} ${JSON.stringify(a.detail ?? '')}`.toLowerCase().includes(q);
  });

  /* ── Actions ── */
  const requestRole = (m: { user_id: string; display_name?: string | null; role: string }, to: Role) => {
    setRoleBlocked(null);
    if (to === m.role) return;
    if (m.role === 'owner' && ownerCount <= 1) {
      setRoleBlocked(`${m.display_name || m.user_id} is the only owner. A project needs at least one owner, so make someone else an owner first.`);
      return;
    }
    setPendingRole({ userId: m.user_id, name: m.display_name || m.user_id, from: m.role, to });
  };

  const applyRole = async () => {
    if (!pendingRole || !project) return;
    const p = pendingRole;
    setPendingRole(null);
    try {
      await api.setProjectMemberRole(project.project_id, p.userId, p.to);
      await loadOverview(true);
      showToast(`${p.name} is now ${p.to}.`, 'success', 'Role updated');
    } catch (err: any) {
      showToast(err.message || 'Could not change the role.', 'error', 'Error');
    }
  };

  const handleCreateProject = async () => {
    const name = newProjectName.trim();
    if (!name) {
      setProjectError('Enter a project name.');
      return;
    }
    setCreatingProject(true);
    setProjectError(null);
    try {
      const created = await api.createProject({ name, description: newProjectDescription.trim() });
      setNewProjectName('');
      setNewProjectDescription('');
      setShowCreateProject(false);
      setSelectedProjectId(created.project_id);
      await loadOverview(true, created.project_id);
      showToast(`Project ${created.name} is ready.`, 'success', 'Project created');
    } catch (err: any) {
      setProjectError(err?.message || 'Could not create the project.');
    } finally {
      setCreatingProject(false);
    }
  };

  const validateAdd = (): boolean => {
    const errs: string[] = [];
    if (!newUserName.trim()) errs.push('Enter a name.');
    if (!newUserEmail.trim()) errs.push('Enter an email address.');
    else if (!isEmail(newUserEmail.trim())) errs.push('That email address does not look right.');
    setAddErrors(errs);
    return errs.length === 0;
  };

  const handleAddExistingMember = async () => {
    if (!project || !selectedExistingUserId) return;
    setAddingExisting(true);
    try {
      await api.setProjectMemberRole(project.project_id, selectedExistingUserId, existingUserRole);
      setSelectedExistingUserId('');
      await loadOverview(true);
      showToast('Existing user added to project.', 'success', 'Member Added');
    } catch (err: any) {
      showToast(err.message || 'Could not add existing user.', 'error', 'Error');
    } finally {
      setAddingExisting(false);
    }
  };

  const doAddUser = async () => {
    setConfirmOwnerAdd(false);
    setAdding(true);
    try {
      const u = await api.createPlatformUser({ email: newUserEmail.trim(), display_name: newUserName.trim(), global_role: newUserRole });
      if (project) await api.setProjectMemberRole(project.project_id, u.user_id, newUserRole);
      setNewUserEmail('');
      setNewUserName('');
      setAddErrors([]);
      await loadOverview(true);
      showToast(`Added ${u.display_name} as ${newUserRole}${project ? ` in ${project.name}` : ''}.`, 'success', 'Member added');
    } catch (err: any) {
      showToast(err.message || 'Could not add the member.', 'error', 'Error');
    } finally {
      setAdding(false);
    }
  };

  const handleAddClick = () => {
    if (!validateAdd()) return;
    if (newUserRole === 'owner') setConfirmOwnerAdd(true);
    else doAddUser();
  };

  const handleUpdateQuotas = async () => {
    if (!project || parsedQuota.errors.length > 0) return;
    setSavingQuota(true);
    try {
      await api.updateProjectQuotas(project.project_id, parsedQuota.values);
      setQuotaDirty(false);
      await loadOverview(true);
      showToast('The project limits were saved and recorded in the activity log.', 'success', 'Limits saved');
    } catch (err: any) {
      showToast(err.message || 'Could not save the limits.', 'error', 'Error');
    } finally {
      setSavingQuota(false);
    }
  };

  const handleCreateBackup = async () => {
    setBackingUp(true);
    try {
      const bkp = await api.createBackupSnapshot(`QML Studio Backup (${new Date().toISOString().slice(0, 10)})`);
      if (bkp.bundle_json) {
        const blob = new Blob([bkp.bundle_json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${bkp.backup_id}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 500);
      }
      await loadOverview(true);
      showToast(`Backup ${bkp.backup_id} was created${bkp.bundle_json ? ' and downloaded' : ''}.`, 'success', 'Backup created');
    } catch (err: any) {
      showToast(err.message || 'The backup failed.', 'error', 'Error');
    } finally {
      setBackingUp(false);
    }
  };

  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast('Copied to the clipboard.', 'success', 'Copied'); }
    catch { showToast('Could not copy. Select the text and copy it manually.', 'info', 'Copy failed'); }
  };

  const detailSummary = (detail: any): string => {
    if (detail === null || detail === undefined) return '';
    if (typeof detail !== 'object') return String(detail);
    return Object.entries(detail).slice(0, 3).map(([k, v]) => `${humanize(k)}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ');
  };

  /* ───────────────────────────── Render ───────────────────────────── */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Header */}
      <div className="glass-panel" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <h2 style={{ fontSize: '1.2rem', margin: 0 }}>Team & Platform</h2>
            {health && (
              <span className="tag-chip" style={{ fontSize: '0.75rem', color: healthy ? GREEN : AMBER, borderColor: healthy ? GREEN : AMBER }}>
                {healthy ? 'Healthy' : health.status === 'healthy' ? 'Worker stopped' : humanize(String(health.status))}
              </span>
            )}
            {!health && loading && <span className="tag-chip" style={{ fontSize: '0.75rem' }}>Checking…</span>}
          </div>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
            Manage who can do what, set limits on how much each project can use, keep backups, and check that the platform is running well.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button className="btn btn-secondary btn-sm" onClick={handleCreateBackup} disabled={backingUp}>
            <Download size={14} /><span>{backingUp ? 'Creating…' : 'Create backup'}</span>
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => loadOverview()} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /><span>Refresh</span>
          </button>
        </div>
      </div>

      {(advanced || lastUpdated) && (
        <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center', ...mutedSm, marginTop: '-0.75rem' }}>
          {lastUpdated && <span>Last updated {new Date(lastUpdated).toLocaleTimeString()}</span>}
          {advanced && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} /> Refresh automatically every 30 seconds
            </label>
          )}
        </div>
      )}

      {showGuide && (
        <div className="glass-panel" style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Lightbulb size={18} style={{ color: 'var(--color-gold-text)', flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1, fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-text-primary)' }}>What is here:</strong> <strong>Team</strong> is for members, roles and usage limits. <strong>Backups & storage</strong> is for saving your data. <strong>Activity log</strong> shows who changed what. <strong>Deployment</strong> lists ways to run the platform. Changes here affect everyone in the project, so each risky change asks you to confirm. Hover any <HelpCircle size={12} style={{ verticalAlign: 'middle' }} /> icon for a plain-language explanation.
          </div>
          <button className="btn btn-secondary btn-sm" aria-label="Dismiss guide" style={{ padding: '0.2rem' }} onClick={() => setShowGuide(false)}><CloseIcon size={14} /></button>
        </div>
      )}

      {loadError && <Notice tone="warn" action={<button className="btn btn-secondary btn-sm" onClick={() => loadOverview()} disabled={loading}>Try again</button>}>{loadError}</Notice>}
      {!overview && loading && <div className="glass-panel" style={{ textAlign: 'center', padding: '1.5rem', ...mutedSm }}>Loading platform status…</div>}

      {/* Attention banner */}
      {health && !healthy && (
        <Notice tone="warn">
          {!health.worker_alive ? <><strong>The background worker is not running.</strong> Queued jobs will wait and will not run until it is started again.</> : <><strong>The platform reports status "{String(health.status)}".</strong> Some services may not be working normally.</>}
        </Notice>
      )}

      {/* Health cards */}
      {health && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '1rem' }}>
          <div className="metric-card" style={{ borderLeft: `3px solid ${health.worker_alive ? GREEN : RED}` }}>
            <span className="metric-card-label">Service health<InfoTip tip="health" label="Service health" /></span>
            <span className="metric-card-value" style={{ fontSize: '1.2rem', color: health.worker_alive ? GREEN : RED }}>{health.worker_alive ? 'Worker running' : 'Worker stopped'}<InfoTip tip="worker" label="Worker" /></span>
            <span className="metric-card-delta">Database response: {health.db_latency_ms} ms<InfoTip tip="latency" label="Database response" /></span>
          </div>
          <div className="metric-card" style={{ borderLeft: `3px solid ${PRIMARY}` }}>
            <span className="metric-card-label">Storage used<InfoTip tip="storage" label="Storage" /></span>
            <span className="metric-card-value" style={{ fontSize: '1.2rem' }}>{health.storage.size_mb} MB</span>
            <span className="metric-card-delta">{advanced ? health.storage.storage_engine : 'Platform database'}</span>
          </div>
          <div className="metric-card" style={{ borderLeft: '3px solid var(--secondary, var(--color-purple-fill))' }}>
            <span className="metric-card-label">Jobs right now<InfoTip tip="queue" label="Jobs" /></span>
            <span className="metric-card-value" style={{ fontSize: '1.2rem' }}>{health.active_jobs} active</span>
            <span className="metric-card-delta" style={{ color: health.failed_jobs_recent > 0 ? AMBER : undefined }}>Recent failures: {health.failed_jobs_recent}</span>
          </div>
          <div className="metric-card" style={{ borderLeft: '3px solid var(--accent, var(--color-green-text))' }}>
            <span className="metric-card-label">{isMongo ? 'Database schema' : 'Database updates'}<InfoTip tip="migrations" label="Migrations" /></span>
            <span className="metric-card-value" style={{ fontSize: '1.2rem' }}>{isMongo ? 'Managed' : `${health.storage?.migrations?.length ?? 0} applied`}</span>
            <span className="metric-card-delta">
              {isMongo
                ? 'MongoDB collections are managed by the service'
                : (health.storage?.migrations?.length ?? 0) > 0
                  ? `Latest: ${health.storage.migrations[health.storage.migrations.length - 1].migration_id}`
                  : 'None recorded'}
            </span>
          </div>
        </div>
      )}

      {/* Sub-tabs */}
      <div role="tablist" aria-label="Platform sections" style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
        {([
          { id: 'team', label: 'Team & limits', icon: Users },
          { id: 'storage', label: 'Backups & storage', icon: HardDrive },
          { id: 'audit', label: 'Activity log', icon: Shield },
          { id: 'deploy', label: 'Deployment', icon: Server },
        ] as const).map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.id} role="tab" aria-selected={subTab === t.id} className={`btn btn-sm ${subTab === t.id ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSubTab(t.id)}>
              <Icon size={14} /><span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* TEAM */}
      {subTab === 'team' && overview && (
        <>
          {projects.length > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <FieldLabel tip="project">Project</FieldLabel>
              <select className="form-select" style={{ width: 'auto', minWidth: 220 }} aria-label="Project" value={project?.project_id || ''} onChange={(e) => { setSelectedProjectId(e.target.value); setQuotaDirty(false); setPendingRole(null); setRoleBlocked(null); }}>
                {projects.map((p) => <option key={p.project_id} value={p.project_id}>{p.name}</option>)}
              </select>
            </div>
          )}

          {projects.length > 0 && !showCreateProject && (
            <button className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setShowCreateProject(true)}>
              <Plus size={14} /><span>New project</span>
            </button>
          )}
          {(projects.length === 0 || showCreateProject) && (
            <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', maxWidth: 680 }}>
              <div>
                <h3 style={{ fontSize: '1rem', margin: 0 }}>{projects.length === 0 ? 'Create your first project' : 'Create a project'}</h3>
                <p style={{ ...mutedSm, margin: '0.25rem 0 0' }}>Projects group team members and resource limits.</p>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.6rem' }}>
                <div>
                  <FieldLabel>Project name</FieldLabel>
                  <input className="form-control" aria-label="Project name" maxLength={120} value={newProjectName} onChange={(e) => setNewProjectName(e.target.value)} />
                </div>
                <div>
                  <FieldLabel>Description</FieldLabel>
                  <input className="form-control" aria-label="Project description" value={newProjectDescription} onChange={(e) => setNewProjectDescription(e.target.value)} />
                </div>
              </div>
              {projectError && <Notice tone="warn">{projectError}</Notice>}
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button className="btn btn-primary btn-sm" onClick={handleCreateProject} disabled={creatingProject}>
                  <Plus size={14} /><span>{creatingProject ? 'Creating…' : 'Create project'}</span>
                </button>
                {projects.length > 0 && (
                  <button className="btn btn-secondary btn-sm" onClick={() => { setShowCreateProject(false); setProjectError(null); }}>Cancel</button>
                )}
              </div>
            </div>
          )}

          {!project ? (
            null
          ) : (
            <div className="grid-2col">
              <div className="glass-panel" style={{ minWidth: 0 }}>
                <div className="panel-header">
                  <div className="panel-title"><Users size={18} style={{ color: PRIMARY }} /><span>Members of {project.name} ({members.length})</span><InfoTip tip="role" label="Roles" /></div>
                </div>

                {roleBlocked && <div style={{ marginBottom: '0.75rem' }}><Notice tone="warn" action={<button className="btn btn-secondary btn-sm" onClick={() => setRoleBlocked(null)}>Dismiss</button>}>{roleBlocked}</Notice></div>}
                {pendingRole && (
                  <div style={{ marginBottom: '0.75rem' }}>
                    <Notice tone="info" action={<span style={{ display: 'inline-flex', gap: '0.4rem' }}><button className="btn btn-primary btn-sm" onClick={applyRole}>Confirm</button><button className="btn btn-secondary btn-sm" onClick={() => setPendingRole(null)}>Cancel</button></span>}>
                      Change <strong>{pendingRole.name}</strong> from {pendingRole.from} to <strong>{pendingRole.to}</strong>? {ROLE_HELP[pendingRole.to]}
                    </Notice>
                  </div>
                )}

                <div style={{ overflowX: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
                  <table>
                    <thead><tr><th>Member</th><th>Role</th><th>Change role</th></tr></thead>
                    <tbody>
                      {members.map((m) => (
                        <tr key={m.user_id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{m.display_name || m.user_id}</div>
                            <div style={mutedSm}>{m.email}</div>
                          </td>
                          <td><span className="tag-chip primary" style={{ fontSize: '0.75rem' }}>{m.role}</span></td>
                          <td>
                            <select className="form-select" style={{ padding: '0.25rem 0.4rem', fontSize: '0.8rem' }} aria-label={`Role for ${m.display_name || m.user_id}`} value={m.role} onChange={(e) => requestRole(m, e.target.value as Role)}>
                              <option value="owner">owner</option>
                              <option value="editor">editor</option>
                              <option value="viewer">viewer</option>
                            </select>
                          </td>
                        </tr>
                      ))}
                      {members.length === 0 && <tr><td colSpan={3} style={{ textAlign: 'center', padding: '1.25rem', color: MUTED }}>No members yet.</td></tr>}
                    </tbody>
                  </table>
                </div>

                <div style={{ marginTop: '1rem', paddingTop: '0.9rem', borderTop: '1px solid var(--color-border)' }}>
                  <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.5rem' }}>Add existing user</div>
                  {(() => {
                    const availableUsers = (overview?.users || []).filter((u) => !members.some((m) => m.user_id === u.user_id));
                    return availableUsers.length > 0 ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', marginBottom: '0.9rem' }}>
                        <select className="form-select" style={{ flex: '1 1 200px' }} aria-label="Select existing user" value={selectedExistingUserId} onChange={(e) => setSelectedExistingUserId(e.target.value)}>
                          <option value="">Select an existing user…</option>
                          {availableUsers.map((u) => (
                            <option key={u.user_id} value={u.user_id}>{u.display_name || u.email} ({u.email})</option>
                          ))}
                        </select>
                        <select className="form-select" style={{ width: 'auto' }} aria-label="Role for existing user" value={existingUserRole} onChange={(e) => setExistingUserRole(e.target.value as Role)}>
                          <option value="editor">editor</option>
                          <option value="viewer">viewer</option>
                          <option value="owner">owner</option>
                        </select>
                        <button className="btn btn-primary btn-sm" onClick={handleAddExistingMember} disabled={!selectedExistingUserId || addingExisting}>
                          <Plus size={14} /><span>{addingExisting ? 'Adding…' : 'Add'}</span>
                        </button>
                      </div>
                    ) : (
                      <div style={{ ...mutedSm, marginBottom: '0.85rem' }}>All existing platform users are already members of {project.name}.</div>
                    );
                  })()}

                  <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.5rem' }}>Or create &amp; add new member</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'flex-end' }}>
                    <div style={{ flex: '1 1 140px', minWidth: 0 }}><input className="form-control" aria-label="Name" placeholder="Name" value={newUserName} onChange={(e) => setNewUserName(e.target.value)} /></div>
                    <div style={{ flex: '1.4 1 180px', minWidth: 0 }}><input className="form-control" type="email" aria-label="Email" placeholder="Email" value={newUserEmail} onChange={(e) => setNewUserEmail(e.target.value)} /></div>
                    <select className="form-select" style={{ width: 'auto' }} aria-label="Role" value={newUserRole} onChange={(e) => { setNewUserRole(e.target.value as Role); setConfirmOwnerAdd(false); }}>
                      <option value="editor">editor</option>
                      <option value="viewer">viewer</option>
                      <option value="owner">owner</option>
                    </select>
                    <button className="btn btn-primary btn-sm" onClick={handleAddClick} disabled={adding}><Plus size={14} /><span>{adding ? 'Adding…' : 'Add'}</span></button>
                  </div>
                  <div style={{ ...mutedSm, marginTop: '0.4rem', lineHeight: 1.45, display: 'flex', alignItems: 'center' }}>{ROLE_HELP[newUserRole]}<InfoTip tip="globalRole" label="Platform role" /></div>
                  {addErrors.length > 0 && <div style={{ marginTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>{addErrors.map((e, i) => <Notice key={i} tone="warn">{e}</Notice>)}</div>}
                  {confirmOwnerAdd && (
                    <div style={{ marginTop: '0.5rem' }}>
                      <Notice tone="info" action={<span style={{ display: 'inline-flex', gap: '0.4rem' }}><button className="btn btn-primary btn-sm" onClick={doAddUser}>Add as owner</button><button className="btn btn-secondary btn-sm" onClick={() => setConfirmOwnerAdd(false)}>Cancel</button></span>}>
                        Owners have full control, including over other members and limits. Only add people you fully trust as owners.
                      </Notice>
                    </div>
                  )}
                </div>
              </div>

              {/* Quotas */}
              <div className="glass-panel" style={{ minWidth: 0 }}>
                <div className="panel-header">
                  <div className="panel-title"><Activity size={18} style={{ color: PRIMARY }} /><span>Limits and usage</span><InfoTip tip="quota" label="Limits" /></div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
                  <div style={{ ...mutedSm, display: 'flex', alignItems: 'center' }}>Project-tagged usage in {project.name}<InfoTip tip="usage" label="Usage" /></div>
                  <div style={{ ...mutedSm, lineHeight: 1.45 }}>Only records assigned to this project are counted here.</div>
                  <UsageBar label="Experiment runs" used={projectUsage.runs_used} max={project.max_runs} />
                  <UsageBar label="Quantum shots" used={projectUsage.shots_used} max={project.max_shots} />

                  <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.9rem' }}>
                    <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.5rem' }}>Change the limits</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.6rem' }}>
                      {QUOTA_FIELDS.filter((f) => advanced || !f.advancedOnly).map((f) => (
                        <div key={f.key}>
                          <FieldLabel>{f.label}</FieldLabel>
                          <input type="number" min={1} className="form-control" value={quotaText[f.key]} onChange={(e) => { setQuotaText((p) => ({ ...p, [f.key]: e.target.value })); setQuotaDirty(true); }} />
                        </div>
                      ))}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', marginTop: '0.6rem' }}>
                      {parsedQuota.errors.map((e, i) => <Notice key={`e${i}`} tone="warn">{e}</Notice>)}
                      {quotaWarnings.map((e, i) => <Notice key={`w${i}`} tone="info">{e}</Notice>)}
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
                      <button className="btn btn-primary btn-sm" onClick={handleUpdateQuotas} disabled={savingQuota || parsedQuota.errors.length > 0 || !quotaDirty}>{savingQuota ? 'Saving…' : 'Save limits'}</button>
                      {quotaDirty && <button className="btn btn-secondary btn-sm" onClick={() => setQuotaDirty(false)}>Discard changes</button>}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* STORAGE */}
      {subTab === 'storage' && overview && (
        <div className="grid-2col">
          <div className="glass-panel" style={{ minWidth: 0 }}>
            <div className="panel-header">
              <div className="panel-title"><HardDrive size={18} style={{ color: PRIMARY }} /><span>Storage</span><InfoTip tip="storage" label="Storage" /></div>
            </div>
            <div style={{ fontSize: '0.9rem', marginBottom: '0.5rem' }}>The platform database currently uses <strong>{overview.health.storage.size_mb.toLocaleString()} MB</strong>.</div>
            <div style={{ ...mutedSm, lineHeight: 1.5, marginBottom: '0.75rem' }}>
              {Object.values(overview.health.storage.table_counts).reduce((a: number, b: any) => a + Number(b), 0).toLocaleString()} records are stored across {Object.keys(overview.health.storage.table_counts).length} {isMongo ? 'collections' : 'tables'}.
            </div>

            {advanced ? (
              <>
                <div style={{ ...mutedSm, fontFamily: 'var(--font-mono)', marginBottom: '0.75rem', wordBreak: 'break-all' }}>
                  {isMongo
                    ? <>MongoDB database: {overview.health.storage.db_name || '—'}</>
                    : <>Database path: {overview.health.storage.db_path || '—'} (journal mode {overview.health.storage.journal_mode || '—'})<InfoTip tip="journal" label="Journal mode" /></>}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.45rem' }}>
                  {Object.entries(overview.health.storage.table_counts).map(([tbl, cnt]) => (
                    <div key={tbl} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', padding: '0.4rem 0.65rem', background: 'var(--color-surface-soft)', borderRadius: 6, border: '1px solid var(--color-border)', fontSize: '0.8rem' }}>
                      <span style={{ fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>{tbl}</span><strong>{String(cnt)}</strong>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div style={mutedSm}>
                Switch to Advanced to see {isMongo ? 'the database name and a count for every collection' : 'the database location and a count for every table'}.
              </div>
            )}
          </div>

          <div className="glass-panel" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 }}>
            <div className="panel-header" style={{ marginBottom: 0, flexWrap: 'wrap', gap: '0.5rem' }}>
              <div className="panel-title"><CheckCircle2 size={18} style={{ color: GREEN }} /><span>Backups ({overview.backups.length})</span><InfoTip tip="backup" label="Backups" /></div>
              <button className="btn btn-primary btn-sm" onClick={handleCreateBackup} disabled={backingUp}><Download size={14} /><span>{backingUp ? 'Creating…' : 'Create backup'}</span></button>
            </div>
            <Notice tone="info">A JSON snapshot of your platform data is downloaded when you create it. Credentials are excluded. Past snapshots cannot be downloaded again from this page, so store each file somewhere safe.</Notice>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', maxHeight: 200, overflowY: 'auto' }}>
              {overview.backups.map((b) => (
                <div key={b.backup_id} style={{ padding: '0.5rem 0.7rem', background: 'var(--color-surface-soft)', borderRadius: 6, border: '1px solid var(--color-border)', fontSize: '0.8rem', display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}><strong>{b.label}</strong>{advanced ? ` · ${b.backup_id}` : ''}</span>
                  <span style={{ fontFamily: 'var(--font-mono)' }}>
                    {b.size_bytes > 0 ? `${(b.size_bytes / 1024).toFixed(1)} KB` : 'Metadata only'}
                    {advanced && b.checksum ? ` · sha:${b.checksum}` : ''}
                    {advanced && b.checksum && <InfoTip tip="checksum" label="Checksum" />}
                  </span>
                </div>
              ))}
              {overview.backups.length === 0 && <div style={mutedSm}>No backups yet. Press Create backup.</div>}
            </div>

            <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.75rem' }}>
              <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.4rem', display: 'inline-flex', alignItems: 'center' }}>
                {isMongo ? 'Database schema' : `Database updates (${overview.health.storage.migrations.length})`}<InfoTip tip="migrations" label="Migrations" />
              </div>
              {overview.health.storage.migrations.length > 0 ? (
                advanced ? overview.health.storage.migrations.map((m) => (
                  <div key={m.migration_id} style={{ fontSize: '0.8rem', marginBottom: '0.3rem' }}>
                    <span className="tag-chip primary" style={{ fontSize: '0.72rem' }}>✓ {m.migration_id}</span>{' '}<span style={{ color: MUTED }}>{m.description}</span>
                  </div>
                )) : <div style={mutedSm}>{overview.health.storage.migrations.length} updates to the database structure have been applied.</div>
              ) : (
                <div style={mutedSm}>{isMongo ? 'MongoDB collections are managed by the service; no SQL migrations are recorded.' : 'No database updates have been recorded.'}</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* AUDIT */}
      {subTab === 'audit' && overview && (
        <div className="glass-panel">
          <div className="panel-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
            <div className="panel-title"><Shield size={18} style={{ color: PRIMARY }} /><span>Activity log ({auditFiltered.length})</span><InfoTip tip="audit" label="Activity log" /></div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <input type="search" className="form-control" style={{ width: 190, padding: '0.3rem 0.55rem' }} placeholder="Search activity…" aria-label="Search activity" value={auditSearch} onChange={(e) => { setAuditSearch(e.target.value); setAuditLimit(AUDIT_PAGE); }} />
              <select className="form-select" style={{ width: 'auto', padding: '0.3rem 0.5rem' }} aria-label="Filter by action" value={auditAction} onChange={(e) => { setAuditAction(e.target.value); setAuditLimit(AUDIT_PAGE); }}>
                <option value="all">All actions</option>
                {auditActions.map((a) => <option key={a} value={a}>{humanize(a)}</option>)}
              </select>
            </div>
          </div>

          <div style={{ maxHeight: 420, overflow: 'auto', border: '1px solid var(--color-border)', borderRadius: 8 }}>
            <table>
              <thead><tr><th>When</th><th>Who</th><th>What happened</th><th>On</th><th>Details</th></tr></thead>
              <tbody>
                {auditFiltered.slice(0, auditLimit).map((a) => (
                  <tr key={a.audit_id}>
                    <td style={{ fontSize: '0.8rem', whiteSpace: 'nowrap' }}>{fmtTime(a.created_at)}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }} title={a.actor_user_id}>{shortId(a.actor_user_id)}</td>
                    <td><span className="tag-chip primary" style={{ fontSize: '0.75rem' }}>{humanize(a.action)}</span></td>
                    <td style={{ fontSize: '0.8rem' }}>{humanize(a.entity_type || 'unknown')}{a.entity_id ? <span style={{ fontFamily: 'var(--font-mono)', color: MUTED }}> {shortId(a.entity_id)}</span> : null}</td>
                    <td style={{ fontSize: '0.78rem', color: MUTED, maxWidth: 280 }}>
                      {detailSummary(a.detail) || '—'}
                      {advanced && a.detail && typeof a.detail === 'object' && (
                        <details><summary style={{ cursor: 'pointer' }}>Raw</summary><pre style={{ margin: '0.3rem 0 0', maxHeight: 120, overflow: 'auto', fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}>{JSON.stringify(a.detail, null, 2)}</pre></details>
                      )}
                    </td>
                  </tr>
                ))}
                {auditFiltered.length === 0 && <tr><td colSpan={5} style={{ textAlign: 'center', padding: '1.5rem', color: MUTED }}>{auditAll.length === 0 ? 'Nothing has been recorded yet.' : 'No activity matches your search.'}</td></tr>}
              </tbody>
            </table>
          </div>
          {auditFiltered.length > auditLimit && (
            <button className="btn btn-secondary btn-sm" style={{ marginTop: '0.6rem' }} onClick={() => setAuditLimit((n) => n + AUDIT_PAGE)}>Show {Math.min(AUDIT_PAGE, auditFiltered.length - auditLimit)} more</button>
          )}
        </div>
      )}

      {/* DEPLOY */}
      {subTab === 'deploy' && overview && (
        <>
          <div style={{ ...mutedSm, display: 'flex', alignItems: 'center', lineHeight: 1.5 }}>These are the ways QML Studio can be run, from one computer to a shared server.<InfoTip tip="deploy" label="Deployment" /></div>
          <div className="grid-3col">
            {overview.deployment_modes.map((dm) => (
              <div key={dm.mode} className="glass-panel" style={{ minWidth: 0 }}>
                <h3 style={{ fontSize: '1rem', marginTop: 0 }}>{dm.mode}</h3>
                <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}><strong>Services:</strong> {dm.services}</p>
                <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}><strong>Storage:</strong> {dm.storage}</p>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0.5rem 0 0.3rem' }}>
                  <span style={mutedSm}>Command</span>
                  <button className="btn btn-secondary btn-sm" style={{ padding: '0.15rem 0.45rem', fontSize: '0.75rem' }} onClick={() => copyText(dm.command)}><Copy size={12} /><span>Copy</span></button>
                </div>
                <pre style={{ background: '#0f172a', color: '#e2e8f0', padding: '0.65rem', borderRadius: 6, fontSize: '0.78rem', fontFamily: 'var(--font-mono)', overflowX: 'auto', margin: 0 }}>{dm.command}</pre>
              </div>
            ))}
            {overview.deployment_modes.length === 0 && <div className="glass-panel" style={{ ...mutedSm, textAlign: 'center' }}>No deployment guides are available.</div>}
          </div>
        </>
      )}
    </div>
  );
};