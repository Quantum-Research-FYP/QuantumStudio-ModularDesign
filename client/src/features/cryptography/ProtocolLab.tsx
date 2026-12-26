import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from './api';
import { ActiveRunNotice, Empty, JsonView, Notice, PageTitle, Panel, ResourceState, StatusBadge } from './components';
import { implementationTarget, LabRunReview, LabTargetTable, revealInvalidSetting, type LabTarget } from './LabSetup';
import { TargetSource } from './TargetSource';
import { RawJson, ResultGroups } from './ResultGroups';
import { ConnectionTrialsChart } from './ProtocolCharts';
import { useResource, useRunAvailability } from './hooks';
import type { Configuration, Implementation, ProtocolAuth, ProtocolCapabilities, ProtocolKind, ProtocolPlan, ProtocolResult, ProtocolScenario, Result } from './types';
import { date, duration, errorMessage } from './utils';

const scenarioNames: Record<ProtocolScenario, string> = {
  single: 'Single full handshake', repeated: 'Repeated establishments',
  concurrent: 'Concurrent connections', resumed: 'Session resumption', transfer: 'Application data transfer',
};
const authNames: Record<ProtocolAuth, string> = { rsa: 'RSA-PSS (RSA-2048)', ecdsa: 'ECDSA P-256', ed25519: 'Ed25519', none: 'Unauthenticated' };
const modes: Record<ProtocolKind, string> = { tls: 'TLS 1.3', 'key-establishment': 'Standalone key establishment' };

export function ProtocolLab() {
  const [params] = useSearchParams();
  const duplicate = params.get('duplicate');
  const resource = useResource(`protocol-lab-${duplicate ?? ''}`, async signal => {
    const [caps, catalog, history, source] = await Promise.all([
      api.capabilities(signal), api.implementations(signal), api.experiments(signal),
      duplicate ? api.experiment(duplicate, signal) : undefined,
    ]);
    return { caps, catalog: catalog.items, history: history.items.filter(item => item.experimentType === 'protocol').slice(0, 5), source };
  });
  const data = resource.data;
  return <div className="crypto-lab-workflow"><PageTitle title="Network & Protocol Lab" description="Measure real communication between isolated participants on local TCP loopback."/>
    <ResourceState {...resource} hasData={!!data}/>
    {data && <>
      {data.caps.protocols ? <ProtocolForm key={duplicate ?? 'new'} capabilities={data.caps.protocols} catalog={data.catalog}
        timeout={data.caps.limits.timeoutSeconds} repetitionsLimit={data.caps.limits.maxRepetitions} source={data.source?.configuration}/> : <Notice>The worker does not advertise protocol workloads.</Notice>}
      <Panel title="Recent protocol experiments" className="crypto-protocol-history">{data.history.length ? data.history.map(item =>
        <div key={item.id} className="crypto-report-row"><div><Link to={`/cryptography/experiments/${item.id}?from=protocols`}>{item.name}</Link><small>{date(item.createdAt)}</small></div><StatusBadge value={item.status}/></div>)
        : <Empty title="No saved protocol experiments"/>}</Panel>
    </>}
  </div>;
}

