import { describe, expect, it } from 'vitest';
import { MAX_ARTIFACT_BYTES, parseArtifact, parseManifest, packageChecks } from '../manifest.js';

const source = { files: [{ path: 'adapter.py', content: '# reviewed sample\n' }] };
const manifest = {
  schemaVersion: 1, algorithmId: 'ed25519', algorithmName: 'Ed25519', implementationId: 'research-test',
  version: '1.0.0', name: 'Research test', category: 'signature', family: 'Edwards curve', parameterSet: 'Ed25519',
  author: 'Researcher', description: 'Test fixture', license: 'MIT', language: 'Python', contractVersion: 1,
  operations: ['keygen', 'sign', 'verify'], sourceReference: 'https://example.test/source', sourceRevision: 'commit-1',
  artifactDigest: parseArtifact(source).digest, dependencies: [{ name: 'cryptography', version: '50.0.2' }],
  build: 'Pinned review build', targetOS: ['linux'], targetArch: ['arm64'], resources: { memoryMiB: 128, timeoutSeconds: 30 },
  classification: 'standardized', securityClaims: '', references: ['https://www.rfc-editor.org/rfc/rfc8032'],
};
describe('research manifest and source package', () => {
  it('pins source bytes and canonicalizes file order', () => {
    const artifact = parseArtifact(source);
    expect(packageChecks(parseManifest(manifest), artifact).every(c => c.passed)).toBe(true);
    expect(parseArtifact({ files: [{ path: 'adapter.py', content: '# changed\n' }] }).digest).not.toBe(artifact.digest);
    const files = [...source.files, { path: 'test.json', content: '{}' }];
    expect(parseArtifact({ files }).digest).toBe(parseArtifact({ files: [...files].reverse() }).digest);
  });
  it('rejects unrecognized flags, unsafe references, wrong operations and unsupported versions', () => {
    expect(() => parseManifest({ ...manifest, installCommand: 'unreviewed' })).toThrow();
    expect(() => parseManifest({ ...manifest, sourceReference: 'file:///private/source' })).toThrow();
    expect(() => parseManifest({ ...manifest, operations: ['encapsulate'] })).toThrow();
    expect(() => parseManifest({ ...manifest, dependencies: [{ name: 'cryptography', version: '>=1' }] })).toThrow();
    expect(() => parseManifest({ ...manifest, version: '1.0' })).toThrow();
  });
  it('rejects archive formats, unsafe paths, collisions, delimiters and oversized source', () => {
    for (const path of ['../adapter.py', 'src/adapter.py', 'plugin.zip', 'module.so']) {
      expect(() => parseArtifact({ files: [{ path, content: 'example' }] })).toThrow();
    }
    expect(() => parseArtifact({ files: [...source.files, { path: 'ADAPTER.py', content: 'different' }] })).toThrow();
    expect(() => parseArtifact({ files: [{ path: 'adapter.py', content: 'a\0b' }] })).toThrow();
    expect(() => parseArtifact({ files: [{ path: 'adapter.py', content: 'x'.repeat(MAX_ARTIFACT_BYTES) }] })).toThrow();
  });
});
