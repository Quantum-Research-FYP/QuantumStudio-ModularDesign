import { request } from './api';

export type Manifest = Record<string, unknown>;
export type SourceFile = { path: string; content: string };
export type Draft = { manifestText: string; files: SourceFile[] };
export type Origin = { type: 'version' | 'project'; id: string };
export type Diagnostic = { path: string; line?: number; message: string };
type Check = { name: string; passed: boolean; detail: string };
export type StudioValidation = { valid: boolean; digest: string; diagnostics: Diagnostic[]; checks: Check[];
  methods: { name: string; signature: string; status: string; path?: string; line?: number }[] };
export type Project = Draft & { id: string; revision: number; updatedAt: string; origin?: Origin; validation: StudioValidation };
export type Version = { id: string; key: string; manifest: Manifest; state: string; updatedAt: string };
export type Sdk = { manifest: Manifest; artifact: { files: SourceFile[] }; interfaces: string };
const root = '/research';
const projectPath = (id: string) => `${root}/projects/${encodeURIComponent(id)}`;
const versionPath = (id: string) => `${root}/versions/${encodeURIComponent(id)}`;
export const studioPath = '/cryptography/registry/studio';
export const projectPage = (id: string) => `${studioPath}/${encodeURIComponent(id)}`;
export const versionPage = (id: string) => `/cryptography/implementations/${encodeURIComponent(id)}`;

export const studioApi = {
  sdk: (signal?: AbortSignal) => request<Sdk>(`${root}/sdk`, 'GET', undefined, signal),
  projects: (signal?: AbortSignal) => request<{ items: Omit<Project, 'files' | 'validation' | 'revision'>[] }>(`${root}/projects`, 'GET', undefined, signal),
  versions: (signal?: AbortSignal) => request<{ items: Version[]; canReview?: boolean }>(root, 'GET', undefined, signal),
  project: (id: string, signal?: AbortSignal) => request<Project>(projectPath(id), 'GET', undefined, signal),
  version: (id: string, signal?: AbortSignal) => request<{ version: Version; isOwner: boolean; executionAvailable: boolean }>(versionPath(id), 'GET', undefined, signal),
  artifact: (id: string, signal?: AbortSignal) => request<{ files: SourceFile[] }>(`${versionPath(id)}/artifact`, 'GET', undefined, signal),
  create: (draft: Draft, origin?: Origin) => request<Project>(`${root}/projects`, 'POST', { ...draft, origin }),
  save: (id: string, revision: number, draft: Draft) => request<Project>(projectPath(id), 'PATCH', { ...draft, revision }),
  submit: (id: string, revision: number) => request<Version>(`${projectPath(id)}/submit`, 'POST', { revision }),
};

export const manifestJson = (manifest: Manifest) => JSON.stringify(manifest, null, 2) + '\n';
export function readManifest(text: string): Manifest | undefined {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Diagnostics report incomplete JSON. */ }
}
