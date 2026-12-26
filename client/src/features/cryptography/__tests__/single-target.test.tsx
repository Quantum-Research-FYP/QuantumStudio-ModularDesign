import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { Benchmark } from '../Benchmark';
import { ProtocolLab } from '../ProtocolLab';
import { SecurityEvaluation } from '../SecurityEvaluation';

const catalog = ['target-a', 'target-b'].map(id => ({
  id, name: id, category: 'kem', available: true, operations: ['keygen'], library: 'Fixture',
}));
const capabilities = {
  limits: { maxIterations: 100, maxRepetitions: 5, maxCases: 50, timeoutSeconds: 120 },
  metrics: [],
  securityEvaluators: [{ id: 'conformance', supported: true, title: 'Conformance' }],
  protocols: {
    tls: { version: 'TLS 1.3', groups: ['group-a', 'group-b'], authentication: ['ecdsa'] },
    adapters: [{ kind: 'tls', name: 'TLS 1.3', scenarios: ['single'] }], network: [], unavailable: [],
  },
};
const configuration = {
  implementationIds: ['target-a', 'target-b'], baselineImplementationId: 'target-b', operations: ['keygen'],
  messageSizes: [], warmup: 0, iterations: 1, repetitions: 1, inputSeed: 0, timeoutSeconds: 120,
};

vi.mock('../hooks', () => ({
  useRunAvailability: () => ({ blocked: false }),
  useResource: (key: string) => ({
    loading: false,
    retry: () => {},
    data: key.startsWith('protocol-lab-') ? {
      caps: capabilities, catalog, history: [], source: { configuration: {
        ...configuration, protocol: { kind: 'tls', groups: ['group-b', 'group-a'], baseline: 'group-a', scenario: 'single' },
      } },
    } : {
      catalog, capabilities, source: key.startsWith('security-config-')
        ? configuration : { name: 'Earlier benchmark', configuration },
    },
  }),
}));

it.each([
  ['benchmark', Benchmark, 'target-a'],
  ['security', SecurityEvaluation, 'target-a'],
  ['protocols', ProtocolLab, 'group-b'],
] as const)('copies a historical %s configuration into a single-target picker', (path, Page, target) => {
  const markup = renderToStaticMarkup(<MemoryRouter initialEntries={[`/cryptography/${path}?duplicate=old`]}>
    <Page/>
  </MemoryRouter>);
  const radios = markup.match(/<input type="radio"[^>]*>/g) ?? [];

  expect(radios).toHaveLength(2);
  expect(new Set(radios.map(radio => radio.match(/name="([^"]+)"/)?.[1])).size).toBe(1);
  const checked = radios.filter(radio => radio.includes('checked=""'));
  expect(checked).toHaveLength(1);
  expect(checked[0]).toContain(`value="${target}"`);
  expect(markup).not.toMatch(/>Baseline(?: implementation)?</);
});