function ProtocolForm({ capabilities, catalog, timeout, repetitionsLimit, source }: {
  capabilities: ProtocolCapabilities; catalog: Implementation[]; timeout: number; repetitionsLimit: number; source?: Configuration;
}) {
  const navigate = useNavigate();
  const runAvailability = useRunAvailability();
  const eligible = catalog.filter(item => item.available && (item.category === 'kem' || (item.category === 'key-agreement' && item.protocolWireVersion === 1)));
  const [kind, setKind] = useState<ProtocolKind>(source?.protocol?.kind ?? (capabilities.tls.groups.length ? 'tls' : 'key-establishment'));
  const [scenario, setScenario] = useState<ProtocolScenario>(source?.protocol?.scenario ?? 'repeated');
  const [group, setGroup] = useState<string | undefined>(source?.protocol?.groups[0]
    ?? (capabilities.tls.groups.includes('X25519') ? 'X25519' : capabilities.tls.groups[0]));
  const [implementation, setImplementation] = useState<string | undefined>(source?.implementationIds[0]
    ?? (eligible.find(item => item.id === 'cryptography-x25519') ?? eligible[0])?.id);
  const [authentication, setAuthentication] = useState<ProtocolAuth>(source?.protocol?.authentication === 'none'
    ? 'ecdsa' : source?.protocol?.authentication ?? (capabilities.tls.authentication.includes('ecdsa') ? 'ecdsa' : capabilities.tls.authentication[0]));
  const [connections, setConnections] = useState(source?.protocol?.connections ?? 4);
  const [concurrency, setConcurrency] = useState(source?.protocol?.concurrency ?? 2);
  const [payload, setPayload] = useState(source?.protocol?.payloadBytes ?? 16384);
  const [repetitions, setRepetitions] = useState(source?.repetitions ?? Math.min(10, repetitionsLimit));
  const [warmup, setWarmup] = useState(source?.warmup ?? 1);
  const [seed, setSeed] = useState(source?.inputSeed ?? 42);
  const [resources, setResources] = useState(source?.protocol?.resources ?? true);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const tls = kind === 'tls';
  const choices: LabTarget[] = tls ? capabilities.tls.groups.map(group => ({
    id: group, name: group, detail: group.includes('MLKEM') ? 'Hybrid key establishment' : 'Classical key establishment',
    provider: 'TLS provider', version: capabilities.tls.version ?? undefined, available: true,
  })) : eligible.map(implementationTarget);
  const search = query.trim().toLowerCase();
  const visible = choices.filter(item => `${item.name} ${item.detail ?? ''} ${item.provider}`.toLowerCase().includes(search));
  const target = tls ? group : implementation;
  const setTarget = tls ? setGroup : setImplementation;
  const selected = target ? [target] : [];
  const selectedTargets = choices.filter(item => selected.includes(item.id));
  const totalConnections = scenario === 'single' ? 1 : connections;
  const activeConcurrency = scenario === 'concurrent' ? concurrency : 1;
  const payloadBytes = scenario === 'transfer' ? payload : 1;
  const trialCount = repetitions * selected.length;
  const attempts = trialCount * (warmup + totalConnections) * (scenario === 'resumed' ? 2 : 1);
  const constrained = attempts > 600 || trialCount > 50 || activeConcurrency > totalConnections || attempts * payloadBytes * 2 > 64 * 1024 ** 2;
  const missingTargets = selectedTargets.length !== selected.length;
  const authenticationUnavailable = tls && !capabilities.tls.authentication.includes(authentication as Exclude<ProtocolAuth, 'none'>);
  const invalid = !selected.length || missingTargets || authenticationUnavailable;
  const runName = tls ? 'TLS handshake benchmark' : 'Standalone key establishment benchmark';
  const suggestedName = (selectedTargets[0] ? `${selectedTargets[0].name} · ${runName}` : runName).slice(0, 200);

  function setMode(next: ProtocolKind) {
    setKind(next);
    setQuery('');
    if (next === 'key-establishment' && (scenario === 'resumed' || scenario === 'transfer')) setScenario('repeated');
  }
  async function run() {
    if (busy || runAvailability.blocked || invalid || constrained || !target) return;
    setBusy(true); setError('');
    try {
      const maxWait = Math.min(120, timeout, ...eligible.filter(item => selected.includes(item.id)).flatMap(item => item.manifest ? [item.manifest.resources.timeoutSeconds] : []));
      const configuration: Configuration = { implementationIds: tls ? [] : selected, operations: tls ? [] : ['keygen'],
        messageSizes: [], iterations: 1, warmup, repetitions, inputSeed: seed, randomizeOrder: true, timeoutSeconds: maxWait,
        protocol: { kind, scenario, groups: tls ? selected : [], baseline: target, authentication: tls ? authentication : 'none',
          network: 'loopback', payloadBytes, connections: totalConnections, concurrency: activeConcurrency, resources } };
      const id = saved || (await api.create({ name: name.trim() || suggestedName, experimentType: 'protocol', configuration })).id;
      setSaved(id);
      const job = await api.run(id);
      navigate(`/cryptography/experiments/${encodeURIComponent(id)}?job=${encodeURIComponent(job.id)}&from=protocols`);
    } catch (e) { setError(errorMessage(e)); runAvailability.refresh(); } finally { setBusy(false); }
  }
  return <form className="crypto-benchmark" onInvalidCapture={revealInvalidSetting}
    onSubmit={event => { event.preventDefault(); void run(); }}>
    {runAvailability.activeRun && <ActiveRunNotice run={runAvailability.activeRun}/>}
    <fieldset className="crypto-configuration-fieldset crypto-stack" disabled={busy || !!saved}>
      <Panel title="Choose a protocol target" subtitle="Select one TLS group or key establishment implementation." className="crypto-registry-catalog">
        <TargetSource disabled={busy || !!saved}>
          <div className="crypto-toolbar crypto-registry-toolbar crypto-benchmark-toolbar" role="search" aria-label="Filter protocol targets">
            <label>Search<span className="crypto-search"><Search size={15} aria-hidden="true"/>
              <input type="search" value={query} placeholder="Name, classification, or provider" onChange={event => setQuery(event.target.value)}/>
            </span></label>
            <label>Protocol<select value={kind} onChange={event => setMode(event.target.value as ProtocolKind)}>
              {capabilities.adapters.map(adapter => <option key={adapter.kind} value={adapter.kind} disabled={adapter.kind === 'tls' && !capabilities.tls.groups.length}>{adapter.name}</option>)}
            </select></label>
            {query && <button type="button" className="crypto-button" onClick={() => setQuery('')}>Clear search</button>}
          </div>
          <div className="crypto-benchmark-selection">
            <p className="crypto-muted" role="status">{visible.length} of {choices.length} listed · {selected.length} selected</p>
            {target && <button type="button" className="crypto-button" onClick={() => setTarget(undefined)}>Clear selection</button>}
          </div>
          <LabTargetTable targets={visible} selected={target} onChange={setTarget}
            emptyTitle={choices.length ? 'No matching targets' : 'No compatible targets'}
            emptyText={choices.length ? 'Clear the search or try another name.' : 'Choose another protocol if one is available.'}/>
        </TargetSource>
      </Panel>

      <Panel title="Configure workload" subtitle={tls ? 'Measure handshakes and traffic over local TCP loopback.' : 'Measure a shared-secret exchange over local TCP loopback.'}>
        <div className="crypto-form-grid">
          <label className="crypto-field">Scenario<select value={scenario} onChange={event => setScenario(event.target.value as ProtocolScenario)}>
            {capabilities.adapters.find(adapter => adapter.kind === kind)?.scenarios.map(id => <option key={id} value={id}>{!tls && id === 'single' ? 'Single establishment' : scenarioNames[id]}</option>)}
          </select></label>
          <label className="crypto-field">Independent repetitions<input required type="number" min={1} max={repetitionsLimit}
            value={Number.isNaN(repetitions) ? '' : repetitions} onChange={event => setRepetitions(event.target.valueAsNumber)}/></label>
          {scenario !== 'single' && <label className="crypto-field">Connections per repetition<input required type="number" min={1} max={32}
            value={Number.isNaN(connections) ? '' : connections} onChange={event => setConnections(event.target.valueAsNumber)}/></label>}
          {scenario === 'concurrent' && <label className="crypto-field">Client concurrency<input required type="number" min={2} max={8}
            value={Number.isNaN(concurrency) ? '' : concurrency} onChange={event => setConcurrency(event.target.valueAsNumber)}/></label>}
          {scenario === 'transfer' && <label className="crypto-field">Payload bytes per direction<input required type="number" min={1} max={262144}
            value={Number.isNaN(payload) ? '' : payload} onChange={event => setPayload(event.target.valueAsNumber)}/></label>}
          {tls && <label className="crypto-field">Server certificate authentication<select value={authentication}
            onChange={event => setAuthentication(event.target.value as ProtocolAuth)}>
            {capabilities.tls.authentication.map(id => <option value={id} key={id}>{authNames[id]}</option>)}
          </select></label>}
        </div>
        <details className="crypto-benchmark-advanced">
          <summary>Advanced network settings</summary>
          <div className="crypto-form-grid">
            <label className="crypto-field">Warmup connections<input required type="number" min={0} max={8}
              value={Number.isNaN(warmup) ? '' : warmup} onChange={event => setWarmup(event.target.valueAsNumber)}/></label>
            <label className="crypto-field">Execution-order seed<input required type="number" min={0} max={2147483647}
              value={Number.isNaN(seed) ? '' : seed} onChange={event => setSeed(event.target.valueAsNumber)}/></label>
          </div>
          <label className="crypto-check"><input type="checkbox" checked={resources} onChange={event => setResources(event.target.checked)}/>
            Measure participant CPU time and process memory
          </label>
          <p className="crypto-muted">{tls ? 'IPv4 loopback · TLS_AES_128_GCM_SHA256' : 'IPv4 loopback · No peer authentication'}</p>
          {(capabilities.network.some(profile => !profile.supported) || capabilities.unavailable.length > 0) &&
            <details><summary>Unavailable measurements and network profiles</summary><ul>
              {[...new Set([...capabilities.network.filter(profile => !profile.supported).map(profile => profile.reason), ...capabilities.unavailable])].map(reason => <li key={reason}>{reason}</li>)}
            </ul></details>}
        </details>
      </Panel>
    </fieldset>

    <LabRunReview title="Review protocol run" metrics={[
      { label: 'Targets', value: selected.length },
      { label: 'Trials', value: Number.isFinite(trialCount) ? trialCount.toLocaleString() : '—' },
      { label: 'Connections', value: Number.isFinite(attempts) ? attempts.toLocaleString() : '—' },
    ]} targets={selectedTargets} name={name} suggestedName={suggestedName} onName={setName} busy={busy} error={error}
      disabled={runAvailability.blocked || invalid || constrained} savedHref={saved ? `/cryptography/experiments/${encodeURIComponent(saved)}?from=protocols` : undefined}
      runLabel="Run protocol benchmark" hint={!target ? 'Choose a target to continue.' : undefined}>
      <p className="crypto-benchmark-samples">{modes[kind]} · {scenarioNames[scenario]}
        {warmup > 0 || scenario === 'resumed' ? ' · Connection count includes setup traffic' : ''}</p>
      {missingTargets && <Notice error>The selected target is unavailable. Choose another target.</Notice>}
      {authenticationUnavailable && <Notice error>TLS certificate authentication is unavailable for this configuration.</Notice>}
      {constrained && <Notice error>Reduce repetitions, concurrency or payload to fit the workload budget.</Notice>}
    </LabRunReview>
  </form>;
}

