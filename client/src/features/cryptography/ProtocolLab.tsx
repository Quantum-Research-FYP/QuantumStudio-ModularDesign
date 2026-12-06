import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from './api';
import { Empty, ExperimentStep, JsonView, Notice, PageTitle, Panel, ResourceState, StatusBadge } from './components';
import { useResource } from './hooks';
import type { Configuration, Implementation, ProtocolAuth, ProtocolCapabilities, ProtocolKind, ProtocolScenario, Result } from './types';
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
  return <><PageTitle title="Network & Protocol Lab" description="Measure real communication between isolated participants on local TCP loopback."/>
    <ResourceState {...resource} hasData={!!data}/>
    {data && <>
      <p className="crypto-muted">{data.caps.workers.available} of {data.caps.workers.total} worker slots available</p>
      {data.caps.protocols ? <ProtocolForm key={duplicate ?? 'new'} capabilities={data.caps.protocols} catalog={data.catalog}
        timeout={data.caps.limits.timeoutSeconds} repetitionsLimit={data.caps.limits.maxRepetitions} source={data.source?.configuration}/> : <Notice>The worker does not advertise protocol workloads.</Notice>}
      <Panel title="Recent protocol experiments">{data.history.length ? data.history.map(item =>
        <div key={item.id} className="crypto-report-row"><div><Link to={`/cryptography/experiments/${item.id}`}>{item.name}</Link><small>{date(item.createdAt)}</small></div><StatusBadge value={item.status}/></div>)
        : <Empty title="No saved protocol experiments"/>}</Panel>
    </>}
  </>;
}

