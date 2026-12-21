/**
 * Manhattan (runs per over) and Worm (cumulative runs) charts.
 * Series colours are fixed by innings slot (innings 1 = series-1, innings 2 = series-2),
 * validated for CVD separation and contrast on the chart surface. Identity never rests on
 * colour alone: a legend, direct labels and a table view are always available.
 */
import { useEffect, useRef, useState } from 'react';

const SERIES = ['var(--series-1)', 'var(--series-2)'];
const PAD = { top: 16, right: 44, bottom: 26, left: 32 };
const HEIGHT = 190;

function useWidth(ref) {
  const [w, setW] = useState(320);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function niceMax(v) {
  if (v <= 10) return 10;
  const step = v <= 30 ? 5 : v <= 80 ? 20 : v <= 200 ? 50 : 100;
  return Math.ceil(v / step) * step;
}

/** Column with a 4px rounded data-end and a square base on the baseline. */
function columnPath(x, y, w, h, r = 4) {
  if (h <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function Legend({ innings, codes }) {
  return (
    <ul className="legend" aria-label="Legend">
      {innings.map((inn, i) => (
        <li key={inn.number}>
          <span className="legend-swatch" style={{ background: SERIES[i] }} aria-hidden="true" />
          {codes[i]} <span className="muted">(innings {inn.number})</span>
        </li>
      ))}
      <li>
        <span className="legend-wicket" aria-hidden="true" />
        Wicket
      </li>
    </ul>
  );
}

function ChartFrame({ title, subtitle, children, table, legend }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <figure className="chart">
      <div className="chart-head">
        <figcaption>
          <span className="chart-title">{title}</span>
          {subtitle && <span className="muted chart-sub"> {subtitle}</span>}
        </figcaption>
        <button type="button" className="btn btn-ghost btn-xs" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
          {asTable ? 'Show chart' : 'Show table'}
        </button>
      </div>
      {legend}
      {asTable ? table : children}
    </figure>
  );
}

function RunsTable({ innings, codes, cumulative = false }) {
  const overs = Math.max(...innings.map((i) => i.overList.length), 0);
  const cum = innings.map((inn) => {
    let t = 0;
    return inn.overList.map((o) => (t += o.runs));
  });
  return (
    <div className="table-scroll">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Over</th>
            {innings.map((inn, i) => (
              <th key={inn.number} scope="col" className="num">
                {codes[i]} {cumulative ? 'total' : 'runs'}
              </th>
            ))}
            {innings.map((inn, i) => (
              <th key={`w${inn.number}`} scope="col" className="num">
                {codes[i]} wkts
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: overs }, (_, o) => (
            <tr key={o}>
              <th scope="row">{o + 1}</th>
              {innings.map((inn, i) => (
                <td key={inn.number} className="num tnum">
                  {inn.overList[o] ? (cumulative ? cum[i][o] : inn.overList[o].runs) : '–'}
                </td>
              ))}
              {innings.map((inn) => (
                <td key={`w${inn.number}`} className="num tnum">
                  {inn.overList[o] ? inn.overList[o].wickets : '–'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Tooltip({ x, y, width, children }) {
  const left = Math.min(Math.max(x, 70), width - 70);
  return (
    <div className="chart-tooltip" style={{ left, top: y }} role="presentation">
      {children}
    </div>
  );
}

export function Manhattan({ innings, codes, maxOvers }) {
  const ref = useRef(null);
  const width = useWidth(ref);
  const [hover, setHover] = useState(null);
  if (!innings.length) return null;
  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const yMax = niceMax(Math.max(6, ...innings.flatMap((i) => i.overList.map((o) => o.runs))));
  const band = plotW / maxOvers;
  const nSeries = innings.length;
  const gap = 2;
  const barW = Math.max(2, Math.min(24, (band * 0.8 - gap * (nSeries - 1)) / nSeries));
  const groupW = barW * nSeries + gap * (nSeries - 1);
  const y = (v) => PAD.top + plotH - (v / yMax) * plotH;
  const ticks = [0, yMax / 2, yMax];
  const totalBalls = innings.reduce((s, i) => s + i.overList.length, 0);

  const onKey = (e) => {
    const last = Math.max(...innings.map((i) => i.overList.length)) - 1;
    if (e.key === 'ArrowRight') setHover((h) => Math.min(last, (h ?? -1) + 1));
    if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? 1) - 1));
    if (e.key === 'Escape') setHover(null);
  };

  return (
    <ChartFrame
      title="Manhattan"
      subtitle="runs per over"
      legend={<Legend innings={innings} codes={codes} />}
      table={<RunsTable innings={innings} codes={codes} />}
    >
      <div
        ref={ref}
        className="chart-body"
        tabIndex={0}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
        aria-label={`Runs per over chart. ${totalBalls} overs bowled. Use left and right arrow keys to read each over.`}
      >
        <svg width={width} height={HEIGHT} role="img" aria-hidden="true">
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
              <text className="axis-label" x={PAD.left - 6} y={y(t) + 4} textAnchor="end">
                {t}
              </text>
            </g>
          ))}
          {Array.from({ length: maxOvers }, (_, o) => {
            const gx = PAD.left + o * band + (band - groupW) / 2;
            return (
              <g key={o}>
                {innings.map((inn, i) => {
                  const ov = inn.overList[o];
                  if (!ov) return null;
                  const x = gx + i * (barW + gap);
                  const top = y(ov.runs);
                  return (
                    <g key={inn.number}>
                      <path d={columnPath(x, top, barW, PAD.top + plotH - top)} fill={SERIES[i]} opacity={hover == null || hover === o ? 1 : 0.45} />
                      {Array.from({ length: ov.wickets }, (_, k) => (
                        <circle key={k} className="wicket-dot" cx={x + barW / 2} cy={top - 7 - k * 10} r={4} />
                      ))}
                    </g>
                  );
                })}
                {(o % (maxOvers > 10 ? 5 : 2) === 4 || maxOvers <= 10 || o === 0) && (
                  <text className="axis-label" x={PAD.left + o * band + band / 2} y={HEIGHT - 8} textAnchor="middle">
                    {o + 1}
                  </text>
                )}
                {/* hit target: the whole over column, bigger than the marks */}
                <rect x={PAD.left + o * band} y={PAD.top} width={band} height={plotH} fill="transparent" onMouseEnter={() => setHover(o)} onMouseLeave={() => setHover(null)} />
              </g>
            );
          })}
          <line className="baseline" x1={PAD.left} x2={width - PAD.right} y1={PAD.top + plotH} y2={PAD.top + plotH} />
        </svg>
        {hover != null && innings.some((i) => i.overList[hover]) && (
          <Tooltip x={PAD.left + hover * band + band / 2} y={PAD.top} width={width}>
            <strong>Over {hover + 1}</strong>
            {innings.map((inn, i) =>
              inn.overList[hover] ? (
                <div key={inn.number} className="tt-row">
                  <span className="legend-swatch" style={{ background: SERIES[i] }} aria-hidden="true" />
                  {codes[i]}: {inn.overList[hover].runs} runs{inn.overList[hover].wickets ? `, ${inn.overList[hover].wickets} wkt` : ''}
                </div>
              ) : null,
            )}
          </Tooltip>
        )}
        <p className="sr-only" aria-live="polite">
          {hover != null
            ? `Over ${hover + 1}: ${innings.map((inn, i) => (inn.overList[hover] ? `${codes[i]} ${inn.overList[hover].runs} runs, ${inn.overList[hover].wickets} wickets` : `${codes[i]} not bowled`)).join('; ')}`
            : ''}
        </p>
      </div>
    </ChartFrame>
  );
}

export function Worm({ innings, codes, maxOvers, target }) {
  const ref = useRef(null);
  const width = useWidth(ref);
  const [hover, setHover] = useState(null);
  if (!innings.length) return null;
  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const series = innings.map((inn) => {
    let t = 0;
    return [{ over: 0, runs: 0, wickets: 0 }, ...inn.overList.map((o) => ({ over: o.over + 1, runs: (t += o.runs), wickets: o.wickets }))];
  });
  const yMax = niceMax(Math.max(20, target ?? 0, ...series.flatMap((s) => s.map((p) => p.runs))));
  const x = (o) => PAD.left + (o / maxOvers) * plotW;
  const y = (v) => PAD.top + plotH - (v / yMax) * plotH;
  const ticks = [0, yMax / 2, yMax];
  const maxPoint = Math.max(...series.map((s) => s.length - 1));

  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const o = Math.round(((e.clientX - rect.left - PAD.left) / plotW) * maxOvers);
    setHover(Math.max(0, Math.min(maxPoint, o)));
  };
  const onKey = (e) => {
    if (e.key === 'ArrowRight') setHover((h) => Math.min(maxPoint, (h ?? -1) + 1));
    if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? 1) - 1));
    if (e.key === 'Escape') setHover(null);
  };

  return (
    <ChartFrame
      title="Worm"
      subtitle="cumulative runs"
      legend={<Legend innings={innings} codes={codes} />}
      table={<RunsTable innings={innings} codes={codes} cumulative />}
    >
      <div
        ref={ref}
        className="chart-body"
        tabIndex={0}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
        aria-label="Cumulative runs chart. Use left and right arrow keys to read the score after each over."
      >
        <svg width={width} height={HEIGHT} aria-hidden="true" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
              <text className="axis-label" x={PAD.left - 6} y={y(t) + 4} textAnchor="end">
                {t}
              </text>
            </g>
          ))}
          {[0, Math.round(maxOvers / 2), maxOvers].map((o) => (
            <text key={o} className="axis-label" x={x(o)} y={HEIGHT - 8} textAnchor="middle">
              {o}
            </text>
          ))}
          {target != null && (
            <g>
              <line className="target-line" x1={PAD.left} x2={width - PAD.right} y1={y(target)} y2={y(target)} />
              <text className="axis-label" x={width - PAD.right + 4} y={y(target) + 4}>
                {target}
              </text>
            </g>
          )}
          {hover != null && <line className="crosshair" x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} />}
          {series.map((pts, i) => (
            <g key={i}>
              <polyline fill="none" stroke={SERIES[i]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={pts.map((p) => `${x(p.over)},${y(p.runs)}`).join(' ')} />
              {pts.filter((p) => p.wickets).map((p) => (
                <circle key={p.over} className="wicket-dot" cx={x(p.over)} cy={y(p.runs)} r={4} />
              ))}
              {pts.length > 1 && (
                <text className="direct-label" x={x(pts[pts.length - 1].over) + 6} y={y(pts[pts.length - 1].runs) + 4}>
                  {codes[i]}
                </text>
              )}
              {hover != null && pts[hover] && <circle cx={x(hover)} cy={y(pts[hover].runs)} r={4.5} fill={SERIES[i]} className="hover-dot" />}
            </g>
          ))}
          <line className="baseline" x1={PAD.left} x2={width - PAD.right} y1={PAD.top + plotH} y2={PAD.top + plotH} />
        </svg>
        {hover != null && (
          <Tooltip x={x(hover)} y={PAD.top} width={width}>
            <strong>After over {hover}</strong>
            {series.map((pts, i) =>
              pts[hover] ? (
                <div key={i} className="tt-row">
                  <span className="legend-swatch" style={{ background: SERIES[i] }} aria-hidden="true" />
                  {codes[i]}: {pts[hover].runs}
                </div>
              ) : null,
            )}
          </Tooltip>
        )}
        <p className="sr-only" aria-live="polite">
          {hover != null ? `After over ${hover}: ${series.map((pts, i) => (pts[hover] ? `${codes[i]} ${pts[hover].runs}` : `${codes[i]} not batted`)).join('; ')}` : ''}
        </p>
      </div>
    </ChartFrame>
  );
}
