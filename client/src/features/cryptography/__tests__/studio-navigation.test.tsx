import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it } from 'vitest';
import CryptographyLab from '..';
import { projectPage } from '../studio-api';

it('keeps the Cryptography Lab navigation and Registry tab active while opening a project', () => {
  const markup = renderToStaticMarkup(<MemoryRouter initialEntries={[projectPage('draft-1')]}>
    <Routes><Route path="/cryptography/*" element={<CryptographyLab/>}/></Routes>
  </MemoryRouter>);

  expect(markup).toContain('aria-label="Cryptography research"');
  expect(markup).toMatch(/<a\b(?=[^>]*aria-label="Algorithm Registry")(?=[^>]*aria-current="page")/);
  expect(markup).toContain('Back to My Research');
});
