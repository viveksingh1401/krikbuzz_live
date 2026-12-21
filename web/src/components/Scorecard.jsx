import { useEffect, useState } from 'react';
import { teamOf } from '../lib/format.js';
import { EmptyState } from './ui.jsx';
import { Manhattan, Worm } from './Charts.jsx';

export function Scorecard({ view, meta }) {
  const inns = view?.innings ?? [];
  const [sel, setSel] = useState(inns.length || 1);
  useEffect(() => {
    setSel(inns.length || 1);
  }, [inns.length]);

  if (!inns.length) {
    return <EmptyState title="Scorecard appears after the first ball">Batting and bowling cards fill in ball by ball.</EmptyState>;
  }
  const inn = inns[sel - 1] ?? inns[inns.length - 1];
  const bat = teamOf(meta, inn.battingTeam);
  const bowlTeam = teamOf(meta, inn.bowlingTeam);
  const yetToBat = bat.players.map((p) => p.name).filter((n) => !inn.batting.some((b) => b.name === n));
  const codes = inns.map((i) => teamOf(meta, i.battingTeam).code);

  return (
    <div className="scorecard">
      <div className="segmented" role="radiogroup" aria-label="Choose innings">
        {inns.map((i) => {
          const t = teamOf(meta, i.battingTeam);
          return (
            <button key={i.number} type="button" role="radio" aria-checked={sel === i.number} className="segmented-item" onClick={() => setSel(i.number)}>
              <span className="team-dot" style={{ background: t.color }} aria-hidden="true" />
              {t.code} <span className="tnum">{i.runs}/{i.wickets}</span>
            </button>
          );
        })}
      </div>

      <div className="table-scroll">
        <table className="data-table">
          <caption>
            {bat.name} batting · {inn.runs}/{inn.wickets} ({inn.overs} ov, RR {inn.runRate.toFixed(2)})
          </caption>
          <thead>
            <tr>
              <th scope="col">Batter</th>
              <th scope="col" className="num">R</th>
              <th scope="col" className="num">B</th>
              <th scope="col" className="num">4s</th>
              <th scope="col" className="num">6s</th>
              <th scope="col" className="num">SR</th>
            </tr>
          </thead>
          <tbody>
            {inn.batting.map((b) => (
              <tr key={b.name} className={b.atCrease ? 'at-crease' : ''}>
                <th scope="row">
                  <span className="bat-name">
                    {b.name}
                    {b.onStrike && <span className="strike-mark" aria-label="on strike">*</span>}
                  </span>
                  <span className="dismissal">{b.dismissal}</span>
                </th>
                <td className="num tnum strong">{b.runs}</td>
                <td className="num tnum">{b.balls}</td>
                <td className="num tnum">{b.fours}</td>
                <td className="num tnum">{b.sixes}</td>
                <td className="num tnum">{b.strikeRate.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">
                Extras
                <span className="dismissal">
                  w {inn.extras.wides}, nb {inn.extras.noballs}, b {inn.extras.byes}, lb {inn.extras.legbyes}
                </span>
              </th>
              <td className="num tnum" colSpan={5}>
                {inn.extras.total}
              </td>
            </tr>
            <tr className="total-row">
              <th scope="row">Total</th>
              <td className="num tnum" colSpan={5}>
                {inn.runs}/{inn.wickets} ({inn.overs} ov)
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      {yetToBat.length > 0 && (
        <p className="yet-to-bat">
          <span className="muted">Yet to bat:</span> {yetToBat.join(', ')}
        </p>
      )}

      <div className="table-scroll">
        <table className="data-table">
          <caption>{bowlTeam.name} bowling</caption>
          <thead>
            <tr>
              <th scope="col">Bowler</th>
              <th scope="col" className="num">O</th>
              <th scope="col" className="num">M</th>
              <th scope="col" className="num">R</th>
              <th scope="col" className="num">W</th>
              <th scope="col" className="num">Econ</th>
              <th scope="col" className="num hide-xs">Dots</th>
            </tr>
          </thead>
          <tbody>
            {inn.bowling.map((b) => (
              <tr key={b.name} className={b.current ? 'at-crease' : ''}>
                <th scope="row">
                  {b.name}
                  {b.current && <span className="sr-only"> (bowling now)</span>}
                </th>
                <td className="num tnum">{b.overs}</td>
                <td className="num tnum">{b.maidens}</td>
                <td className="num tnum">{b.runs}</td>
                <td className="num tnum strong">{b.wickets}</td>
                <td className="num tnum">{b.economy.toFixed(2)}</td>
                <td className="num tnum hide-xs">{b.dots}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {inn.fallOfWickets.length > 0 && (
        <section aria-labelledby="fow-h" className="card-sub">
          <h3 id="fow-h" className="h-sub">Fall of wickets</h3>
          <ol className="fow">
            {inn.fallOfWickets.map((f) => (
              <li key={f.wicket}>
                <span className="tnum strong">
                  {f.runs}/{f.wicket}
                </span>{' '}
                <span>{f.player}</span> <span className="muted tnum">({f.overs} ov)</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {inn.partnerships.length > 0 && (
        <section aria-labelledby="pship-h" className="card-sub">
          <h3 id="pship-h" className="h-sub">Partnerships</h3>
          <ul className="pships">
            {inn.partnerships.map((p, i) => (
              <li key={i}>
                <span>{p.batters.join(' & ')}</span>
                <span className="tnum">
                  {p.runs} ({p.balls}){p.current ? ' *' : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Manhattan innings={inns} codes={codes} maxOvers={view.maxOvers} />
      <Worm innings={inns} codes={codes} maxOvers={view.maxOvers} target={view.target && inns.length > 1 ? view.target : null} />
    </div>
  );
}
