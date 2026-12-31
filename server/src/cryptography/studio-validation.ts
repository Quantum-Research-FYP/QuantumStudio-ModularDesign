import { parser } from '@lezer/python';
import { packageChecks, parseArtifact, parseManifest } from './manifest.js';
import type { DraftContent } from './studio-projects.js';

const operations = {
  kem: { base: 'KEMAdapter', methods: { metadata: '', keygen: '', encapsulate: 'public_key', decapsulate: 'secret_key, ciphertext' } },
  signature: { base: 'SignatureAdapter', methods: { metadata: '', keygen: '', sign: 'secret_key, message', verify: 'public_key, message, signature', key_sizes: 'pair' } },
  'key-agreement': { base: 'KeyAgreementAdapter', methods: { metadata: '', keygen: '', derive: 'secret_key, public_key', key_sizes: 'pair' } },
} as const;
const returnTypes: Record<string, string> = { metadata: 'dict', keygen: 'KeyPair', encapsulate: 'Encapsulation',
  decapsulate: 'bytes', sign: 'bytes', verify: 'bool', key_sizes: 'dict', derive: 'bytes' };
const simpleTypes = new Set(['int', 'float', 'bool', 'str', 'bytes', 'dict', 'list', 'tuple', 'None', 'KeyPair', 'Encapsulation']);

type Diagnostic = { message: string; path: string; line?: number };
type Method = { name: string; signature: string; status: 'missing' | 'incompatible' | 'stub' | 'declared'; path?: string; line?: number };
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Invalid research package.';
const isSupported = (value: unknown): value is keyof typeof operations => typeof value === 'string' && Object.hasOwn(operations, value);

function readJson(content: string, path: string, diagnostics: Diagnostic[]) {
  try { return JSON.parse(content); }
  catch (error) {
    const message = errorMessage(error);
    const line = /\bline (\d+)/.exec(message)?.[1];
    diagnostics.push({ path, message, ...(line ? { line: Number(line) } : {}) });
  }
}

