import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { Compare } from '../Compare';

vi.mock('../hooks', () => ({
  useResource: (key: string) => ({
    data: key.startsWith('compare-experiments:') ? { items: [{
      id: 'run-1', name: 'Saved benchmark', experimentType: 'benchmark',
      configuration: { implementationIds: ['target-a', 'target-b'] },
    }], total: 1 } : undefined,
    loading: false,
    retry: () => {},
  }),
}));

function renderCompare(search = '') {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[`/cryptography/compare${search}`]}><Compare/></MemoryRouter>);
}

it('opens directly to the saved result chooser', () => {
  const markup = renderCompare();
  expect(markup).toContain('<h2>Saved results</h2>');
  expect(markup).toContain('href="/cryptography/compare?ids=run-1"');
  expect(markup).not.toContain('Run comparison');
  expect(markup).not.toContain('Configure benchmark');
});

it.each(['?ids=run-1', '?view=saved&ids=run-1', '?id=run-1&job=job-1'])('preselects the saved result from %s', search => {
  expect(renderCompare(search)).toMatch(/<input\b[^>]*type="checkbox"[^>]*checked=""/);
});
