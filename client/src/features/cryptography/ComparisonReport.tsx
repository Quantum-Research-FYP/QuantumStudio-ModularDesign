import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download } from 'lucide-react';
import { Empty, ExportButton, Notice, Panel, StatusBadge } from './components';
import { buildComparisonSheet, comparisonColors, comparisonTargets, defaultBaseline, displayFactor, displayMeasurement,
  maxComparisonTargets, relativeFactor, type Target, type Test } from './comparison-sheet';
import type { Comparison } from './types';
import { downloadText } from './utils';

type Series = Target & { color: string };
type Sheet = ReturnType<typeof buildComparisonSheet>;
const speedMethod = 'Overall speedup is the geometric mean of median-latency speedups across tests with matching repetitions and successful measurements for every selected target. Each eligible test counts once. A value above 1× favors the candidate.';

export function ComparisonReport({ items, workloadMatched, warnings = [], baselineExperimentId }: {
  items: Comparison['items']; workloadMatched: boolean; warnings?: string[]; baselineExperimentId?: string;
}) {
  const candidates = useMemo(() => comparisonTargets([...items].sort((a, b) =>
    Number(b.experiment.id === baselineExperimentId) - Number(a.experiment.id === baselineExperimentId))), [items, baselineExperimentId]);
  const [selected, setSelected] = useState(() => candidates.slice(0, maxComparisonTargets).map(target => target.key));
  const [baseline, setBaseline] = useState('');
  const [metricChoice, setMetric] = useState('');
  const targets = useMemo(() => candidates.filter(target => selected.includes(target.key))
    .map((target, index) => ({ ...target, color: comparisonColors[index] })), [candidates, selected]);
  const reference = targets.some(target => target.key === baseline) ? baseline : defaultBaseline(targets);
  const sheet = useMemo(() => buildComparisonSheet(targets, reference, workloadMatched), [targets, reference, workloadMatched]);
  const metrics = [...new Map(sheet.tests.flatMap(test => [...test.metrics.values()].map(({ metric }) => [metric.id, metric] as const))).values()];
  const metric = metrics.find(metric => metric.id === metricChoice) ?? metrics.find(metric => metric.id === 'wall' || metric.id === 'establishmentNs') ?? metrics[0];
  const chartTests = sheet.tests.filter(test => metric && test.metrics.has(metric.id));
  const showSource = items.length > 1;
  const eligible = targets.length >= 2;
  return <section className="crypto-stack crypto-compare-sheet" aria-label="Comparison result sheet">
    <Panel title="Comparison result sheet">
      <div className="crypto-compare-controls">
        <label className="crypto-field">Baseline algorithm or target<select value={reference} onChange={event => setBaseline(event.target.value)} disabled={!targets.length}>
          {targets.map(target => <option key={target.key} value={target.key}>{targetLabel(target, showSource)}</option>)}
        </select></label>
        <button type="button" className="crypto-button crypto-primary" disabled={!eligible}
          onClick={() => downloadText('cryptography-comparison.html', exportSheet(sheet, targets, reference, warnings, showSource))}>
          <Download size={16} aria-hidden="true"/>Download result sheet
        </button>
      </div>
      <fieldset className="crypto-comparison-picks"><legend>Algorithms and targets · {targets.length} of up to {maxComparisonTargets} selected</legend>
        {candidates.map(candidate => {
          const target = targets.find(target => target.key === candidate.key);
          return <label className="crypto-check" key={candidate.key}>
            <input type="checkbox" checked={!!target} disabled={!target && targets.length >= maxComparisonTargets} onChange={() => setSelected(previous =>
              target ? previous.filter(key => key !== target.key) : [...previous, candidate.key])}/>
            <span>{target && <Swatch color={target.color}/>} {candidate.name}{showSource && <small>{candidate.item.experiment.name}</small>}</span>
          </label>;
        })}
      </fieldset>
    </Panel>
    {!eligible ? <Empty title="Select at least two algorithms or targets">Load another saved experiment if this result only contains one target.</Empty> : <>
      <Panel title="Overall speedup" subtitle={speedMethod}>
        {sheet.matchedCount ? <>
          <p className="crypto-muted">{sheet.matchedCount} matched {sheet.matchedCount === 1 ? 'test' : 'tests'} included</p>
          <div className="crypto-compare-overall">{targets.map((target, i) => <div key={target.key}>
            <strong><Swatch color={target.color}/> {targetLabel(target, showSource)}</strong>
            <span>{displayFactor(sheet.overall[i].factor, target.key === reference)}</span>
          </div>)}</div>
        </> : <p>No overall speedup is available for this selection. Review the measurements and findings below.</p>}
        {!!warnings.length && <details><summary>Comparability notes</summary><ul>{warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></details>}
      </Panel>
      {metric && <Panel title="Measurements on a shared scale" subtitle="Each group uses one scale for all selected algorithms. Measurements and baseline ratios are below.">
        <label className="crypto-field crypto-compare-metric">Chart metric<select value={metric.id} onChange={event => setMetric(event.target.value)}>
          {metrics.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
        </select></label>
        <div className="crypto-compare-chart">{chartTests.map(test => {
          const measurement = test.metrics.get(metric.id)!;
          const max = Math.max(0, ...targets.map(target => measurement.cells.get(target.key)?.value ?? 0));
          return <section key={test.id}><h3>{test.label}</h3>{targets.map(target => {
            const cell = measurement.cells.get(target.key);
            return <div className="crypto-compare-bar" key={target.key}><span><Swatch color={target.color}/> {targetLabel(target, showSource)}</span>
              <span className="crypto-compare-bar-track" aria-hidden="true"><i style={{ width: `${cell && max > 0 ? cell.value / max * 100 : 0}%`, backgroundColor: target.color }}/></span>
              <strong>{displayMeasurement(cell?.value, metric.unit)}</strong></div>;
          })}</section>;
        })}</div>
      </Panel>}
      {!sheet.allowed && <Notice>These runs have different workloads, methodologies, or environments. The sheet shows the recorded measurements without baseline ratios.</Notice>}
      {sheet.tests.map(test => <Panel key={test.id} title={test.label}>
        <div className="crypto-table-wrap"><table className="crypto-compare-table">
          <thead><tr><th scope="col">Measurement</th>{targets.map(target => <th key={target.key} scope="col"><Swatch color={target.color}/> {targetLabel(target, showSource)}</th>)}</tr></thead>
          <tbody>{[...test.metrics.values()].map(measurement => <tr key={measurement.metric.id}><th scope="row">{measurement.metric.label}</th>
            {targets.map(target => {
              const cell = measurement.cells.get(target.key);
              const factor = relativeFactor(measurement, target.key, reference, sheet.allowed);
              return <td key={target.key}>{displayMeasurement(cell?.value, measurement.metric.unit)}
                {factor !== null && <small>{displayFactor(factor, target.key === reference)}</small>}</td>;
            })}</tr>)}</tbody>
        </table></div>
      </Panel>)}
      {!!sheet.evidence.length && <EvidenceSheet sheet={sheet} targets={targets} showSource={showSource}/>}
      {!!sheet.tests.length && <Panel title="Recorded repetitions"><RepetitionDetails targets={targets} showSource={showSource}/></Panel>}
      <Panel title="Source runs and raw data">{items.map(({ experiment, result }) => <div className="crypto-report-row" key={experiment.id}>
        <div><Link to={`/cryptography/experiments/${encodeURIComponent(experiment.id)}?from=compare-saved`}>{experiment.name}</Link>
          <small>Engine {result.engineVersion} · {result.methodologyVersion ?? 'Historical methodology'}</small></div>
        <ExportButton experimentId={experiment.id} security={!!result.securityEvaluation} protocol={!!result.protocolResult}/>
      </div>)}</Panel>
    </>}
  </section>;
}

const repetitionHeaders = ['Algorithm or target', 'Test', 'Repetition', 'Median wall latency / protocol batch time', 'Throughput', 'Completed', 'Failed'];

function repetitionRows(targets: Series[], showSource: boolean): string[][] {
  return targets.flatMap(target => {
    const { result } = target.item;
    const name = targetLabel(target, showSource);
    if (result.protocolResult) return result.protocolResult.trials.filter(trial => trial.target === target.id).map(trial => [
      name, 'Protocol batch', String(trial.repetition), displayMeasurement(trial.batchNs, 'ns'),
      displayMeasurement(trial.connectionsPerSecond, 'connections/s'), String(trial.completed), String(trial.failed),
    ]);
    return result.operationResults.filter(row => row.implementationId === target.id).map(row => [
      name, [row.operation, row.messageBytes == null ? '' : `${row.messageBytes} B`].filter(Boolean).join(' · '),
      String(row.repetition), displayMeasurement(row.statistics.count ? row.statistics.median : undefined, 'ns'),
      displayMeasurement(row.successCount ? row.operationsPerSecond : undefined, 'ops/s'), String(row.successCount), String(row.failureCount),
    ]);
  });
}

function RepetitionDetails({ targets, showSource }: { targets: Series[]; showSource: boolean }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary>Show per-repetition measurements</summary>
    {open && <div className="crypto-table-wrap"><table><thead><tr>{repetitionHeaders.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{repetitionRows(targets, showSource).map(([name, ...values], index) => <tr key={index}>
        <th scope="row">{name}</th>{values.map((value, column) => <td key={column}>{value}</td>)}
      </tr>)}</tbody></table></div>}
  </details>;
}

function EvidenceSheet({ sheet, targets, showSource }: { sheet: Sheet; targets: Series[]; showSource: boolean }) {
  const tests = [...new Set(sheet.evidence.map(entry => entry.test))].sort();
  const outcomes = new Map<string, Sheet['evidence']>();
  for (const entry of sheet.evidence) {
    const key = JSON.stringify([entry.test, entry.target]);
    const recorded = outcomes.get(key) ?? [];
    recorded.push(entry);
    outcomes.set(key, recorded);
  }
  return <Panel title="Correctness and security evidence" subtitle="Compare recorded outcomes for each check.">
    <div className="crypto-table-wrap"><table className="crypto-compare-table"><thead><tr><th scope="col">Test</th>{targets.map(target =>
      <th scope="col" key={target.key}><Swatch color={target.color}/> {targetLabel(target, showSource)}</th>)}</tr></thead>
      <tbody>{tests.map(test => <tr key={test}><th scope="row">{test}</th>{targets.map(target => {
        const findings = outcomes.get(JSON.stringify([test, target.key]));
        return <td key={target.key}>{findings?.map((finding, index) => <div key={index}>
          <StatusBadge value={finding.status}/><small>{finding.observed}</small>
        </div>) ?? 'Unavailable'}</td>;
      })}</tr>)}</tbody>
    </table></div>
    <details><summary>Evidence and limitations</summary><ul>{evidenceRows(sheet, targets, showSource).map((entry, i) =>
      <li key={i}><strong>{entry.test} · {entry.name}</strong><p>{entry.observed} {entry.limitations}</p></li>)}</ul></details>
  </Panel>;
}

function Swatch({ color }: { color: string }) {
  return <span className="crypto-compare-swatch" aria-hidden="true" style={{ backgroundColor: color }}/>;
}
function targetLabel(target: Target, showSource: boolean) {
  return showSource ? `${target.name} · ${target.item.experiment.name}` : target.name;
}

function evidenceRows(sheet: Sheet, targets: Series[], showSource: boolean) {
  const sources = new Map(targets.map(target => [target.key, target]));
  return [...sheet.evidence].sort((a, b) => a.test.localeCompare(b.test)).flatMap(entry => {
    const source = sources.get(entry.target);
    return source ? [{ ...entry, name: targetLabel(source, showSource), color: source.color }] : [];
  });
}

const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const header = (value: string) => `<th scope="col">${escape(value)}</th>`;
const cell = (value: string) => `<td>${escape(value)}</td>`;
const dot = (target: Series) => `<span class="dot" style="background:${target.color}"></span>`;

function exportSheet(sheet: Sheet, targets: Series[], baseline: string, warnings: string[], showSource: boolean) {
  const overall = targets.map((target, index) => `<tr><td>${dot(target)} ${escape(targetLabel(target, showSource))}</td>${cell(displayFactor(sheet.overall[index].factor, target.key === baseline))}</tr>`).join('');
  const tests = sheet.tests.map(test => {
    const primary = test.metrics.get(test.primary ?? '');
    const max = Math.max(0, ...targets.map(target => primary?.cells.get(target.key)?.value ?? 0));
    const chart = primary ? `<p>${escape(primary.metric.label)}</p>` + targets.map(target => {
      const value = primary.cells.get(target.key)?.value;
      return `<div class="bar-row"><span>${dot(target)} ${escape(targetLabel(target, showSource))}</span><span class="track"><i style="width:${value !== undefined && max > 0 ? value / max * 100 : 0}%;background:${target.color}"></i></span><span>${escape(displayMeasurement(value, primary.metric.unit))}</span></div>`;
    }).join('') : '';
    const rows = [...test.metrics.values()].map(measurement => `<tr><th scope="row">${escape(measurement.metric.label)}</th>${targets.map(target => {
      const factor = relativeFactor(measurement, target.key, baseline, sheet.allowed);
      return `<td>${escape(displayMeasurement(measurement.cells.get(target.key)?.value, measurement.metric.unit))}${factor === null ? '' : `<small>${escape(displayFactor(factor, target.key === baseline))}</small>`}</td>`;
    }).join('')}</tr>`).join('');
    return `<section><h2>${escape(test.label)}</h2>${chart}<div class="table"><table><thead><tr>${header('Measurement')}${targets.map(target => `<th scope="col">${dot(target)} ${escape(targetLabel(target, showSource))}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }).join('');
  const evidence = evidenceRows(sheet, targets, showSource);
  const repetitions = repetitionRows(targets, showSource);
  const notes = warnings.length ? `<h2>Comparability notes</h2><ul>${warnings.map(warning => `<li>${escape(warning)}</li>`).join('')}</ul>` : '';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Cryptography comparison result sheet</title>
<style>body{font:15px/1.5 system-ui;color:#172333;margin:32px auto;padding:0 20px;max-width:1180px}h1,h2{line-height:1.2}section{margin-block:24px;border-top:1px solid #ccd5df;padding-top:8px}.table{overflow:auto}table{width:100%;margin:12px 0;border-collapse:collapse}td,th{padding:8px;border:1px solid #ccd5df;text-align:left;vertical-align:top}th{background:#f0f4f7}small{display:block;color:#405263}.dot{display:inline-block;width:.65em;height:.65em;border-radius:50%}.bar-row{display:grid;grid-template-columns:minmax(0,11rem) minmax(0,1fr) auto;gap:12px;align-items:center;margin:5px 0}.track{display:block;background:#ebeff4;height:9px}.track i{display:block;height:100%}@media print{body{margin:0;print-color-adjust:exact}tr,.bar-row{break-inside:avoid}}</style>
<body><h1>Cryptography comparison result sheet</h1><h2>Overall speedup</h2><p>${escape(speedMethod)} ${sheet.matchedCount} matched tests included.</p><table><thead><tr>${header('Algorithm or target')}${header('Relative to baseline')}</tr></thead><tbody>${overall}</tbody></table>${notes}${tests}${evidence.length ? `<h2>Correctness and security evidence</h2><div class="table"><table><thead><tr>${['Test', 'Algorithm', 'Outcome', 'Observed', 'Limitations'].map(header).join('')}</tr></thead><tbody>${evidence.map(entry => `<tr>${[entry.test, entry.name, entry.status, entry.observed, entry.limitations].map(cell).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
${repetitions.length ? `<h2>Recorded repetitions</h2><div class="table"><table><thead><tr>${repetitionHeaders.map(header).join('')}</tr></thead><tbody>${repetitions.map(row => `<tr>${row.map(cell).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
<h2>Source runs</h2><ul>${[...new Set(targets.map(target => `${target.item.experiment.name} · ${target.item.result.finishedAt} · Engine ${target.item.result.engineVersion}`))].map(source => `<li>${escape(source)}</li>`).join('')}</ul></body></html>`;
}
