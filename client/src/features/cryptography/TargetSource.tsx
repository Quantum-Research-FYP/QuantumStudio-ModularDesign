import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ListChecks, Plus } from 'lucide-react';
import { studioPath } from './studio-api';

export function TargetSource({ children, disabled = false }: { children: ReactNode; disabled?: boolean }) {
  const registerLabel = <><Plus size={16} aria-hidden="true"/>Register an algorithm</>;

  return <div className="crypto-target-picker">
    <div className="crypto-actions crypto-target-actions" role="group" aria-label="Algorithm source">
      <span className="crypto-target-current" aria-current="true">
        <ListChecks size={16} aria-hidden="true"/>Existing algorithms
      </span>
      {disabled
        ? <button type="button" className="crypto-button" disabled>{registerLabel}</button>
        : <Link className="crypto-button" to={studioPath}>{registerLabel}</Link>}
    </div>
    <div>{children}</div>
  </div>;
}