export const protocolTabs = ['Overview', 'Handshake Performance', 'Network Traffic', 'Throughput', 'Client & Server Resources', 'Protocol Configuration', 'Statistical Analysis', 'Raw Data', 'Logs'] as const;
type ProtocolTab = typeof protocolTabs[number];
const labels: Record<string, string> = {
  handshakeNs: 'Client TLS handshake', establishmentNs: 'Connection establishment', tcpNs: 'TCP connect',
  firstResponseNs: 'Time to first application response', applicationNs: 'Application exchange',
  clientSentBytes: 'Client TCP payload sent', serverSentBytes: 'Server TCP payload sent',
  clientHandshakeBytes: 'Client handshake socket bytes', serverHandshakeBytes: 'Server handshake socket bytes',
  completionRate: 'Completion rate', connectionsPerSecond: 'Completed connections/s', applicationBytesPerSecond: 'Application bytes/s',
  clientCpuNs: 'Client thread CPU time', serverCpuNs: 'Server thread CPU time',
  clientPeakRssBytes: 'Client process peak RSS', serverPeakRssBytes: 'Server process peak RSS',
};
const groupsByTab: Partial<Record<ProtocolTab, string[]>> = {
  Overview: ['establishmentNs', 'completionRate', 'connectionsPerSecond'],
  'Handshake Performance': ['handshakeNs', 'establishmentNs', 'tcpNs', 'firstResponseNs'],
  'Network Traffic': ['clientSentBytes', 'serverSentBytes', 'clientHandshakeBytes', 'serverHandshakeBytes'],
  Throughput: ['connectionsPerSecond', 'applicationBytesPerSecond', 'applicationNs', 'completionRate'],
  'Client & Server Resources': ['clientCpuNs', 'serverCpuNs', 'clientPeakRssBytes', 'serverPeakRssBytes'],
};
const numerical = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
function display(metric: string, value: number) {
  if (metric.endsWith('Ns')) return duration(value);
  if (metric.endsWith('Bytes')) return `${numerical(value)} B`;
  if (metric === 'completionRate') return `${numerical(value * 100)}%`;
  return numerical(value);
}
function latencyHistograms(trials: ProtocolResult['trials']) {
  const observations = trials.flatMap(trial => trial.samples.flatMap(sample => {
    const timing = sample.handshakeNs ?? sample.establishmentNs;
    return sample.status === 'completed' && timing !== undefined ? [{ target: trial.target, timing }] : [];
  }));
  const lower = observations.reduce((min, item) => Math.min(min, item.timing), Infinity);
  const upper = observations.reduce((max, item) => Math.max(max, item.timing), 0);
  const width = Math.max(1, Math.ceil((upper - lower + 1) / 8));
  const counts = new Map<string, number[]>();
  let maximum = 1;
  for (const { target, timing } of observations) {
    const bins = counts.get(target) ?? Array<number>(8).fill(0);
    const bin = Math.floor((timing - lower) / width);
    bins[bin]++;
    counts.set(target, bins);
    maximum = Math.max(maximum, bins[bin]);
  }
  return { lower, width, counts, maximum };
}

