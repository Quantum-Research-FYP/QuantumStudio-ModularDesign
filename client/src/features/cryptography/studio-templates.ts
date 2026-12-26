import { manifestJson, readManifest, type Draft, type SourceFile } from './studio-api';
import { templateCode } from './studio-template-code';

export const studioCategories = { kem: 'Key encapsulation', signature: 'Digital signature', 'key-agreement': 'Key agreement' } as const;
export type StudioCategory = keyof typeof studioCategories;
export const studioOperations = { kem: ['keygen', 'encapsulate', 'decapsulate'], signature: ['keygen', 'sign', 'verify'], 'key-agreement': ['keygen', 'derive'] };
const bindings = {
  kem: { base: 'KEMAdapter', methods: ['keygen(self)', 'encapsulate(self, public_key)', 'decapsulate(self, secret_key, ciphertext)'] },
  signature: { base: 'SignatureAdapter', methods: ['keygen(self)', 'sign(self, secret_key, message)', 'verify(self, public_key, message, signature)', 'key_sizes(self, pair)'] },
  'key-agreement': { base: 'KeyAgreementAdapter', methods: ['keygen(self)', 'derive(self, secret_key, public_key)', 'key_sizes(self, pair)'] },
};
export const templates = [
  { id: 'lattice-kem', name: 'Lattice-based KEM', family: 'Module lattice', category: 'kem', description: 'ML-KEM-768 key generation, encapsulation, and decapsulation.' },
  { id: 'lattice-signature', name: 'Lattice-based digital signature', family: 'Module lattice', category: 'signature', description: 'ML-DSA-65 key generation, signing, and verification.' },
  { id: 'hash-signature', name: 'Hash-based signature', family: 'Hash-based', category: 'signature', description: 'SLH-DSA-SHA2-128f key generation, signing, and verification.' },
  { id: 'code-kem', name: 'Code-based KEM', family: 'Error-correcting codes', category: 'kem', description: 'Classic McEliece 348864 key generation, encapsulation, and decapsulation.' },
  { id: 'classical-agreement', name: 'Classical key agreement', family: 'Elliptic curves', category: 'key-agreement', description: 'X25519 key generation, encoding, and shared-secret derivation.' },
  { id: 'classical-signature', name: 'Classical digital signature', family: 'Elliptic curves', category: 'signature', description: 'ECDSA P-256 key generation, signing, and verification.' },
  { id: 'library-wrapper', name: 'Ed25519 reference', family: 'Edwards curves', category: 'signature', description: 'Ed25519 key generation, signing, and verification with editable curve arithmetic.' },
  { id: 'blank', name: 'Blank SDK adapter', family: 'Undeclared', category: 'kem', description: 'Start with the required methods and no dependencies.' },
] as const;
export type Template = typeof templates[number];
export const blankTemplate = templates[7];
export const ed25519Template = templates[6];

export function starter(template: Template, category: StudioCategory = template.category): Draft {
  const { base, methods } = bindings[category];
  const suffix = crypto.randomUUID().slice(0, 8);
  const algorithm = `${template.id}-${suffix}`;
  const example = template.id === 'blank' || category !== template.category ? undefined : templateCode[template.id];
  const sourceFiles = example?.sourceFiles ?? [];
  const source = example?.code ?? `"""Educational SDK skeleton. All operations require implementation."""\n\nfrom .interfaces import ${base}\n\n\nclass ResearchAdapter(${base}):\n${['metadata(self)', ...methods].map(signature => `    def ${signature}:\n        raise NotImplementedError("Implement this SDK method")\n`).join('\n')}`;
  const readme = example
    ? `# ${example.name}\n\nEdit the project source to experiment with the algorithm. The SDK adapter in adapter.py calls the implementation included in this draft. Use disposable keys with these research templates.\n\n## Follow the algorithm\n\n${example.guide}\n\nSpecification: ${example.standard}\n\nSource or reference: ${example.sourceReference}\n\nFill in your author and license, then validate the draft. Execution in the lab requires review and a worker installation.\n`
    : `# ${template.name}\n\nEducational skeleton with unimplemented operations.\n\nImplement the SDK contract, declare exact dependencies in the manifest, and record public test-vector references before review.\n`;
  return {
    manifestText: manifestJson({ schemaVersion: 1, contractVersion: 1, algorithmId: algorithm, implementationId: `research-${algorithm}`,
      algorithmName: example?.name ?? template.name, name: template.name, version: '0.1.0', category, family: template.family, parameterSet: example?.parameter ?? '',
      author: '', description: template.description, license: '', language: example?.language ?? 'Python', operations: studioOperations[category],
      sourceReference: example?.sourceReference ?? '', sourceRevision: example?.sourceRevision ?? 'draft', artifactDigest: '',
      dependencies: example?.dependencies ?? [], build: example?.language === 'C' ? 'Local C compiler with build_mceliece.py and Python SDK adapter' : 'Python SDK adapter with editable algorithm source',
      targetOS: ['darwin', 'linux'], targetArch: ['arm64', 'x86_64'], resources: { memoryMiB: 128, timeoutSeconds: 120 },
      classification: 'experimental', securityClaims: '', references: example ? [example.standard] : [] }),
    files: [{ path: 'adapter.py', content: source }, { path: 'README.md', content: readme }, ...sourceFiles],
  };
}

export async function importDraft(selection: File[]): Promise<Draft> {
  if (!selection.length || selection.length > 10 || selection.reduce((total, file) => total + file.size, 0) > 192 * 1024) {
    throw new Error('Select bounded UTF-8 source files, a manifest, or a Researcher SDK JSON package.');
  }
  let manifest: Draft['manifestText'] | undefined;
  const files: SourceFile[] = [];
  for (const file of selection) {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    const data = file.name.toLowerCase().endsWith('.json') ? readManifest(content) : undefined;
    const packageData: unknown = data?.artifact ?? data;
    const packageFiles = packageData && typeof packageData === 'object' && 'files' in packageData ? packageData.files : undefined;
    const importedManifest = data?.manifest ?? (file.name.toLowerCase() === 'manifest.json' || data?.implementationId ? data : undefined);
    if (importedManifest !== undefined) {
      if (manifest || !importedManifest || typeof importedManifest !== 'object' || Array.isArray(importedManifest)) throw new Error('Select exactly one valid project manifest.');
      manifest = manifestJson(importedManifest as Record<string, unknown>);
    } else if (file.name.toLowerCase() === 'manifest.json') throw new Error('The manifest must be a valid JSON object.');
    if (packageFiles !== undefined) {
      if (!Array.isArray(packageFiles) || packageFiles.some(item => !item || typeof item.path !== 'string' || typeof item.content !== 'string')) {
        throw new Error('The SDK package must contain flat text files with path and content fields.');
      }
      files.push(...packageFiles.map(({ path, content }) => ({ path, content })));
    } else if (!importedManifest) files.push({ path: file.name, content });
  }
  return { manifestText: manifest ?? starter(blankTemplate).manifestText, files };
}
