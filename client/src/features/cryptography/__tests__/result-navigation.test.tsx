import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it } from 'vitest';
import CryptographyLab from '..';

it.each([
  ['benchmark', 'Benchmark Lab'],
  ['security', 'Security Evaluation'],
  ['security/legacy', 'Security Evaluation'],
  ['protocols', 'Network &amp; Protocol Lab'],
  ['history', 'Experiment History &amp; Reports'],
  ['compare-saved', 'Compare Results'],
  ['registry', 'Algorithm Registry'],
  ['overview', 'Overview'],
])('keeps the %s navigation active on a result page', (origin, label) => {
  const query = new URLSearchParams({ from: origin, tab: 'Performance' });
  const markup = renderToStaticMarkup(<MemoryRouter initialEntries={[`/cryptography/experiments/run-1?${query}`]}>
    <Routes><Route path="/cryptography/*" element={<CryptographyLab/>}/></Routes>
  </MemoryRouter>);
  const navigation = markup.match(/<nav[^>]*aria-label="Cryptography research"[^>]*>(.*?)<\/nav>/)?.[1] ?? '';

  expect(navigation).toMatch(new RegExp(`<a\\b(?=[^>]*aria-label="${label}")(?=[^>]*aria-current="page")`));
  expect(navigation.match(/aria-current="page"/g)).toHaveLength(1);
});