function LatencyDistribution({ histogram, target }: { histogram: ReturnType<typeof latencyHistograms>; target: string }) {
  const { lower, width, maximum } = histogram;
  const counts = histogram.counts.get(target);
  if (!counts) return <Empty title="No successful latency observations"/>;
  const bins = counts.map((count, index) => ({ bin: index + 1, count,
    range: `${duration(lower + index * width)}–${duration(lower + (index + 1) * width - 1)}` }));
  return <>
    <div className="crypto-chart" role="img" aria-label={`Latency histogram for ${target}. Counts by bin are listed in the data table.`}>
      <ResponsiveContainer width="100%" height="100%"><BarChart data={bins} margin={{ top: 12, right: 16, bottom: 15 }}>
        <CartesianGrid vertical={false} stroke="var(--color-border-strong)"/>
        <XAxis dataKey="bin" tick={{ fill: 'var(--crypto-muted)' }} label={{ value: 'Latency bin', position: 'insideBottom', offset: -8, fill: 'var(--crypto-muted)' }}/>
        <YAxis allowDecimals={false} domain={[0, maximum]} tick={{ fill: 'var(--crypto-muted)' }}/>
        <Tooltip labelFormatter={value => bins[Number(value) - 1]?.range ?? value}
          contentStyle={{ background: 'var(--color-surface)', color: 'var(--color-text)', borderColor: 'var(--color-border-strong)' }}/>
        <Bar name="Observations" dataKey="count" fill="var(--crypto-series-1)" maxBarSize={40} isAnimationActive={false}/>
      </BarChart></ResponsiveContainer>
    </div>
    <details className="crypto-data-table"><summary>View histogram data</summary><div className="crypto-table-wrap"><table className="crypto-distribution">
    <caption>Observed sample distribution with common bins and scale across targets. Connections from the same repetition can be correlated.</caption>
    <thead><tr><th scope="col">Bin</th><th scope="col">Latency range</th><th scope="col">Observations</th></tr></thead>
    <tbody>{bins.map(({ bin, range, count }) => <tr key={bin}>
      <th scope="row">{bin}</th><td>{range}</td><td>{count}</td>
    </tr>)}</tbody>
  </table></div></details></>;
}

