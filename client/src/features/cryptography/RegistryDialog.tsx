import type { MouseEventHandler, ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { Modal } from './components';

export const registryPath = '/cryptography/registry';
export const registryActionPaths = {
  newImplementation: '/cryptography/algorithms/new',
  sdk: '/cryptography/sdk',
  registerMetadata: '/cryptography/registry/register',
};

export function RegistryActionLink({ to, children, className, onClick }: {
  to: string;
  children: ReactNode;
  className?: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  const location = useLocation();
  const fromRegistry = location.pathname.replace(/\/$/, '') === registryPath;
  return (
    <Link
      to={{ pathname: to, search: location.search }}
      state={{ fromRegistry: fromRegistry || location.state?.fromRegistry === true }}
      replace={!fromRegistry}
      className={className}
      onClick={onClick}
      aria-haspopup="dialog"
    >
      {children}
    </Link>
  );
}

export function RegistryDialog({ title, description, children, busy }: {
  title: string;
  description: string;
  children: ReactNode;
  busy?: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  function close() {
    if (busy) return;
    if (location.state?.fromRegistry === true) navigate(-1);
    else navigate({ pathname: registryPath, search: location.search }, { replace: true });
  }
  return (
    <Modal title={title} onClose={close} busy={busy} className="crypto-registry-dialog" breadcrumb={
      <nav aria-label="Breadcrumb" className="crypto-registry-breadcrumb">
        <button type="button" onClick={close} disabled={busy}>Algorithm Registry</button>
        <ChevronRight size={13} aria-hidden="true"/>
        <span aria-current="page">{title}</span>
      </nav>
    }>
      <p className="crypto-registry-dialog-description">{description}</p>
      {children}
    </Modal>
  );
}
