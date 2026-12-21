import { useMemo, useState } from 'react';
import { BallChip } from './Scoreboard.jsx';
import { EmptyState } from './ui.jsx';
import { teamOf } from '../lib/format.js';

function SummaryCard({ s, meta }) {
  const team = teamOf(meta, null);
  return (
    <li className="feed-summary" aria-label={`Innings ${s.innings} summary`}>
      <div className="feed-summary-head">
        <span className="badge badge-ai">{s.source === 'ai' ? 'AI summary' : 'Innings summary'}</span>
        <span className="muted">
          End of innings {s.innings} · {s.summary.battingTeam ?? team.name} {s.summary.total} ({s.summary.overs})
        </span>
      </div>
      <p className="feed-summary-headline">{s.summary.headline}</p>
      <ol className="feed-summary-highlights">
        {s.summary.highlights.map((h, i) => (
          <li key={i}>{h}</li>
        ))}
      </ol>
    </li>
  );
}

export function Feed({ balls, version, summaries = [], meta, pageSize = 60 }) {
  const [limit, setLimit] = useState(pageSize);
  const items = useMemo(() => {
    const out = [];
    const list = balls.slice(-limit).reverse();
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.inningsEnd) {
        const s = summaries.find((x) => x.innings === b.innings && x.cycle === b.cycle);
        if (s) out.push({ kind: 'summary', key: `s${b.innings}`, s });
      }
      if (b.overClosed) {
        out.push({ kind: 'over', key: `o${b.seq}`, b });
      }
      out.push({ kind: 'ball', key: b.seq, b });
    }
    return out;
    // `balls` is updated in place by the stream; `version` changes whenever it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, summaries, limit]);

  if (!balls.length) {
    return (
      <EmptyState title="No balls yet" icon="🏏">
        The first ball of this match is coming up. Commentary appears here ball by ball.
      </EmptyState>
    );
  }

  return (
    <div className="feed">
      <ol className="feed-list" aria-label="Ball by ball commentary, newest first">
        {items.map((it) => {
          if (it.kind === 'summary') return <SummaryCard key={it.key} s={it.s} meta={meta} />;
          if (it.kind === 'over') {
            const b = it.b;
            return (
              <li key={it.key} className="feed-over">
                <span>
                  End of over {b.over + 1}
                  {b.inningsEnd && b.ballInOver < 6 ? ' (innings ended)' : ''}
                </span>
                <span className="tnum">
                  {b.overRuns} run{b.overRuns === 1 ? '' : 's'} · {teamOf(meta, b.battingTeam).code} {b.score.runs}/{b.score.wickets}
                </span>
              </li>
            );
          }
          const b = it.b;
          const tone = b.wicket ? 'is-wicket' : b.isSix ? 'is-six' : b.isFour ? 'is-four' : '';
          return (
            <li key={it.key} className={`feed-ball ${tone}`}>
              <div className="feed-ball-meta">
                <span className="feed-over-num tnum">{b.display}</span>
                <BallChip label={b.label} size="sm" />
              </div>
              <div className="feed-ball-body">
                {b.commentary ? (
                  <p>
                    {b.commentary}
                    {b.commentarySource === 'ai' && (
                      <span className="badge badge-ai badge-inline" title="Written by AI from this ball's data, checked against it">
                        AI
                      </span>
                    )}
                  </p>
                ) : (
                  <p className="muted typing" aria-label="Commentary is being written">
                    {b.bowler} to {b.batter}
                    <span className="dots" aria-hidden="true">
                      <span>.</span>
                      <span>.</span>
                      <span>.</span>
                    </span>
                  </p>
                )}
                {b.matchEnd && b.result && <p className="feed-result">{b.result.text}</p>}
              </div>
            </li>
          );
        })}
      </ol>
      {balls.length > limit && (
        <button type="button" className="btn btn-ghost btn-block" onClick={() => setLimit((l) => l + pageSize)}>
          Show earlier balls
        </button>
      )}
    </div>
  );
}