export function ProtocolResults({ result, section = 'Overview' }: { result: Result; section?: ProtocolTab }) {
  const data = result.protocolResult, plan = result.configuration.protocol;
  if (!data || !plan) return <Empty title="No protocol evidence retained"/>;
  const selected = groupsByTab[section] ?? Object.keys(labels);
  const rows = data.summaries.flatMap(entry => selected.flatMap(metric => entry.metrics[metric] ? [{ target: entry.target, metric, stat: entry.metrics[metric] }] : []));
  const maxima = Object.fromEntries(selected.map(key => [key, Math.max(1, ...rows.filter(row => row.metric === key).map(row => Math.max(row.stat.confidenceInterval95?.[1] ?? 0, row.stat.mean)))]));
  const implementations = new Map(result.implementations.map(item => [item.id, item]));
  const configuredTargets = plan.kind === 'tls' ? plan.groups : result.configuration.implementationIds;
  const targets = [...new Set([...configuredTargets, ...data.trials.map(t => t.target), ...data.summaries.map(s => s.target), ...data.comparisons.map(c => c.target)])]
    .map(id => ({ id, name: implementations.get(id)?.name ?? id }));
  const histogram = section === 'Statistical Analysis' ? latencyHistograms(data.trials) : undefined;

  return <div className="crypto-stack">
    {section === 'Overview' && <Notice>Loopback data describes this local host and workload.</Notice>}
    {section === 'Protocol Configuration' && <Panel title="Run configuration"><JsonView value={{ plan, environment: result.environment }}/></Panel>}
    {targets.length ? <ResultGroups targets={targets} label={plan.kind === 'tls' ? 'TLS group' : 'Implementation'}>{target => {
      const scoped = { ...data, trials: data.trials.filter(t => t.target === target),
        summaries: data.summaries.filter(s => s.target === target), comparisons: data.comparisons.filter(c => c.target === target) };
      const implementation = implementations.get(target);
      return <>
        <ProtocolTargetOutput data={scoped} plan={plan} section={section} rows={rows.filter(row => row.target === target)} maxima={maxima}/>
        {section === 'Throughput' && <ConnectionTrialsChart trials={scoped.trials}/>}
        {section === 'Protocol Configuration' && implementation && <Panel title="Implementation provenance"><JsonView value={implementation}/></Panel>}
        {histogram && <Panel title="Latency distribution"><LatencyDistribution histogram={histogram} target={target}/></Panel>}
      </>;
    }}</ResultGroups> : <Empty title="No targets recorded"/>}
    {section === 'Raw Data' && <Panel title="Raw protocol result"><RawJson title="View complete run JSON" value={result}/></Panel>}
  </div>;
}