function ProtocolForm({ capabilities, catalog, timeout, repetitionsLimit, source }: {
  capabilities: ProtocolCapabilities; catalog: Implementation[]; timeout: number; repetitionsLimit: number; source?: Configuration;
}) {
  const navigate = useNavigate();
  const [kind, setKind] = useState<ProtocolKind>(source?.protocol?.kind ?? (capabilities.tls.groups.length ? 'tls' : 'key-establishment'));
  const [scenario, setScenario] = useState<ProtocolScenario>(source?.protocol?.scenario ?? 'repeated');
  const [groups, setGroups] = useState(source?.protocol?.groups ?? ['X25519', 'X25519MLKEM768'].filter(g => capabilities.tls.groups.includes(g)));
  const [implementations, setImplementations] = useState(source?.implementationIds ?? ['cryptography-x25519', 'pqcrypto-ml-kem-768']);
  const [baseline, setBaseline] = useState(source?.protocol?.baseline ?? '');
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
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const tls = kind === 'tls';
  const eligible = catalog.filter(item => item.available && (item.category === 'kem' || (item.category === 'key-agreement' && item.protocolWireVersion === 1)));
  const choices = tls ? capabilities.tls.groups.map(group => ({ id: group, name: group })) : eligible;
  const selected = tls ? groups : implementations;
  const effectiveBaseline = selected.includes(baseline) ? baseline : selected[0];
  const totalConnections = scenario === 'single' ? 1 : connections;
  const activeConcurrency = scenario === 'concurrent' ? concurrency : 1;
  const payloadBytes = scenario === 'transfer' ? payload : 1;
  const trialCount = repetitions * selected.length;
  const attempts = trialCount * (warmup + totalConnections) * (scenario === 'resumed' ? 2 : 1);
  const constrained = attempts > 600 || trialCount > 50 || activeConcurrency > totalConnections || attempts * payloadBytes * 2 > 64 * 1024 ** 2;
  const invalid = !selected.length || !selected.every(id => choices.some(item => item.id === id)) || (tls && !capabilities.tls.authentication.includes(authentication as Exclude<ProtocolAuth, 'none'>));

  function setMode(next: ProtocolKind) {
    setKind(next);
    if (next === 'key-establishment' && (scenario === 'resumed' || scenario === 'transfer')) setScenario('repeated');
  }
  function choose(id: string, checked: boolean) {
    const next = checked ? [...selected, id] : selected.filter(item => item !== id);
    if (tls) setGroups(next);
    else setImplementations(next);
  }
  async function run() {
    setBusy(true); setError('');
    try {
      const maxWait = Math.min(120, timeout, ...eligible.filter(item => selected.includes(item.id)).flatMap(item => item.manifest ? [item.manifest.resources.timeoutSeconds] : []));
      const configuration: Configuration = { implementationIds: tls ? [] : selected, operations: tls ? [] : ['keygen'],
        messageSizes: [], iterations: 1, warmup, repetitions, inputSeed: seed, randomizeOrder: true, timeoutSeconds: maxWait,
        protocol: { kind, scenario, groups: tls ? selected : [], baseline: effectiveBaseline, authentication: tls ? authentication : 'none',
          network: 'loopback', payloadBytes, connections: totalConnections, concurrency: activeConcurrency, resources } };
      const id = saved || (await api.create({ name: name.trim(), experimentType: 'protocol', configuration })).id;
      setSaved(id);
      const job = await api.run(id);
      navigate(`/cryptography/experiments/${encodeURIComponent(id)}?job=${encodeURIComponent(job.id)}`);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return <form className="crypto-stack" onSubmit={event => { event.preventDefault(); void run(); }}>
    <fieldset className="crypto-configuration-fieldset crypto-stack" disabled={busy || !!saved}>
      <ExperimentStep step={1} subtitle="Choose a protocol and scenario, then select compatible targets.">
        <div className="crypto-grid-two">
          <label className="crypto-field">Protocol<select value={kind} onChange={event => setMode(event.target.value as ProtocolKind)}>
            {capabilities.adapters.map(adapter => <option key={adapter.kind} value={adapter.kind} disabled={adapter.kind === 'tls' && !capabilities.tls.groups.length}>{adapter.name}</option>)}
          </select></label>
          <label className="crypto-field">Scenario<select value={scenario} onChange={event => setScenario(event.target.value as ProtocolScenario)}>
            {capabilities.adapters.find(adapter => adapter.kind === kind)?.scenarios.map(id => <option key={id} value={id}>{!tls && id === 'single' ? 'Single establishment' : scenarioNames[id]}</option>)}
          </select></label>
        </div>
        <p className="crypto-muted">{tls ? `${capabilities.tls.version ?? 'TLS provider unavailable'} · TLS_AES_128_GCM_SHA256` : 'Two-party shared-secret comparison with no peer authentication.'}</p>
        <div className="crypto-comparison-picks">{choices.map(item => <label className="crypto-check" key={item.id}>
          <input type="checkbox" checked={selected.includes(item.id)} disabled={!selected.includes(item.id) && selected.length >= 5}
            onChange={event => choose(item.id, event.target.checked)}/>
          <span>{item.name}{tls && <small>{item.id.includes('MLKEM') ? 'Standardized hybrid key establishment' : 'Classical key establishment'}</small>}</span>
        </label>)}</div>
        {selected.some(id => !choices.some(choice => choice.id === id)) && <button type="button" className="crypto-button" onClick={() => tls ? setGroups([]) : setImplementations([])}>Clear unavailable selections</button>}
      </ExperimentStep>
      <ExperimentStep step={2}>
        <div className="crypto-grid-two">
          <label className="crypto-field">Baseline<select value={effectiveBaseline ?? ''} onChange={event => setBaseline(event.target.value)}>
            {!selected.length && <option value="">Select targets</option>}
            {selected.map(id => <option key={id} value={id}>{choices.find(item => item.id === id)?.name ?? id}</option>)}
          </select></label>
          {tls && <label className="crypto-field">Server certificate authentication<select value={authentication} onChange={event => setAuthentication(event.target.value as ProtocolAuth)}>
            {capabilities.tls.authentication.map(id => <option value={id} key={id}>{authNames[id]}</option>)}
          </select></label>}
        </div>
        {tls && <Notice>Hybrid key establishment uses the selected classical certificate authentication.</Notice>}
        <h3>Network and workload</h3>
        <div className="crypto-grid-two">
          <label className="crypto-field">Network environment<select defaultValue="loopback">
            {capabilities.network.map(profile => <option key={profile.id} value={profile.id} disabled={!profile.supported}>
              {profile.id === 'loopback' ? 'IPv4 loopback' : profile.id === 'netem' ? 'Latency, bandwidth, loss and jitter · unavailable' : 'Controlled local network · unavailable'}
            </option>)}</select></label>
          {scenario !== 'single' && <label className="crypto-field">Connections per repetition<input required type="number" min={1} max={32} value={connections} onChange={e => setConnections(e.target.valueAsNumber)}/></label>}
          {scenario === 'concurrent' && <label className="crypto-field">Client concurrency<input required type="number" min={2} max={8} value={concurrency} onChange={e => setConcurrency(e.target.valueAsNumber)}/></label>}
          {scenario === 'transfer' && <label className="crypto-field">Payload bytes per direction<input required type="number" min={1} max={262144} value={payload} onChange={e => setPayload(e.target.valueAsNumber)}/></label>}
          <label className="crypto-field">Independent repetitions<input required type="number" min={1} max={repetitionsLimit} value={repetitions} onChange={e => setRepetitions(e.target.valueAsNumber)}/></label>
          <label className="crypto-field">Warmup connections<input required type="number" min={0} max={8} value={warmup} onChange={e => setWarmup(e.target.valueAsNumber)}/></label>
          <label className="crypto-field">Execution-order seed<input required type="number" min={0} max={2147483647} value={seed} onChange={e => setSeed(e.target.valueAsNumber)}/></label>
        </div>
        <label className="crypto-check"><input type="checkbox" checked={resources} onChange={e => setResources(e.target.checked)}/> Measure participant CPU time and process RSS</label>
        <p>{trialCount} independent trials · {attempts} loopback connections including warmups and ticket priming</p>
        {constrained && <Notice error>Reduce targets, repetitions, concurrency or payload to fit the workload budget.</Notice>}
        <details><summary>Unavailable measurements and network profiles</summary><ul>
          {[...capabilities.network.filter(profile => !profile.supported).map(profile => profile.reason), ...capabilities.unavailable].map(reason => <li key={reason}>{reason}</li>)}
        </ul></details>
      </ExperimentStep>
    </fieldset>
    <ExperimentStep step={3}>
      <label className="crypto-field">Experiment name<input maxLength={200} required value={name} disabled={busy || !!saved} onChange={e => setName(e.target.value)}/></label>
      {error && <Notice error>{error}</Notice>}
      <div className="crypto-actions">
        {saved && <Link to={`/cryptography/experiments/${saved}`}>Open saved protocol experiment</Link>}
        <button type="submit" className="crypto-button crypto-primary" disabled={!name.trim() || invalid || constrained || busy}>{busy ? 'Starting…' : saved ? 'Retry protocol run' : 'Create & run protocol benchmark'}</button>
      </div>
    </ExperimentStep>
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
function LatencyDistribution({ result }: { result: Result }) {
  const trials = result.protocolResult?.trials ?? [];
  const values = trials.flatMap(t => t.samples.flatMap(s => s.status === 'completed' ? [s.handshakeNs ?? s.establishmentNs ?? 0] : []));
  if (!values.length) return <Empty title="No successful latency observations"/>;
  const targets = [...new Set(trials.map(t => t.target))];
  const lower = Math.min(...values), width = Math.max(1, Math.ceil((Math.max(...values) - lower + 1) / 8));
  const histograms = targets.map(target => {
    const counts = Array<number>(8).fill(0);
    for (const trial of trials.filter(t => t.target === target)) for (const sample of trial.samples) {
      const timing = sample.handshakeNs ?? sample.establishmentNs;
      if (sample.status === 'completed' && timing !== undefined) counts[Math.floor((timing - lower) / width)]++;
    }
    return counts;
  });
  const maximum = Math.max(1, ...histograms.flat());
  return <div className="crypto-table-wrap"><table className="crypto-distribution">
    <caption>Observed full sample distribution. Connections from the same repetition can be correlated.</caption>
    <thead><tr><th scope="col">Latency bin</th>{targets.map(target => <th scope="col" key={target}>{target}</th>)}</tr></thead>
    <tbody>{Array.from({ length: 8 }, (_, bin) => <tr key={bin}>
      <th scope="row">{duration(lower + bin * width)}–{duration(lower + (bin + 1) * width - 1)}</th>
      {histograms.map((counts, index) => <td key={targets[index]}><meter aria-label={`${targets[index]} observations`} min={0} max={maximum} value={counts[bin]}/>{counts[bin]}</td>)}
    </tr>)}</tbody>
  </table></div>;
}

export function ProtocolResults({ result, section = 'Overview' }: { result: Result; section?: ProtocolTab }) {
  const data = result.protocolResult, plan = result.configuration.protocol;
  if (!data || !plan) return <Empty title="No protocol evidence retained"/>;
  const selected = groupsByTab[section] ?? Object.keys(labels);
  const rows = data.summaries.flatMap(entry => selected.flatMap(metric => entry.metrics[metric] ? [{ target: entry.target, metric, stat: entry.metrics[metric] }] : []));
  const maxima = Object.fromEntries(selected.map(key => [key, Math.max(1, ...rows.filter(row => row.metric === key).map(row => row.stat.confidenceInterval95?.[1] ?? row.stat.mean))]));
  const first = data.trials.flatMap(t => t.samples).find(sample => sample.negotiated);
  if (section === 'Protocol Configuration') return <><Panel title="Observed TLS settings">
    {first?.negotiated ? <dl className="crypto-metadata"><div><dt>Provider</dt><dd>{data.provider}</dd></div>
      <div><dt>Negotiated groups</dt><dd>{[...new Set(data.trials.flatMap(t => t.samples.flatMap(s => s.negotiated ? [s.negotiated.group] : [])))].join(', ')}</dd></div>
      <div><dt>Version and cipher</dt><dd>{first.negotiated.version} · {first.negotiated.cipher}</dd></div>
      <div><dt>Certificate authentication</dt><dd>{authNames[plan.authentication]}{first.negotiated.resumed ? ' · verified during ticket priming' : ''}</dd></div>
      <div><dt>Session reused</dt><dd>{first.negotiated.resumed ? 'Yes' : 'No'}</dd></div></dl>
      : <p>Standalone exchange. The participants compared locally derived secrets without authenticating peers.</p>}
  </Panel><Panel title="Configuration and provenance"><JsonView value={{ plan, environment: result.environment, implementations: result.implementations }}/></Panel></>;
  if (section === 'Raw Data') return <Panel title="Raw protocol result"><JsonView value={result}/></Panel>;
  return <div className="crypto-stack">
    {section === 'Overview' && <><Panel title="Protocol result" subtitle={`${modes[plan.kind]} · ${scenarioNames[plan.scenario]} · IPv4 loopback`}>
      <p>{data.trials.reduce((n, t) => n + t.completed, 0)} completed · {data.trials.reduce((n, t) => n + t.failed, 0)} failed · {data.trials.length} independent trials</p>
      {first?.negotiated && <p>{first.negotiated.version} · {first.negotiated.cipher} · {authNames[plan.authentication]}{first.negotiated.resumed ? ' · sessions resumed' : ''}</p>}
      <details><summary>Protocol sequence (illustrative)</summary><ol><li>Client → server over loopback TCP.</li>
        <li>{plan.kind === 'tls' ? 'Client and server exchange TLS 1.3 handshake records.' : 'Server sends its public key. Client sends a ciphertext or its own public key.'}</li>
        <li>{plan.kind === 'tls' ? 'Client sends synthetic payload. Server echoes it.' : 'Server sends a public completion marker. The test harness checks local agreement.'}</li></ol></details>
    </Panel><Notice>Loopback data describes this local host and workload.</Notice></>}
    {section === 'Network Traffic' && <Panel title="Traffic measurement boundary"><p>{data.trafficScope}</p>
      {first?.negotiated && <p>First retained full handshake: {first.certificateDerBytes ?? 'no certificate sent in resumption'} {first.certificateDerBytes ? 'DER certificate bytes' : ''}{first.negotiated.signatureBytes ? ` · ${first.negotiated.signatureBytes} CertificateVerify signature bytes` : ''}.</p>}</Panel>}
    {section === 'Client & Server Resources' && <Notice>{data.participantMemoryScope}. CPU is measured on each connection’s handling thread. Hardware counters and energy are unavailable.</Notice>}
    <Panel title={section === 'Overview' ? 'Measured metrics' : section} subtitle="Estimates use one observation per independent repetition.">
      {rows.length ? <div className="crypto-table-wrap"><table className="crypto-distribution"><caption>Comparison with the selected baseline. Bars are scaled within each metric.</caption>
        <thead><tr><th>Metric</th><th>Target</th><th>Mean</th><th>Median / p95</th><th>95% interval</th><th>Baseline change</th></tr></thead>
        <tbody>{rows.map(row => {
          const comparison = data.comparisons.find(c => c.target === row.target && c.metric === row.metric);
          return <tr key={`${row.target}-${row.metric}`}><th scope="row">{labels[row.metric]}</th><td>{row.target}</td>
            <td><meter aria-label={labels[row.metric]} min={0} max={maxima[row.metric]} value={row.stat.mean}/>{display(row.metric, row.stat.mean)}</td>
            <td>{display(row.metric, row.stat.median)} / {display(row.metric, row.stat.p95)}</td>
            <td>{row.stat.confidenceInterval95 ? <><svg className="crypto-protocol-interval" viewBox="0 0 100 14" aria-hidden="true">
              <line x1={95 * row.stat.confidenceInterval95[0] / maxima[row.metric] + 2} x2={95 * row.stat.confidenceInterval95[1] / maxima[row.metric] + 2} y1="7" y2="7"/>
              <circle cx={95 * row.stat.mean / maxima[row.metric] + 2} cy="7" r="3"/>
            </svg>{row.stat.confidenceInterval95.map(v => display(row.metric, v)).join(' – ')}</> : 'Not estimated'}</td>
            <td>{comparison?.percentDifference != null ? `${numerical(comparison.percentDifference)}%` : row.target === plan.baseline ? 'Baseline' : 'Unavailable'}</td></tr>;
        })}</tbody>
      </table></div> : <Empty title="This scenario has no measurements for this section"/>}
    </Panel>
    {section === 'Statistical Analysis' && <Panel title="Latency distribution"><LatencyDistribution result={result}/></Panel>}
  </div>;
}
