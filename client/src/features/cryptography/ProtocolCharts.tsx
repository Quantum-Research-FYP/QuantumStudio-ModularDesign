import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ProtocolTrial } from './types';
import { Panel } from './components';

export function ConnectionTrialsChart({ trials }: { trials: ProtocolTrial[] }) {
  const [measure, setMeasure] = useState<'connectionsPerSecond' | 'completed' | 'failed'>('connectionsPerSecond');
  const labels = { connectionsPerSecond: 'Completed connections/s', completed: 'Completed connections', failed: 'Failed connections' };
  if (!trials.length) return null;
  const rows = [...trials].sort((a, b) => a.repetition - b.repetition);
  const label = labels[measure];
  const format = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return <Panel title="Throughput by repetition" subtitle="Explore throughput and connection outcomes for each recorded repetition.">
    <label className="crypto-field">Measurement<select value={measure} onChange={event => setMeasure(event.target.value as typeof measure)}>
      {Object.entries(labels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></label>
    <div className="crypto-chart" role="img" aria-label={`${label} by repetition. Exact values follow in the data table.`}>
      <ResponsiveContainer width="100%" height="100%"><BarChart data={rows} margin={{ top: 12, right: 16, bottom: 15 }}>
        <CartesianGrid vertical={false} stroke="var(--color-border-strong)"/>
        <XAxis dataKey="repetition" tick={{ fill: 'var(--crypto-muted)' }} label={{ value: 'Repetition', position: 'insideBottom', offset: -8, fill: 'var(--crypto-muted)' }}/>
        <YAxis allowDecimals={measure === 'connectionsPerSecond'} tick={{ fill: 'var(--crypto-muted)' }} tickFormatter={format}/>
        <Tooltip labelFormatter={value => `Repetition ${value}`} formatter={value => format(Number(value))}
          contentStyle={{ background: 'var(--color-surface)', color: 'var(--color-text)', borderColor: 'var(--color-border-strong)' }}/>
        <Bar name={label} dataKey={measure} fill="var(--crypto-series-1)" maxBarSize={40} isAnimationActive={false}/>
      </BarChart></ResponsiveContainer>
    </div>
    <details className="crypto-data-table"><summary>View repetition data</summary><div className="crypto-table-wrap"><table>
      <caption>Recorded connection outcomes by repetition</caption>
      <thead><tr><th scope="col">Repetition</th>{Object.values(labels).map(name => <th scope="col" key={name}>{name}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.repetition}><th scope="row">{row.repetition}</th>
        <td>{format(row.connectionsPerSecond)}</td><td>{format(row.completed)}</td><td>{format(row.failed)}</td>
      </tr>)}</tbody>
    </table></div></details>
  </Panel>;
}
