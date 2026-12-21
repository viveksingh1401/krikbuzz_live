import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { compact } from '../lib/format.js';
import { ErrorState, Skeleton, EmptyState } from '../components/ui.jsx';

function MatchCard({ m }) {
  const teams = m.teams ?? [];
  const score = (code) => m.innings.find((i) => i.battingTeam === code);
  return (
    <Link to={`/match/${m.id}`} className="match-card" aria-label={`${m.title}. ${m.status === 'live' ? 'Live' : m.status}. Open match centre.`}>
      <div className="match-card-top">
        <span className={`status-pill ${m.status === 'live' ? 'is-live' : ''}`}>{m.status === 'live' ? 'LIVE' : m.status === 'completed' ? 'RESULT' : 'UPCOMING'}</span>
        <span className="muted small">
          {m.loop ? 'Always-live demo' : 'Exhibition'} · Match {m.matchNo} · {m.maxOvers} overs
        </span>
      </div>
      {teams.length ? (
        teams.map((t) => {
          const s = score(t.code);
          return (
            <div key={t.code} className={`team-line ${m.current?.battingTeam === t.code && m.status === 'live' ? 'is-current' : ''}`}>
              <span className="team-dot" style={{ background: t.color }} aria-hidden="true" />
              <span className="team-code">{t.code}</span>
              <span className="team-name">{t.name}</span>
              <span className="team-score tnum">{s ? `${s.runs}/${s.wickets} (${s.overs})` : <span className="muted">Yet to bat</span>}</span>
            </div>
          );
        })
      ) : (
        <p className="muted">Teams are walking out…</p>
      )}
      <div className="match-card-foot">
        <span className="muted small">{m.result?.text ?? m.venue ?? ''}</span>
        {m.watching > 0 && <span className="muted small tnum">{compact(m.watching)} watching</span>}
      </div>
    </Link>
  );
}

export default function Home() {
  const [matches, setMatches] = useState(null);
  const [error, setError] = useState(null);
  const load = async () => {
    try {
      setMatches((await api('/matches')).matches);
      setError(null);
    } catch (err) {
      setError(err);
    }
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);

  return (
    <main id="main" className="container home">
      <section className="hero">
        <h1>
          Every ball. <span className="accent">Live.</span>
        </h1>
        <p className="muted">Ball-by-ball scores in under a second, AI commentary, over predictions, fan chat, and answers about the match straight from the scorecard.</p>
        <Link to="/match/demo" className="btn btn-primary btn-lg">
          Open the live match
        </Link>
      </section>
      <section aria-labelledby="matches-h">
        <h2 id="matches-h" className="h-section">
          Matches
        </h2>
        {error ? (
          <ErrorState title="Could not load matches" error={error} onRetry={load} />
        ) : !matches ? (
          <div className="match-list">
            <div className="match-card">
              <Skeleton lines={4} />
            </div>
          </div>
        ) : matches.length === 0 ? (
          <EmptyState title="No matches right now">Check back soon.</EmptyState>
        ) : (
          <div className="match-list">
            {matches.map((m) => (
              <MatchCard key={m.id} m={m} />
            ))}
          </div>
        )}
      </section>
      <p className="muted small disclaimer">All teams and players are fictional. Matches are simulated ball by ball.</p>
    </main>
  );
}
