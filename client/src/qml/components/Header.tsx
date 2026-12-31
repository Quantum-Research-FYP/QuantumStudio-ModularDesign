import React from 'react';
import { TabType, DatasetResponse } from '../types';
import {
  Database, Cpu, TrendingDown, Grid, Activity, AlertTriangle, Server, Terminal,
  Sliders, GitMerge, Package, Shield
} from 'lucide-react';

interface HeaderProps {
  activeTab: TabType;
  setActiveTab: (tab: TabType) => void;
  backendOnline: boolean;
  dataset: DatasetResponse | null;
  datasetName?: string;
  onQuickLoadDataset: () => void;
  onOpenSdk?: () => void;
  advanced: boolean;
  setAdvanced: (advanced: boolean) => void;
}

export const QML_NAV_TABS: { id: TabType; label: string; icon: any }[] = [
  { id: 'datalab', label: '1. Dataset', icon: Database },
  { id: 'modellab', label: '2. Models & Hybrid', icon: Cpu },
  { id: 'experiments', label: '3. Runs & Lineage', icon: Grid },
  { id: 'tuninglab', label: '4. Tuning', icon: Sliders },
  { id: 'workflowslab', label: '5. Workflows', icon: GitMerge },
  { id: 'modelregistry', label: '6. Registry', icon: Package },
  { id: 'platformops', label: '7. Ops', icon: Shield },
  { id: 'barrenplateau', label: '8. Trainability', icon: TrendingDown },
];

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  setActiveTab,
  backendOnline,
  dataset,
  datasetName = 'Moons',
  onQuickLoadDataset,
  onOpenSdk,
  advanced,
  setAdvanced,
}) => {
  const sampleCount = dataset?.X?.length || 0;
  const featureCount = dataset?.feature_names?.length || (dataset?.X?.[0]?.length ?? 2);

  return (
    <header className="header-wrapper">
      {/* Row 1: brand and controls */}
      <div className="header-bar" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
        {/* Brand Section */}
        <div className="brand-section" style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
          <div className="brand-icon-wrapper" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '32px', height: '32px', borderRadius: '8px', background: 'var(--color-primary-soft)', color: 'var(--color-primary)' }}>
            <Activity size={18} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <h1 className="brand-title" style={{ fontSize: '1rem', fontWeight: 700, margin: 0 }}>QML Experiment Studio</h1>
              <span className="brand-tag" style={{ fontSize: '0.65rem', padding: '0.1rem 0.4rem', borderRadius: '4px', background: 'var(--color-primary-soft)', color: 'var(--color-primary)', fontWeight: 600 }}>SDK + Lab</span>
            </div>
          </div>
        </div>

        {/* Global Context, SDK & Backend Status */}
        <div className="header-controls" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          {/* Global Beginner / Advanced Toggle */}
          <div
            role="group"
            aria-label="Experience mode"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              background: 'var(--color-surface-soft)',
              padding: '0.15rem',
              borderRadius: '6px',
              border: '1px solid var(--color-border)',
            }}
            title="Beginner shows plain summaries. Advanced shows technical details, raw configs, and extra controls across all tabs."
          >
            <button
              type="button"
              aria-pressed={!advanced}
              onClick={() => setAdvanced(false)}
              style={{
                padding: '0.25rem 0.55rem',
                borderRadius: '4px',
                border: 'none',
                fontSize: '0.75rem',
                fontWeight: !advanced ? 600 : 500,
                cursor: 'pointer',
                background: !advanced ? 'var(--color-brand-start, var(--color-primary))' : 'transparent',
                color: !advanced ? 'var(--color-on-accent)' : 'var(--color-text-secondary)',
                transition: 'all 0.15s ease',
              }}
            >
              Beginner
            </button>
            <button
              type="button"
              aria-pressed={advanced}
              onClick={() => setAdvanced(true)}
              style={{
                padding: '0.25rem 0.55rem',
                borderRadius: '4px',
                border: 'none',
                fontSize: '0.75rem',
                fontWeight: advanced ? 600 : 500,
                cursor: 'pointer',
                background: advanced ? 'var(--color-brand-start, var(--color-primary))' : 'transparent',
                color: advanced ? 'var(--color-on-accent)' : 'var(--color-text-secondary)',
                transition: 'all 0.15s ease',
              }}
            >
              Advanced
            </button>
          </div>

          {onOpenSdk && (
            <button
              className="btn-header-action"
              onClick={onOpenSdk}
              title="Open Python SDK Snippets & Examples"
            >
              <Terminal size={13} style={{ color: 'var(--color-primary)' }} />
              <span>Python SDK</span>
            </button>
          )}

          {/* Active Dataset Status Pill */}
          {dataset?.train_X && dataset.train_X.length > 0 ? (
            <button
              className="dataset-status-pill ready"
              onClick={() => setActiveTab('datalab')}
              title={dataset.dataset_version_id ? `Registered version: ${dataset.dataset_version_id}` : 'View active dataset in Data Lab'}
              style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.3rem 0.65rem', borderRadius: '6px', border: '1px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text-primary)', cursor: 'pointer', fontSize: '0.78rem' }}
            >
              <span className="status-dot green" style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--color-success)' }}></span>
              <span style={{ fontWeight: 600 }}>{dataset.name || datasetName}</span>
              <span style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem' }}>
                ({sampleCount} pts · {featureCount}F{dataset.version ? ` · v${dataset.version}` : ''})
              </span>
            </button>
          ) : (
            <button
              className="dataset-status-pill empty"
              onClick={onQuickLoadDataset}
              title="Load default 2-qubit Moons benchmark"
              style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.3rem 0.65rem', borderRadius: '6px', border: '1px solid var(--color-gold-border)', background: 'var(--color-gold-soft)', color: 'var(--color-gold-text)', cursor: 'pointer', fontSize: '0.78rem' }}
            >
              <AlertTriangle size={12} />
              <span>Load Dataset</span>
            </button>
          )}

          {/* Backend Status */}
          <div
            style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.3rem 0.6rem', borderRadius: '6px', background: 'var(--color-surface)', border: '1px solid var(--color-border)', fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}
            title={backendOnline ? 'Simulation service online' : 'Simulation service offline'}
          >
            <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: backendOnline ? 'var(--color-success)' : 'var(--color-danger)' }}></span>
            <span>{backendOnline ? 'Ready' : 'Offline'}</span>
          </div>
        </div>
      </div>

      {/* Row 2: tab switcher */}
      <nav aria-label="Main sections" style={{ display: 'flex', alignItems: 'center', gap: '0.2rem', background: 'var(--color-surface-soft)', padding: '0.3rem 1.25rem', borderTop: '1px solid var(--color-border)', borderBottom: '1px solid var(--color-border)', overflowX: 'auto', width: '100%', boxSizing: 'border-box', scrollbarWidth: 'thin' }}>
        {QML_NAV_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => setActiveTab(tab.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.35rem',
                padding: '0.36rem 0.68rem',
                borderRadius: '6px',
                border: isActive ? '1px solid var(--color-brand-start, var(--color-primary))' : '1px solid transparent',
                fontSize: '0.78rem',
                fontWeight: isActive ? 600 : 500,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                whiteSpace: 'nowrap',
                flex: '1 0 auto',
                background: isActive ? 'var(--color-brand-start, var(--color-primary))' : 'transparent',
                color: isActive ? 'var(--color-on-accent)' : 'var(--color-text-primary)',
                opacity: isActive ? 1 : 0.82,
                boxShadow: isActive ? '0 1px 3px rgba(0, 0, 0, 0.15)' : 'none',
              }}
            >
              <Icon size={13} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>
    </header>
  );
};