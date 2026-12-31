import React, { useEffect, useRef, useState } from 'react';
import { parseQasmToCircuit } from '../utils/encodingCircuit';

const COL = 78, LEFT = 56, RIGHT = 16, ROW = 38, TOP = 22;

const gateColor = (l: string) =>
  /^(RY|RX|RZ|P\(|U)/.test(l) ? '#8b5cf6' : l === 'H' ? '#3b82f6' : l === 'X' ? '#f59e0b' : '#ec4899';

/** Draws a circuit and wraps it onto new rows so it always fits the panel. */
export const CircuitViewer: React.FC<{ qasm: string }> = ({ qasm }) => {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [part, setPart] = useState(0);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const { nQubits, columns } = parseQasmToCircuit(qasm);
  const perRow = Math.max(1, Math.floor((width - LEFT - RIGHT) / COL));
  const rows: (typeof columns)[] = [];
  for (let i = 0; i < columns.length; i += perRow) rows.push(columns.slice(i, i + perRow));
  const height = TOP * 2 + (nQubits - 1) * ROW;
  const y = (q: number) => TOP + q * ROW;
  const current = Math.min(part, Math.max(0, rows.length - 1));

  return (
    <div style={{ minWidth: 0, padding: '0.5rem', borderRadius: 10, background: 'var(--color-surface-soft)', border: '1px solid var(--color-border)' }}>
      {rows.length > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem', marginBottom: '0.5rem' }}>
          {!showAll && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" disabled={current === 0} onClick={() => setPart(current - 1)}>← Previous</button>
              <span aria-live="polite" style={{ fontSize: '0.8rem' }}>Part {current + 1} of {rows.length}</span>
              <button type="button" className="btn btn-secondary btn-sm" disabled={current === rows.length - 1} onClick={() => setPart(current + 1)}>Next →</button>
            </>
          )}
          <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setShowAll(!showAll)}>{showAll ? 'Show one part' : 'Show all'}</button>
        </div>
      )}
      <div ref={box}>
        {rows.map((row, r) => {
          const w = LEFT + row.length * COL + RIGHT;
          if (!showAll && r !== current) return null;
          return (
            <svg key={r} viewBox={`0 0 ${w} ${height}`} style={{ display: 'block', width: '100%', maxWidth: w, height: 'auto', borderTop: r ? '1px dashed var(--color-border)' : undefined }} role="img" aria-label={`Quantum circuit, part ${r + 1} of ${rows.length}`}>
              {Array.from({ length: nQubits }).map((_, q) => (
                <g key={q}>
                  <text x={4} y={y(q) + 4} fontSize="11" fill="var(--color-text-secondary)">q[{q}]{r === 0 ? ' |0⟩' : ''}</text>
                  <line x1={LEFT - 6} y1={y(q)} x2={w - 4} y2={y(q)} stroke="var(--color-border-strong)" strokeWidth={1.5} />
                </g>
              ))}
              {row.map((col, c) => {
                const x = LEFT + c * COL + COL / 2;
                return (
                  <g key={c}>
                    {col.map((g, n) => g.target != null && <line key={`l${n}`} x1={x} x2={x} y1={y(g.qubit)} y2={y(g.target)} stroke="#ec4899" strokeWidth={2} />)}
                    {col.map((g, n) => {
                      if (g.label === '●') return <circle key={n} cx={x} cy={y(g.qubit)} r={5} fill="#ec4899" />;
                      const bw = Math.max(32, Math.min(72, g.label.length * 7 + 12));
                      return (
                        <g key={n}>
                          <rect x={x - bw / 2} y={y(g.qubit) - 12} width={bw} height={24} rx={6} fill="var(--color-surface)" stroke={gateColor(g.label)} strokeWidth={1.8} />
                          <text x={x} y={y(g.qubit) + 4} textAnchor="middle" fontSize="10" fontWeight="600" fill="var(--color-text-primary)">{g.label}</text>
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </svg>
          );
        })}
      </div>
      <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '0.35rem' }}>
        Read left to right, then top to bottom. Purple gates rotate, blue gates create superposition, pink lines link qubits.
      </div>
    </div>
  );
};