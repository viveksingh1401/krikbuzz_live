import { useEffect, useState } from 'react';
import { teamOf, chipKind, chipLabelForSR, surname } from '../lib/format.js';

export function BallChip({ label, size = 'md' }) {
  const kind = chipKind(label);
  return (
    <span className={`chip chip-${kind} chip-${size}`} aria-label={chipLabelForSR(label)} title={chipLabelForSR(label)}>
      {label === '•' ? '0' : label}
    </span>
  );
}

function TeamLine({ inn, meta, current, maxOvers }) {
  const team = teamOf(meta, inn.battingTeam);
  return (
    <div className={`team-line ${current ? 'is-current' : ''}`}>
      <span className="team-dot" style={{ background: team.color }} aria-hidden="true" />
      <span className="team-code">{team.code}</span>
      <span className="team-name">{team.name}</span>
      <span className="team-score tnum">
        {inn.runs}/{inn.wickets}
        <span className="team-overs">
          {' '}
          ({inn.overs}
          {current ? `/${maxOvers}` : ''})
        </span>
      </span>
    </div>
  );
}

/** Big "FOUR!", "SIX!", "WICKET!" flash for the latest ball. Purely visual (aria-hidden). */
function Flash({ ball }) {
  const [shown, setShown] = useState(null);
  useEffect(() => {
    if (!ball) return;
    const kind = ball.wicket ? 'wicket' : ball.isSix ? 'six' : ball.isFour ? 'four' : null;
    if (!kind) return;
    setShown({ kind, seq: ball.seq });
    const t = setTimeout(() => setShown(null), 1600);
    return () => clearTimeout(t);
  }, [ball?.seq]);
  if (!shown) return null;
  return (
    <div key={shown.seq} className={`flash flash-${shown.kind}`} aria-hidden="true">
      {shown.kind === 'wicket' ? 'WICKET!' : shown.kind === 'six' ? 'SIX!' : 'FOUR!'}
    </div>
  );
}

