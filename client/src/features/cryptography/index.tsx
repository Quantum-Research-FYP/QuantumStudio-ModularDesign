import { useEffect, useRef } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useMatch, useParams } from 'react-router-dom';
import { ChartNoAxesCombined, FlaskConical, GitCompareArrows, History as HistoryIcon, LayoutDashboard, Library, ShieldCheck } from 'lucide-react';
import { OverviewPage } from './Overview';
import { Registry, ImplementationDetail, RegisterImplementation } from './Registry';
import { registryActionPaths, registryPath } from './RegistryDialog';
import { Benchmark } from './Benchmark';
import { SecurityEvaluation } from './SecurityEvaluation';
import { ProtocolLab } from './ProtocolLab';
import { RunDetail, resultNavigationPath } from './Run';
import { History } from './History';
import { Compare } from './Compare';
import { Documentation } from './Documentation';
import { ResearchDetail, ResearchList, ResearchSdk } from './Research';
import { StudioStart } from './StudioStart';
import { StudioWorkspace } from './StudioWorkspace';
import { projectPage, studioPath } from './studio-api';
import { Empty } from './components';
import './styles.css';
import './studio.css';

const navigation = [
  { path: '', title: 'Overview', label: 'Overview', Icon: LayoutDashboard },
  { path: 'registry', title: 'Algorithm Registry', label: 'Registry', Icon: Library },
  { path: 'benchmark', title: 'Benchmark Lab', label: 'Benchmark', Icon: FlaskConical },
  { path: 'security', title: 'Security Evaluation', label: 'Security', Icon: ShieldCheck },
  { path: 'protocols', title: 'Network & Protocol Lab', label: 'Protocols', Icon: ChartNoAxesCombined },
  { path: 'compare', title: 'Compare Results', label: 'Compare', Icon: GitCompareArrows },
  { path: 'history', title: 'Experiment History & Reports', label: 'History', Icon: HistoryIcon },
];

function StudioRedirect() {
  const { projectId } = useParams();
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: projectId ? projectPage(projectId) : studioPath, search, hash }} replace/>;
}

export default function CryptographyLab() {
  const navigationRef = useRef<HTMLElement>(null);
  const { pathname, search } = useLocation();
  const registryActionOpen = Object.values(registryActionPaths).includes(pathname.replace(/\/$/, ''));
  const resultRoute = useMatch('/cryptography/experiments/:experimentId');
  const resultTab = resultRoute ? resultNavigationPath(new URLSearchParams(search).get('from')) : undefined;

  useEffect(() => {
    const bar = navigationRef.current;
    const active = bar?.querySelector('[aria-current="page"]');
    if (!bar || !active) return;

    const viewport = bar.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left < viewport.left || item.right > viewport.right) {
      bar.scrollLeft += item.left - viewport.left - (viewport.width - item.width) / 2;
    }
  }, [pathname, resultTab]);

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
            {navigation.map(({ path, title, label, Icon }) => {
              const href = path ? `/cryptography/${path}` : '/cryptography';
              const registryTab = path === 'registry' && registryActionOpen;
              const content = <><Icon size={14} aria-hidden="true"/>{label}</>;
              return registryTab || path === resultTab ? (
                <Link key={path} to={registryTab ? { pathname: registryPath, search } : href} aria-current="page" aria-label={title} title={title} className="active">
                  {content}
                </Link>
              ) : (
                <NavLink key={path} to={href} end={!path} aria-label={title} title={title}>{content}</NavLink>
              );
            })}
          </nav>
        </div>
      </header>
      <div id="crypto-content" className="crypto-content" tabIndex={-1}>
        <Routes>
          <Route index element={<OverviewPage/>}/>
          <Route element={<Registry/>}>
            <Route path="registry" element={null}/>
            <Route path="registry/register" element={<RegisterImplementation/>}/>
            <Route path="sdk" element={<ResearchSdk/>}/>
          </Route>
          <Route path="algorithms/new" element={<StudioRedirect/>}/>
          <Route path="studio/:projectId?" element={<StudioRedirect/>}/>
          <Route path="registry/studio" element={<StudioStart/>}/>
          <Route path="registry/studio/:projectId" element={<StudioWorkspace/>}/>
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