export function inspectProject(content: DraftContent) {
  const diagnostics: Diagnostic[] = [];
  const manifestPath = 'manifest.json';
  const parsed: unknown = readJson(content.manifestText, manifestPath, diagnostics);
  const raw = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  if (!raw && !diagnostics.length) diagnostics.push({ path: manifestPath, message: 'The manifest must be a JSON object.' });
  const artifact = parseArtifact({ files: content.files }, true);
  let manifest: ReturnType<typeof parseManifest> | undefined;
  if (raw) {
    const required = ['algorithmId', 'algorithmName', 'implementationId', 'version', 'name', 'family', 'parameterSet',
      'author', 'description', 'license', 'sourceReference', 'sourceRevision', 'build'];
    for (const field of required) if (typeof raw[field] !== 'string' || !raw[field].trim()) {
      diagnostics.push({ path: manifestPath, message: `Provide ${field} in the manifest.` });
    }
    if (!diagnostics.length) {
      try { manifest = parseManifest({ ...raw, artifactDigest: artifact.digest }); }
      catch (error) { diagnostics.push({ path: manifestPath, message: errorMessage(error) }); }
    }
  }
  const checks = manifest ? packageChecks(manifest, artifact) : [];
  for (const check of checks) if (!check.passed) diagnostics.push({ path: manifestPath, message: check.detail });
  if (!artifact.files.length) diagnostics.push({ path: manifestPath, message: 'Add at least one source file.' });
  for (const file of artifact.files) {
    if (!file.content) diagnostics.push({ path: file.path, line: 1, message: 'This file is empty. Add its contents or remove it before submission.' });
    if (file.path.toLowerCase().endsWith('.json')) readJson(file.content, file.path, diagnostics);
  }

  const category = raw?.category;
  const contract = isSupported(category) ? operations[category] : undefined;
  const candidates = [];
  for (const file of artifact.files.filter(file => file.path.endsWith('.py'))) {
    const tree = parser.parse(file.content);
    const source = (node: { from: number; to: number }) => file.content.slice(node.from, node.to);
    const line = (offset: number) => file.content.slice(0, offset).split('\n').length;
    let errors = 0;
    tree.iterate({ enter(node) {
      if (node.type.isError && errors++ < 12) diagnostics.push({ path: file.path, line: line(node.from), message: 'Python syntax error near this location.' });
    } });
    for (let top = tree.topNode.firstChild; top; top = top.nextSibling) {
      const adapter = top.name === 'DecoratedStatement' ? top.getChild('ClassDefinition') : top;
      const bases = adapter?.getChild('ArgList');
      if (adapter?.name !== 'ClassDefinition' || !contract || !bases) continue;
      // A direct base can be qualified or generic, e.g. sdk.SignatureAdapter[Public, Secret].
      let found = false;
      for (let base = bases.firstChild; base; base = base.nextSibling) {
        const reference = source(base).split('[')[0].trim().split('.').at(-1);
        if (reference === contract.base) found = true;
      }
      if (found) candidates.push({ file, body: adapter.getChild('Body'), offset: adapter.from, line, source });
    }
  }
  const candidate = candidates.length === 1 ? candidates[0] : undefined;
  if (contract && !candidate) diagnostics.push({ path: candidates[0]?.file.path ?? artifact.files.find(file => file.path.endsWith('.py'))?.path ?? manifestPath,
    message: candidates.length ? `Keep one top-level ${contract.base} implementation per project.` : `Add a Python class inheriting directly from ${contract.base}. Native projects also require a Python SDK adapter.` });

  const methods: Method[] = Object.entries(contract?.methods ?? {}).map(([name, params]) => {
    const signature = `${name}(self${params ? `, ${params}` : ''})`;
    const result: Method = { name, signature, status: 'missing' };
    if (!candidate) return result;
    result.path = candidate.file.path;
    result.line = candidate.line(candidate.offset);
    const definitions = [];
    for (let entry = candidate.body?.firstChild; entry; entry = entry.nextSibling) {
      const method = entry.name === 'DecoratedStatement' ? entry.getChild('FunctionDefinition') : entry;
      const identifier = method?.getChild('VariableName');
      if (method?.name === 'FunctionDefinition' && identifier && candidate.source(identifier) === name) definitions.push({ entry, method });
    }
    const definition = definitions.at(-1);
    if (definition) {
      const { method, entry } = definition;
      result.line = candidate.line(method.from);
      const parameters = method.getChild('ParamList');
      let positional = 0;
      let atStart = true;
      let invalidMode = false;
      for (let token = parameters?.firstChild; token; token = token.nextSibling) {
        if (token.name === ',') atStart = true;
        if (atStart && ['*', '**'].includes(candidate.source(token))) invalidMode = true;
        if (atStart && token.name === 'VariableName') { positional++; atStart = false; }
      }
      const invalidDecorator = entry.getChildren('Decorator').some(node => /\b(staticmethod|classmethod|abstractmethod|property)\b/.test(candidate.source(node)));
      const annotation = method.getChild('TypeDef');
      const returnType = annotation && candidate.source(annotation).trim().split('[')[0].split('.').at(-1)?.trim();
      const wrongReturn = returnType && simpleTypes.has(returnType) && returnType !== returnTypes[name];
      const body = method.getChild('Body');
      const statements = [];
      for (let node = body?.firstChild; node; node = node.nextSibling) {
        if (node.name !== ':' && node.name !== 'Comment' && !/^([rubf]*['"])/i.test(candidate.source(node))) statements.push(node);
      }
      const first = statements[0];
      const stub = !first || statements.length === 1 && (['PassStatement'].includes(first.name)
        || /^(\.\.\.|raise\s+NotImplementedError\b)/.test(candidate.source(first)));
      result.status = definitions.length !== 1 || invalidMode || invalidDecorator || method.getChild('async') || wrongReturn
        || positional !== (params ? params.split(', ').length + 1 : 1) ? 'incompatible' : stub ? 'stub' : 'declared';
    }
    if (result.status !== 'declared') diagnostics.push({ path: result.path, line: result.line,
      message: result.status === 'stub' ? `${signature} is still a placeholder.` : `${result.status === 'missing' ? 'Implement' : 'Use a synchronous instance method compatible with'} ${signature} → ${returnTypes[name]}.` });
    return result;
  });
  if (contract && raw && Array.isArray(raw.operations)) {
    for (const name of Object.keys(contract.methods).filter(name => name !== 'metadata' && name !== 'key_sizes')) {
      if (!raw.operations.includes(name)) diagnostics.push({ path: manifestPath, message: `Declare ${name} in manifest operations.` });
    }
  }
  return { manifest, artifact, report: { valid: Boolean(manifest) && diagnostics.length === 0, diagnostics, methods, checks, digest: artifact.digest } };
}