export function Scoreboard({ view, details, lastBall, watching, compact = false }) {
  const meta = details?.meta;
  if (!view || !meta) return null;
  const inns = view.innings;
  const cur = inns[inns.length - 1];
  const live = view.status === 'live';
  const thisOver = cur?.overList[cur.overList.length - 1];
  const batters = cur ? cur.batting.filter((b) => b.atCrease) : [];
  const bowler = cur?.bowling.find((b) => b.name === cur.currentBowler) ?? (thisOver ? cur.bowling.find((b) => b.name === thisOver.bowler) : null);
  const c = view.current;
  const batTeam = cur ? teamOf(meta, cur.battingTeam) : null;
  const toss = meta.toss ? `${teamOf(meta, meta.toss.winner).name} won the toss and chose to ${meta.toss.decision}` : null;

  let equation = null;
  if (view.result) equation = view.result.text;
  else if (c?.target != null && cur && !cur.complete) equation = `${batTeam.name} need ${c.runsNeeded} run${c.runsNeeded === 1 ? '' : 's'} from ${c.ballsLeft} ball${c.ballsLeft === 1 ? '' : 's'}`;
  else if (cur?.complete && cur.number === 1) equation = `Innings break: ${teamOf(meta, cur.bowlingTeam).name} need ${view.target} to win`;
  else if (toss && cur && cur.legalBalls < 12 && cur.number === 1) equation = toss;

  return (
    <section className={`scoreboard ${compact ? 'is-compact' : ''}`} aria-labelledby="scoreboard-title" style={{ '--team-color': batTeam?.color ?? 'var(--accent)' }}>
      <Flash ball={lastBall} />
      <div className="sb-top">
        <h1 id="scoreboard-title" className="sb-title">
          {meta.shortTitle ?? meta.title}
          <span className="sb-sub"> · Match {details.matchNo} · {meta.maxOvers ?? details.maxOvers} overs</span>
        </h1>
        <span className={`status-pill ${live ? 'is-live' : ''}`}>{live ? 'LIVE' : view.status === 'completed' ? 'RESULT' : 'UPCOMING'}</span>
      </div>
      {!compact && <p className="sb-venue muted">{meta.venue}</p>}

      <div className="sb-teams" aria-live="off">
        {inns.map((inn) => (
          <TeamLine key={inn.number} inn={inn} meta={meta} maxOvers={view.maxOvers} current={live && inn === cur && !inn.complete} />
        ))}
        {inns.length === 1 && (
          <div className="team-line is-waiting">
            <span className="team-dot" style={{ background: teamOf(meta, inns[0].bowlingTeam).color }} aria-hidden="true" />
            <span className="team-code">{inns[0].bowlingTeam}</span>
            <span className="team-name">{teamOf(meta, inns[0].bowlingTeam).name}</span>
            <span className="team-score muted">Yet to bat</span>
          </div>
        )}
        {!inns.length && <p className="muted">First ball coming up…</p>}
      </div>

      {c && !compact && (
        <dl className="sb-rates">
          <div>
            <dt>CRR</dt>
            <dd className="tnum">{c.runRate.toFixed(2)}</dd>
          </div>
          {c.target != null && (
            <>
              <div>
                <dt>Target</dt>
                <dd className="tnum">{c.target}</dd>
              </div>
              <div>
                <dt>RRR</dt>
                <dd className="tnum">{c.requiredRunRate != null ? c.requiredRunRate.toFixed(2) : '–'}</dd>
              </div>
            </>
          )}
          {watching > 0 && (
            <div>
              <dt>Watching</dt>
              <dd className="tnum">{watching.toLocaleString('en-IN')}</dd>
            </div>
          )}
        </dl>
      )}
      {equation && <p className={`sb-equation ${view.result ? 'is-result' : ''}`}>{equation}</p>}

      {cur && !cur.complete && !compact && (
        <div className="sb-players">
          <table className="mini-table">
            <caption className="sr-only">Batters at the crease</caption>
            <thead>
              <tr>
                <th scope="col">Batter</th>
                <th scope="col" className="num">R</th>
                <th scope="col" className="num">B</th>
                <th scope="col" className="num hide-xs">4s</th>
                <th scope="col" className="num hide-xs">6s</th>
                <th scope="col" className="num">SR</th>
              </tr>
            </thead>
            <tbody>
              {batters.map((b) => (
                <tr key={b.name} className={b.onStrike ? 'on-strike' : ''}>
                  <th scope="row">
                    {b.name}
                    {b.onStrike && (
                      <span className="strike-mark" aria-label="on strike" title="On strike">
                        *
                      </span>
                    )}
                  </th>
                  <td className="num tnum strong">{b.runs}</td>
                  <td className="num tnum">{b.balls}</td>
                  <td className="num tnum hide-xs">{b.fours}</td>
                  <td className="num tnum hide-xs">{b.sixes}</td>
                  <td className="num tnum">{b.strikeRate.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {bowler && (
            <table className="mini-table">
              <caption className="sr-only">Current bowler</caption>
              <thead>
                <tr>
                  <th scope="col">Bowler</th>
                  <th scope="col" className="num">O</th>
                  <th scope="col" className="num hide-xs">M</th>
                  <th scope="col" className="num">R</th>
                  <th scope="col" className="num">W</th>
                  <th scope="col" className="num">Econ</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">{bowler.name}</th>
                  <td className="num tnum">{bowler.overs}</td>
                  <td className="num tnum hide-xs">{bowler.maidens}</td>
                  <td className="num tnum">{bowler.runs}</td>
                  <td className="num tnum strong">{bowler.wickets}</td>
                  <td className="num tnum">{bowler.economy.toFixed(2)}</td>
                </tr>
              </tbody>
            </table>
          )}
        </div>
      )}

      {thisOver && (
        <div className="sb-over">
          <span className="sb-over-label">
            {cur.complete ? 'Last over' : 'This over'} <span className="muted">({surname(thisOver.bowler)})</span>
          </span>
          <ol className="chips" aria-label={`Over ${thisOver.over + 1}: ${thisOver.labels.map(chipLabelForSR).join(', ')}`}>
            {thisOver.labels.map((l, i) => (
              <li key={i}>
                <BallChip label={l} />
              </li>
            ))}
          </ol>
          <span className="sb-over-runs tnum">{thisOver.runs} runs</span>
        </div>
      )}
    </section>
  );
}
