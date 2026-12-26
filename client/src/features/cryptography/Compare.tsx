import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from './api';
import { ComparisonReport } from './ComparisonReport';
import { Empty, Notice, PageTitle, Panel, ResourceState } from './components';
import { useResource } from './hooks';
import { date } from './utils';

const maxExperiments = 8;
const pageSize = 50;

export function Compare() {
  const [params, setParams] = useSearchParams();
  // An older comparison link used a single experiment ID and an optional job ID.
  const requestedIds = params.get('ids') ?? params.get('id') ?? '';
  const requested = [...new Set(requestedIds.split(',').filter(Boolean))].slice(0, maxExperiments);
  const requestedKey = requested.join(',');
  const [staged, setStaged] = useState<{ source: string; ids: string[] }>();
  const selection = staged?.source === requestedKey ? staged.ids : requested;
  const setSelection = (ids: string[]) => setStaged({ source: requestedKey, ids });
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const resource = useResource(`compare-experiments:${page}:${search}`, signal => api.savedExperiments(page, search, signal));
  const report = useResource(`saved-compare:${requestedKey}`, async signal => requested.length ? api.compare(requested, signal) : undefined);
  const items = resource.data?.items ?? [];
  const comparison = report.data;
  const busy = requested.length > 0 && report.loading;

  function compare() {
    if (!selection.length) return;
    if (selection.join(',') === requestedKey) report.retry();
    else setParams({ ids: selection.join(',') }, { replace: true });
    setStaged(undefined);
  }

  return <div className="crypto-lab-workflow crypto-stack crypto-compare-page">
    <PageTitle title="Compare results" description="Compare saved measurements against a baseline and download the result sheet."/>
    <ResourceState {...resource} hasData={!!resource.data}/>
    <Panel title="Saved results" subtitle="Open a result with multiple targets or select several experiments to compare.">
      <form className="crypto-toolbar crypto-compare-filters" onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setPage(1); }}>
        <label>Search experiments<input type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)} placeholder="Name, ID, or implementation"/></label>
        <button className="crypto-button" type="submit">Search</button>
        {search && <button className="crypto-button" type="button" onClick={() => { setQuery(''); setSearch(''); setPage(1); }}>Reset search</button>}
        <button className="crypto-button" type="button" disabled={resource.loading} onClick={resource.retry}>Refresh list</button>
      </form>
      <fieldset disabled={busy} className="crypto-comparison-picks"><legend>Saved experiments · {selection.length} selected</legend>
        {items.map(item => {
          const targets = item.configuration.protocol?.kind === 'tls' ? item.configuration.protocol.groups : item.configuration.implementationIds;
          return <div key={item.id} className="crypto-saved-compare-item">
            <label className="crypto-check">
              <input type="checkbox" checked={selection.includes(item.id)} disabled={!selection.includes(item.id) && selection.length >= maxExperiments}
                onChange={event => setSelection(event.target.checked ? [...selection, item.id] : selection.filter(id => id !== item.id))}/>
              <span>{item.name}<small>{item.experimentType} · {targets.length} {targets.length === 1 ? 'target' : 'targets'} · {date(item.updatedAt)}</small>
                <small>{targets.join(', ')}</small></span>
            </label>
            {targets.length >= 2 && <Link to={{ search: `?ids=${encodeURIComponent(item.id)}` }} onClick={() => setStaged(undefined)} aria-label={`Open result for ${item.name}`}>Open result</Link>}
          </div>;
        })}
        {resource.data && !items.length && <Empty title={search ? 'No saved results match this search' : page === 1 ? 'No saved results yet' : 'No saved results on this page'}>
          {search ? 'Try another experiment name or implementation ID.' : <Link to="/cryptography/history">Check run status in History</Link>}
        </Empty>}
      </fieldset>
      <div className="crypto-actions">
        <button className="crypto-button crypto-primary" disabled={busy || !selection.length} onClick={() => void compare()}>{busy ? 'Loading saved results…' : 'Load results'}</button>
        <button className="crypto-button" disabled={busy || !selection.length} onClick={() => setSelection([])}>Clear selection</button>
        {(page > 1 || (resource.data?.total ?? 0) > pageSize) && <>
          <button className="crypto-button" disabled={page === 1 || resource.loading} onClick={() => setPage(page - 1)}>Previous page</button>
          <span>Page {page}</span>
          <button className="crypto-button" disabled={resource.loading || page * pageSize >= (resource.data?.total ?? 0)} onClick={() => setPage(page + 1)}>Next page</button>
        </>}
      </div>
    </Panel>
    {!!requested.length && <ResourceState {...report} hasData={!!comparison}/>}
    {comparison && <>
      {requestedKey !== selection.join(',') && <Notice>Load the new selection to update the report below.</Notice>}
      <ComparisonReport key={requestedKey} items={comparison.items} workloadMatched={comparison.workloadMatched ?? comparison.comparable} warnings={comparison.warnings}/>
    </>}
  </div>;
}
