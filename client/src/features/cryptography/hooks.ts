import { useCallback, useEffect, useRef, useState } from 'react';
import { api, CryptoApiError } from './api';
import type { Job } from './types';
import { errorMessage, terminal } from './utils';

/** Retain successful data during retries, abort requests on navigation, and reject stale responses. */
export function useResource<T>(key: string, loader: (signal: AbortSignal) => Promise<T>) {
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ key: string; data?: T; loading: boolean; error?: string }>({ key, loading: true });
  const retry = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setState(previous => ({ key, data: previous.key === key ? previous.data : undefined, loading: true }));
    loaderRef.current(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ key, data, loading: false });
    }).catch(error => {
      if (!controller.signal.aborted) setState(previous => ({ ...previous, loading: false, error: errorMessage(error) }));
    });
    return () => controller.abort();
  }, [key, revision]);
  return { loading: state.key === key ? state.loading : true, data: state.key === key ? state.data : undefined, error: state.key === key ? state.error : undefined, retry };
}
export function useRunAvailability() {
  const { data, loading, error, retry } = useResource('active-cryptography-run', api.activeRun);
  useEffect(() => {
    if (loading) return;
    const timer = setTimeout(retry, document.hidden || error ? 15000 : 3000);
    function refreshWhenVisible() { if (!document.hidden) retry(); }
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refreshWhenVisible); };
  }, [loading, error, retry]);
  return { activeRun: data?.job, blocked: Boolean(data?.job) || (!data && loading), refresh: retry };
}
export function useJob(jobId?: string) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ id?: string; job?: Job; error?: string; loading: boolean; retrySeconds?: number }>({ loading: false });
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    if (!jobId) { setState({ loading: false }); return; }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    setState(previous => ({ id: jobId, job: previous.id === jobId ? previous.job : undefined, loading: true }));
    async function poll() {
      try {
        const job = await api.job(jobId!, controller.signal);
        if (controller.signal.aborted) return;
        failures = 0;
        setState({ id: jobId, job, loading: false });
        if (!terminal(job.status)) timer = setTimeout(poll, document.hidden ? 10000 : 2000);
      } catch (error) {
        if (controller.signal.aborted) return;
        const stop = error instanceof CryptoApiError && [401, 403, 404].includes(error.status);
        const retrySeconds = stop ? undefined : Math.min(30, 2 ** Math.min(++failures, 5));
        setState(previous => ({ ...previous, loading: false, error: errorMessage(error), retrySeconds }));
        if (retrySeconds) timer = setTimeout(poll, retrySeconds * 1000);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, revision]);
  return { ...(state.id === jobId ? state : { loading: !!jobId }), refresh };
}
