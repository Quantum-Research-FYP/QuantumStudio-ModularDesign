import { createHash } from 'node:crypto';
import { exact, invalid, record, textValue } from './validation.js';

const primitiveOperations = {
  kem: ['keygen', 'encapsulate', 'decapsulate'], signature: ['keygen', 'sign', 'verify'],
  'key-agreement': ['keygen', 'derive'], aead: ['encrypt', 'decrypt'], hash: ['digest'],
  'password-hash': ['hash', 'verify', 'derive'],
} as const;
export type Primitive = keyof typeof primitiveOperations;
export const executablePrimitives: readonly Primitive[] = ['kem', 'signature', 'key-agreement'];
const fields = ['schemaVersion', 'algorithmId', 'algorithmName', 'implementationId', 'version', 'name', 'category',
  'family', 'parameterSet', 'author', 'description', 'license', 'language', 'contractVersion', 'operations',
  'sourceReference', 'sourceRevision', 'artifactDigest', 'dependencies', 'build', 'targetOS', 'targetArch',
  'resources', 'classification', 'securityClaims', 'references'] as const;

function enumValue<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) invalid('Unsupported manifest choice.');
  return value as T;
}
function list<T>(value: unknown, item: (entry: unknown) => T, max: number, empty = false): T[] {
  if (!Array.isArray(value) || value.length > max || (!empty && !value.length)) invalid('Manifest list exceeds its bounds.');
  const items = value.map(item);
  if (new Set(items.map(x => JSON.stringify(x))).size !== items.length) invalid('Duplicate manifest entries.');
  return items;
}
function boundedInt(value: unknown, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) invalid('Invalid resource declaration.');
  return value;
}
function match(value: unknown, pattern: RegExp, max = 120) {
  const clean = textValue(value, max);
  if (!pattern.test(clean)) invalid('Invalid manifest identifier, version or digest.');
  return clean;
}
function reference(value: unknown, internal = false) {
  const link = textValue(value, 400);
  if (internal && /^urn:quantum-studio:research-sdk:[a-z0-9-]+$/.test(link)) return link;
  let url: URL;
  try { url = new URL(link); } catch { invalid('Provide an HTTPS source or reference.'); }
  if (!url || url.protocol !== 'https:' || url.username || url.password) invalid('Provide an HTTPS source or reference.');
  return link;
}
export function parseManifest(value: unknown) {
  const m = record(value); exact(m, fields);
  if (m.schemaVersion !== 1 || m.contractVersion !== 1) invalid('Manifest and adapter contract must use version 1.');
  const category = enumValue(m.category, Object.keys(primitiveOperations) as Primitive[]);
  const dependencies = list(m.dependencies, entry => {
    const d = record(entry); exact(d, ['name', 'version']);
    return { name: match(d.name, /^[A-Za-z0-9][A-Za-z0-9._-]*$/), version: match(d.version, /^[A-Za-z0-9][A-Za-z0-9.+_-]*$/) };
  }, 16, true);
  if (new Set(dependencies.map(d => d.name.toLowerCase())).size !== dependencies.length) invalid('Declare one exact version per dependency.');
  const resources = record(m.resources); exact(resources, ['memoryMiB', 'timeoutSeconds']);
  return {
    schemaVersion: 1, algorithmId: match(m.algorithmId, /^[a-z0-9][a-z0-9-]+$/, 60), algorithmName: textValue(m.algorithmName, 100),
    implementationId: match(m.implementationId, /^research-[a-z0-9][a-z0-9-]+$/, 60),
    version: match(m.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 24),
    name: textValue(m.name, 150), category, family: textValue(m.family, 100), parameterSet: textValue(m.parameterSet, 100),
    author: textValue(m.author, 140), description: textValue(m.description, 1600), license: textValue(m.license, 100),
    language: enumValue(m.language, ['Python', 'C', 'C++'] as const), contractVersion: 1,
    operations: list(m.operations, entry => enumValue(entry, primitiveOperations[category]), 8),
    sourceReference: reference(m.sourceReference, true), sourceRevision: match(m.sourceRevision, /^[\w./-]+$/, 100),
    artifactDigest: match(m.artifactDigest, /^sha256:[a-f0-9]{64}$/), dependencies, build: textValue(m.build, 800),
    targetOS: list(m.targetOS, entry => enumValue(entry, ['darwin', 'linux'] as const), 2),
    targetArch: list(m.targetArch, entry => enumValue(entry, ['arm64', 'x86_64'] as const), 2),
    resources: { memoryMiB: boundedInt(resources.memoryMiB, 768), timeoutSeconds: boundedInt(resources.timeoutSeconds, 600) },
    classification: enumValue(m.classification, ['standardized', 'experimental'] as const),
    securityClaims: textValue(m.securityClaims, 1000, true),
    references: list(m.references, entry => reference(entry), 8, true),
  };
}
export type Manifest = ReturnType<typeof parseManifest>;

export const MAX_ARTIFACT_BYTES = 128 * 1024;
export function parseArtifact(value: unknown, draft = false) {
  const p = record(value); exact(p, ['files']);
  const files = list(p.files, entry => {
    const f = record(entry); exact(f, ['path', 'content']);
    const path = match(f.path, /^[a-zA-Z0-9][a-zA-Z0-9_-]*\.(py|c|cpp|h|hpp|md|txt|json)$/, 80);
    if (typeof f.content !== 'string' || (!draft && !f.content.length) || [...f.content].some(char => char.charCodeAt(0) < 32 && !'\t\n\r'.includes(char))
      || Buffer.from(f.content).toString('utf8') !== f.content) invalid('Source files must be valid bounded UTF-8 text.');
    return { path, content: f.content };
  }, 8, draft).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (new Set(files.map(f => f.path.toLowerCase())).size !== files.length) invalid('Duplicate package filenames.');
  const byteCount = files.reduce((sum, file) => sum + Buffer.byteLength(file.path) + Buffer.byteLength(file.content) + 2, 0);
  if (byteCount > MAX_ARTIFACT_BYTES) invalid(`Source package exceeds ${MAX_ARTIFACT_BYTES / 1024} KiB.`);
  const hash = createHash('sha256');
  for (const file of files) hash.update(file.path).update('\0').update(file.content).update('\0');
  return { files, byteCount, digest: 'sha256:' + hash.digest('hex') };
}
export type SourceArtifact = ReturnType<typeof parseArtifact>;

export function packageChecks(manifest: Manifest, artifact: SourceArtifact) {
  const suffixes = manifest.language === 'Python' ? ['.py'] : manifest.language === 'C' ? ['.c'] : ['.cpp'];
  return [
    { name: 'Manifest schema and dependency declarations', passed: true, detail: 'Strict manifest v1; exact versions are declarations only.' },
    { name: 'Package structure', passed: artifact.files.some(f => suffixes.some(s => f.path.endsWith(s))), detail: 'Bounded flat text sources; no archive extraction or dependency installation.' },
    { name: 'Artifact integrity', passed: manifest.artifactDigest === artifact.digest, detail: artifact.digest },
    { name: 'Adapter contract and operations', passed: executablePrimitives.includes(manifest.category), detail: 'Execution is limited to KEM, signature and key agreement.' },
    { name: 'Environment', passed: Boolean(manifest.targetOS.length && manifest.targetArch.length), detail: 'Target declared. Actual compatibility is verified against the installed worker during review.' },
  ];
}
