import React, { useState, useEffect, useCallback } from 'react';
import { TabType, DatasetResponse, DatasetConfig, TrainingStatsState } from './types';
import { Header } from './components/Header';
import { DataLab } from './components/DataLab';
import { ModelLab } from './components/ModelLab';
import { BarrenPlateau } from './components/BarrenPlateau';
import { ExperimentManager } from './components/ExperimentManager';
import { HardwareLab } from './components/HardwareLab';
import { TuningLab } from './components/TuningLab';
import { WorkflowsLab } from './components/WorkflowsLab';
import { ModelRegistryLab } from './components/ModelRegistryLab';
import { PlatformOpsLab } from './components/PlatformOpsLab';
import { SdkModal } from './components/SdkModal';
import { ToastProvider, useToast } from './context/ToastContext';
import { useAuth } from '../hooks/useAuth';
import { api } from './services/api';
import './index.css';
import './globals.css';

const getStorageKeys = (userId: string) => {
  return {
    tab: `qml_active_tab_${userId}`,
    advanced: `qml_advanced_mode_${userId}`,
    datasetConfig: `qml_dataset_config_${userId}`,
    dataset: `qml_active_dataset_${userId}`,
  };
};

const readStorage = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

const AppContent: React.FC<{ userId: string | null }> = ({ userId }) => {
  const { showToast } = useToast();
  const storageKeys = getStorageKeys(userId ?? 'anonymous');
  const [activeTab, setActiveTab] = useState<TabType>(() => {
    const saved = readStorage<TabType>(storageKeys.tab, 'datalab');
    return saved === 'hardwarelab' ? 'datalab' : saved;
  });
  const [advanced, setAdvanced] = useState<boolean>(() => readStorage<boolean>(storageKeys.advanced, true));
  const [tunedConfig, setTunedConfig] = useState<any>();
  const [backendOnline, setBackendOnline] = useState<boolean>(true);
  const [showSdkModal, setShowSdkModal] = useState<boolean>(false);
  const [activeCircuitQasm, setActiveCircuitQasm] = useState<string>('');
  const [focusRunId, setFocusRunId] = useState<string | undefined>(undefined);
  const [trainabilityTarget, setTrainabilityTarget] = useState<{
    modelType: string;
    ansatz?: string;
    nQubits: number;
    reps?: number;
    entanglement?: string;
  } | null>(null);

  // Shared Dataset State across modules
  const [datasetConfig, setDatasetConfig] = useState<DatasetConfig>(() =>
    readStorage<DatasetConfig>(storageKeys.datasetConfig, {
      dataset_type: 'moons',
      n_samples: 120,
      noise: 0.12,
      normalization: 'minmax',
      n_features: 2,
      test_split: 0.3,
      split_seed: 42,
      stratify: true,
    })
  );

  const [dataset, setDataset] = useState<DatasetResponse | null>(() =>
    readStorage<DatasetResponse | null>(storageKeys.dataset, null)
  );
  const [, setTrainingStats] = useState<TrainingStatsState | null>(null);

  useEffect(() => {
    if (!userId) return;
    try { localStorage.setItem(storageKeys.tab, JSON.stringify(activeTab)); } catch {}
  }, [activeTab, storageKeys.tab, userId]);

  useEffect(() => {
    if (!userId) return;
    try { localStorage.setItem(storageKeys.advanced, JSON.stringify(advanced)); } catch {}
  }, [advanced, storageKeys.advanced, userId]);

  useEffect(() => {
    if (!userId) return;
    try { localStorage.setItem(storageKeys.datasetConfig, JSON.stringify(datasetConfig)); } catch {}
  }, [datasetConfig, storageKeys.datasetConfig, userId]);

  useEffect(() => {
    if (!userId) return;
    try {
      if (dataset) localStorage.setItem(storageKeys.dataset, JSON.stringify(dataset));
      else localStorage.removeItem(storageKeys.dataset);
    } catch {}
  }, [dataset, storageKeys.dataset, userId]);

  useEffect(() => {
    api.checkHealth().then(res => {
      setBackendOnline(!!res && res.status === 'healthy');
    });
  }, []);

  const getDatasetDisplayTitle = useCallback(() => {
    if (dataset?.name) return dataset.name;
    if (!datasetConfig) return 'Moons';
    const mapping: Record<string, string> = {
      moons: 'Moons',
      circles: 'Circles',
      blobs: 'Gaussian Blobs',
      spiral: 'Spiral',
      xor: 'XOR',
      iris: 'Iris Flower',
      breast_cancer: 'Breast Cancer',
      wine: 'Wine Dataset',
      custom_csv: 'Custom CSV'
    };
    return mapping[datasetConfig.dataset_type] || datasetConfig.dataset_type;
  }, [dataset?.name, datasetConfig]);

  // 1-Click Quick Load & Register Fixed-Split Moons Benchmark
  const handleQuickLoadDataset = useCallback(async () => {
    try {
      showToast('Loading Moons benchmark with fixed train/test split...', 'info', 'Loading Dataset');
      const defaultConfig: DatasetConfig = {
        dataset_type: 'moons',
        n_samples: 120,
        noise: 0.12,
        normalization: 'minmax',
        n_features: 2,
        test_split: 0.3,
        split_seed: 42,
        stratify: true,
      };
      setDatasetConfig(defaultConfig);
      try {
        const reg = await api.registerDataset({
          name: 'Moons Benchmark',
          source_type: 'synthetic',
          dataset_type: 'moons',
          n_samples: 120,
          noise: 0.12,
          n_features: 2,
          normalization: 'minmax',
          test_split: 0.3,
          split_seed: 42,
          stratify: true,
        });
        setDataset(reg);
        showToast(`Moons Benchmark v${reg.version} ready (seed=42)!`, 'success', 'Dataset Registered');
      } catch {
        const res = await api.generateDataset(defaultConfig);
        setDataset(res);
        showToast('Moons benchmark ready with 120 samples and 2 features!', 'success', 'Dataset Generated');
      }
    } catch (err: any) {
      showToast(err.message || 'Failed to generate dataset', 'error', 'Error');
    }
  }, [showToast]);

  const handleSendCircuitToExecution = useCallback((qasm: string) => {
    setActiveCircuitQasm(qasm);
    setActiveTab('hardwarelab');
  }, []);

  const handleOpenRun = useCallback((runId: string) => {
    setFocusRunId(runId);
    setActiveTab('experiments');
  }, []);

  return (
    <div className="qml-scope app-container" style={{ background: 'var(--color-canvas)', minHeight: '100vh' }}>
      <Header
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        backendOnline={backendOnline}
        dataset={dataset}
        datasetName={getDatasetDisplayTitle()}
        onQuickLoadDataset={handleQuickLoadDataset}
        onOpenSdk={() => setShowSdkModal(true)}
        advanced={advanced}
        setAdvanced={setAdvanced}
      />

      <div className="main-content" style={{ padding: '1.5rem', maxWidth: '1600px', margin: '0 auto', width: '100%', minWidth: 0, boxSizing: 'border-box' }}>
        <div key={activeTab} className="tab-pane-transition">
          {activeTab === 'datalab' && (
            <DataLab
              dataset={dataset}
              setDataset={setDataset}
              config={datasetConfig}
              setConfig={setDatasetConfig}
              onNavigateTab={setActiveTab}
              advanced={advanced}
            />
          )}

          {activeTab === 'modellab' && (
            <ModelLab
              dataset={dataset}
              dataEncoding={(datasetConfig as any).encoding || 'angle'}
              onQuickLoadDataset={handleQuickLoadDataset}
              onNavigateTab={setActiveTab}
              onTrainingFinished={setTrainingStats}
              onOpenSdk={() => setShowSdkModal(true)}
              onSendCircuitToExecution={handleSendCircuitToExecution}
              onAnalyzeTrainability={(target) => {
                setTrainabilityTarget(target);
                setActiveTab('barrenplateau');
              }}
              advanced={advanced}
              tunedConfig={tunedConfig}
              onTunedApplied={() => setTunedConfig(undefined)}
            />
          )}

          {activeTab === 'experiments' && (
            <ExperimentManager
              onSendCircuitToExecution={handleSendCircuitToExecution}
              focusRunId={focusRunId}
              onNavigateTab={setActiveTab}
              advanced={advanced}
            />
          )}

          {activeTab === 'tuninglab' && (
            <TuningLab
              dataset={dataset}
              dataEncoding={(datasetConfig as any).encoding}
              onSendToModelLab={setTunedConfig}
              onQuickLoadDataset={handleQuickLoadDataset}
              onNavigateTab={setActiveTab}
              onPromoted={handleOpenRun}
              advanced={advanced}
            />
          )}

          {activeTab === 'workflowslab' && (
            <WorkflowsLab
              dataset={dataset}
              onNavigateTab={setActiveTab}
              onOpenRun={handleOpenRun}
              advanced={advanced}
            />
          )}

          {activeTab === 'modelregistry' && (
            <ModelRegistryLab
              dataset={dataset}
              onNavigateTab={setActiveTab}
              onOpenRun={handleOpenRun}
              advanced={advanced}
            />
          )}

          {activeTab === 'platformops' && (
            <PlatformOpsLab advanced={advanced} />
          )}

          {activeTab === 'barrenplateau' && (
            <BarrenPlateau
              modelQubits={trainabilityTarget?.nQubits || dataset?.feature_names?.length || dataset?.X?.[0]?.length || datasetConfig.n_features}
              trainabilityTarget={trainabilityTarget}
              onClearTarget={() => setTrainabilityTarget(null)}
              onNavigateTab={setActiveTab}
              advanced={advanced}
            />
          )}
        </div>
      </div>

      <SdkModal
        isOpen={showSdkModal}
        onClose={() => setShowSdkModal(false)}
        dataset={dataset}
        datasetName={getDatasetDisplayTitle()}
      />
    </div>
  );
};

export const App: React.FC = () => {
  const { user } = useAuth();

  return (
    <ToastProvider>
      <AppContent key={user?.id ?? 'anonymous'} userId={user?.id ?? null} />
    </ToastProvider>
  );
};

export default App;
