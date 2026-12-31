import { describe, expect, it } from 'vitest';
import { blankTemplate, importDraft, starter, templates } from '../studio-templates';
import { readManifest } from '../studio-api';

describe('research studio templates', () => {
  it.each(templates.filter(template => template.id !== 'blank'))('includes editable code and exact dependencies for $id', template => {
    const draft = starter(template);
    const manifest = readManifest(draft.manifestText);
    expect(Array.isArray(manifest?.dependencies)).toBe(true);
    for (const dependency of manifest?.dependencies as unknown[]) {
      expect(dependency).toEqual(expect.objectContaining({ name: expect.any(String), version: expect.stringMatching(/^\d+\.\d+\.\d+$/) }));
    }
    expect(draft.files[0].path).toBe('adapter.py');
    expect(draft.files[0].content).toContain('class ResearchAdapter');
    expect(draft.files[0].content).not.toContain('NotImplementedError');
    expect(draft.files.find(file => file.path === 'README.md')?.content).toContain('Follow the algorithm');
    expect(draft.files.some(file => !['adapter.py', 'README.md'].includes(file.path) && /\.(py|c)$/.test(file.path))).toBe(true);
    expect(draft.files.length).toBeLessThanOrEqual(8);
  });

  it('keeps a blank SDK adapter available for developing from scratch', () => {
    const draft = starter(blankTemplate, 'signature');
    expect(draft.files[0].content).toContain('class ResearchAdapter(SignatureAdapter)');
    expect(draft.files[0].content).toContain('NotImplementedError');
    expect(readManifest(draft.manifestText)?.dependencies).toEqual([]);
  });

  it('includes the editable SLH-DSA core and connects it to the draft adapter', () => {
    const template = templates.find(item => item.id === 'hash-signature')!;
    const { files } = starter(template);
    const sources = Object.fromEntries(files.map(file => [file.path, file.content]));
    expect(sources['adapter.py']).toContain('from . import slh_keys, slh_signature');
    expect(sources['slh_keys.py']).toContain('from . import slh_fips205 as _fips205');
    expect(sources['slh_signature.py']).toContain('from .slh_keys import SLHDSAKey');
    expect(sources['slh_fips205.py']).toContain('def slh_sign_internal(');
    expect(sources['LICENSE-SLH-DSA.txt']).toContain('BSD-2-Clause');
  });
});

describe('research studio imports', () => {
  it('loads a manifest, an SDK source package, and a public vector fixture as separate files', async () => {
    const input = starter(templates[0]);
    const imported = await importDraft([
      new File([input.manifestText], 'manifest.json'),
      new File([JSON.stringify({ files: input.files })], 'source.json'),
      new File(['{"reference":"Public example"}'], 'vectors.json'),
    ]);
    expect(readManifest(imported.manifestText)).toEqual(readManifest(input.manifestText));
    expect(imported.files).toEqual([...input.files, { path: 'vectors.json', content: '{"reference":"Public example"}' }]);
  });

  it('rejects malformed manifests and packages instead of silently opening a partial import', async () => {
    await expect(importDraft([new File(['{'], 'manifest.json')])).rejects.toThrow('valid JSON');
    await expect(importDraft([new File(['{"files":[{"path":"adapter.py"}]}'], 'source.json')])).rejects.toThrow('flat text files');
  });
});
