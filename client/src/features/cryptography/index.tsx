import { useEffect, useRef } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { ChartNoAxesCombined, FlaskConical, GitCompareArrows, History as HistoryIcon, LayoutDashboard, Library, ShieldCheck } from 'lucide-react';
import { OverviewPage } from './Overview';
import { Registry, ImplementationDetail, RegisterImplementation } from './Registry';
import { registryActionPaths, registryPath } from './RegistryDialog';
import { Benchmark } from './Benchmark';
import { SecurityEvaluation } from './SecurityEvaluation';
import { ProtocolLab } from './ProtocolLab';
import { RunDetail } from './Run';
import { History } from './History';
import { Compare } from './Compare';
import { Documentation } from './Documentation';
import { ResearchDetail, ResearchList, ResearchSdk, ResearchWizard } from './Research';
import { Empty } from './components';
import './styles.css';

const navigation = [
  { path: '', title: 'Overview', label: 'Overview', Icon: LayoutDashboard },
  { path: 'registry', title: 'Algorithm Registry', label: 'Registry', Icon: Library },
  { path: 'benchmark', title: 'Benchmark Lab', label: 'Benchmark', Icon: FlaskConical },
  { path: 'security', title: 'Security Evaluation', label: 'Security', Icon: ShieldCheck },
  { path: 'protocols', title: 'Network & Protocol Lab', label: 'Protocols', Icon: ChartNoAxesCombined },
  { path: 'compare', title: 'Compare Results', label: 'Compare', Icon: GitCompareArrows },
  { path: 'history', title: 'Experiment History & Reports', label: 'History', Icon: HistoryIcon },
];

export default function CryptographyLab() {
  const navigationRef = useRef<HTMLElement>(null);
  const { pathname, search } = useLocation();
  const registryActionOpen = Object.values(registryActionPaths).includes(pathname.replace(/\/$/, ''));

  useEffect(() => {
    const bar = navigationRef.current;
    const active = bar?.querySelector('[aria-current="page"]');
    if (!bar || !active) return;

    const viewport = bar.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left < viewport.left || item.right > viewport.right) {
      bar.scrollLeft += item.left - viewport.left - (viewport.width - item.width) / 2;
    }
  }, [pathname]);

  return (
    <div className="crypto-lab">
      <a className="crypto-skip" href="#crypto-content">Skip research navigation</a>
      <header className="crypto-workspace-header">
        <div className="crypto-header-inner">
          <div className="crypto-brand">
            <span className="crypto-brand-icon"><ShieldCheck size={18} aria-hidden="true"/></span>
            <strong>Cryptography Lab</strong>
          </div>
          <nav ref={navigationRef} className="crypto-navigation" aria-label="Cryptography research">
            {navigation.map(({ path, title, label, Icon }) => path === 'registry' && registryActionOpen ? (
              <Link key={path} to={{ pathname: registryPath, search }} aria-current="page" aria-label={title} className="active">
                <Icon size={14} aria-hidden="true"/>{label}
              </Link>
            ) : (
              <NavLink key={path} to={path ? `/cryptography/${path}` : '/cryptography'} end={!path} aria-label={title} title={title}>
                <Icon size={14} aria-hidden="true"/>{label}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>
      <div id="crypto-content" className="crypto-content" tabIndex={-1}>
        <Routes>
          <Route index element={<OverviewPage/>}/>
          <Route element={<Registry/>}>
            <Route path="registry" element={null}/>
            <Route path="registry/register" element={<RegisterImplementation/>}/>
            <Route path="algorithms/new" element={<ResearchWizard/>}/>
            <Route path="sdk" element={<ResearchSdk/>}/>
          </Route>
          <Route path="registry/:implementationId" element={<ImplementationDetail/>}/>
          <Route path="my-implementations" element={<Navigate to="/cryptography/registry?view=mine" replace/>}/>
          <Route path="implementations/:versionId" element={<ResearchDetail/>}/>
          <Route path="review" element={<ResearchList review/>}/>
          <Route path="benchmark" element={<Benchmark/>}/>
          <Route path="security" element={<SecurityEvaluation/>}/>
          <Route path="protocols" element={<ProtocolLab/>}/>
          <Route path="security/legacy" element={<Benchmark security/>}/>
          <Route path="experiments/:experimentId" element={<RunDetail/>}/>
          <Route path="compare" element={<Compare/>}/>
          <Route path="history" element={<History/>}/>
          <Route path="reports" element={<Navigate to="/cryptography/history" replace/>}/>
          <Route path="documentation" element={<Documentation/>}/>
          <Route path="*" element={<Empty title="Research page not found"><NavLink to="/cryptography">Return to overview</NavLink></Empty>}/>
        </Routes>
      </div>
    </div>
  );
}
