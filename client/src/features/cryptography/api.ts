import { API_BASE_URL } from '../../config';
import type { ActiveRun, Capabilities, Comparison, CreateExperiment, Experiment, ExportFormat, Implementation, Job, Overview, Registration, Result, Validation } from './types';

const base = `${API_BASE_URL}/api/cryptography`;
export class CryptoApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}
async function response(path: string, method = 'GET', body?: unknown, signal?: AbortSignal) {
  const res = await fetch(`${base}${path}`, {
    method, signal, credentials: 'include',
    headers: method === 'GET' ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', 'X-Crypto-Request': '1' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => null);
    throw new CryptoApiError(error?.error || (res.status === 401 ? 'Your session has expired. Sign in again to continue.' : `Request failed (${res.status}). Please retry.`), res.status, error?.errorCode);
  }
  return res;
}
export async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await response(path, method, body, signal);
  return res.status === 204 ? undefined as T : res.json();
}
const id = encodeURIComponent;
export const api = {
  overview: (signal?: AbortSignal) => request<Overview>('/overview', 'GET', undefined, signal),
  capabilities: (signal?: AbortSignal) => request<Capabilities>('/capabilities', 'GET', undefined, signal),
  implementations: (signal?: AbortSignal) => request<{ items: Implementation[]; connected: boolean }>('/implementations', 'GET', undefined, signal),
  experiments: (signal?: AbortSignal) => request<{ items: Experiment[]; total: number }>('/experiments', 'GET', undefined, signal),
  savedExperiments: (page: number, query: string, signal?: AbortSignal) => request<{ items: Experiment[]; total: number }>(
    `/experiments?${new URLSearchParams({ retained: 'true', page: String(page), q: query })}`, 'GET', undefined, signal),
  experiment: (value: string, signal?: AbortSignal) => request<Experiment>(`/experiments/${id(value)}`, 'GET', undefined, signal),
  result: (value: string, signal?: AbortSignal) => request<Result>(`/experiments/${id(value)}/results`, 'GET', undefined, signal),
  create: (value: CreateExperiment) => request<Experiment>('/experiments', 'POST', value),
  run: (value: string) => request<Job>(`/experiments/${id(value)}/run`, 'POST'),
  activeRun: (signal?: AbortSignal) => request<{ job: ActiveRun | null }>('/jobs/active', 'GET', undefined, signal),
  rename: (value: string, name: string, rowVersion: number) => request<Experiment>(`/experiments/${id(value)}`, 'PATCH', { name, rowVersion }),
  remove: (value: string) => request<void>(`/experiments/${id(value)}`, 'DELETE'),
  job: (value: string, signal?: AbortSignal) => request<Job>(`/jobs/${id(value)}`, 'GET', undefined, signal),
  cancel: (value: string) => request<Job>(`/jobs/${id(value)}/cancel`, 'POST'),
  compare: (experimentIds: string[], signal?: AbortSignal) => request<Comparison>('/compare', 'POST', { experimentIds }, signal),
  register: (value: Registration) => request<unknown>('/implementations', 'POST', value),
  validate: (value: string) => request<Validation>(`/implementations/${id(value)}/validate`, 'POST'),
};
export async function downloadExport(experimentId: string, format: ExportFormat) {
  const res = await response(`/experiments/${id(experimentId)}/export?format=${encodeURIComponent(format)}`);
  const blob = await res.blob();
  if (!blob.size) throw new Error('The server returned an empty export. Please retry.');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `cryptography-${experimentId.replace(/[^a-z0-9_-]/gi, '_')}-${format === 'json' ? 'results.json' : format}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