function ProtocolTargetOutput({ data, plan, section, rows, maxima }: {
  data: ProtocolResult; plan: ProtocolPlan; section: ProtocolTab;
  rows: { target: string; metric: string; stat: ProtocolResult['summaries'][number]['metrics'][string] }[];
  maxima: Record<string, number>;
}) {
  const first = data.trials.flatMap(t => t.samples).find(sample => sample.negotiated);
  if (section === 'Protocol Configuration') return <Panel title="Observed protocol settings">
    {first?.negotiated ? <dl className="crypto-metadata"><div><dt>Provider</dt><dd>{data.provider}</dd></div>
      <div><dt>Negotiated groups</dt><dd>{[...new Set(data.trials.flatMap(t => t.samples.flatMap(s => s.negotiated ? [s.negotiated.group] : [])))].join(', ')}</dd></div>
      <div><dt>Version and cipher</dt><dd>{first.negotiated.version} · {first.negotiated.cipher}</dd></div>
      <div><dt>Certificate authentication</dt><dd>{authNames[plan.authentication]}{first.negotiated.resumed ? ' · verified during ticket priming' : ''}</dd></div>
      <div><dt>Session reused</dt><dd>{first.negotiated.resumed ? 'Yes' : 'No'}</dd></div></dl>
      : plan.kind === 'tls' ? <Empty title="No TLS negotiation recorded"/> : <p>Standalone exchange. The participants compared locally derived secrets without authenticating peers.</p>}
  </Panel>;
  if (section === 'Raw Data') return <Panel title="Raw target evidence"><RawJson title="View target trials, summaries, and comparisons" value={{ trials: data.trials, summaries: data.summaries, comparisons: data.comparisons }}/></Panel>;
  return <>
    {section === 'Overview' && <><Panel title="Protocol result" subtitle={`${modes[plan.kind]} · ${scenarioNames[plan.scenario]} · IPv4 loopback`}>
      <p>{data.trials.reduce((n, t) => n + t.completed, 0)} completed · {data.trials.reduce((n, t) => n + t.failed, 0)} failed · {data.trials.length} independent trials</p>
      {first?.negotiated && <p>{first.negotiated.version} · {first.negotiated.cipher} · {authNames[plan.authentication]}{first.negotiated.resumed ? ' · sessions resumed' : ''}</p>}
      <details><summary>Protocol sequence (illustrative)</summary><ol><li>Client → server over loopback TCP.</li>
        <li>{plan.kind === 'tls' ? 'Client and server exchange TLS 1.3 handshake records.' : 'Server sends its public key. Client sends a ciphertext or its own public key.'}</li>
        <li>{plan.kind === 'tls' ? 'Client sends synthetic payload. Server echoes it.' : 'Server sends a public completion marker. The test harness checks local agreement.'}</li></ol></details>
    </Panel></>}
    {section === 'Network Traffic' && <Panel title="Traffic measurement boundary"><p>{data.trafficScope}</p>
      {first?.negotiated && <p>First retained full handshake: {first.certificateDerBytes ?? 'no certificate sent in resumption'} {first.certificateDerBytes ? 'DER certificate bytes' : ''}{first.negotiated.signatureBytes ? ` · ${first.negotiated.signatureBytes} CertificateVerify signature bytes` : ''}.</p>}</Panel>}
    {section === 'Client & Server Resources' && <Notice>{data.participantMemoryScope}. CPU is measured on each connection’s handling thread. Hardware counters and energy are unavailable.</Notice>}
    <Panel title={section === 'Overview' ? 'Measured metrics' : section} subtitle="Estimates use one observation per independent repetition.">
      {rows.length ? <div className="crypto-table-wrap"><table className="crypto-distribution"><caption>Summary of recorded measurements</caption>
        <thead><tr><th>Metric</th><th>Mean</th><th>Median / p95</th><th>95% interval</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.metric}><th scope="row">{labels[row.metric]}</th>
            <td><meter aria-label={labels[row.metric]} min={0} max={maxima[row.metric]} value={row.stat.mean}/>{display(row.metric, row.stat.mean)}</td>
            <td>{display(row.metric, row.stat.median)} / {display(row.metric, row.stat.p95)}</td>
            <td>{row.stat.confidenceInterval95 ? <><svg className="crypto-protocol-interval" viewBox="0 0 100 14" aria-hidden="true">
              <line x1={95 * row.stat.confidenceInterval95[0] / maxima[row.metric] + 2} x2={95 * row.stat.confidenceInterval95[1] / maxima[row.metric] + 2} y1="7" y2="7"/>
              <circle cx={95 * row.stat.mean / maxima[row.metric] + 2} cy="7" r="3"/>
            </svg>{row.stat.confidenceInterval95.map(v => display(row.metric, v)).join(' – ')}</> : 'Not estimated'}</td>
          </tr>)}</tbody>
      </table></div> : <Empty title="This scenario has no measurements for this section"/>}
    </Panel>
  </>;
}
