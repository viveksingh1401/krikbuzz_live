import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { nextPredictableOver, compact } from '../lib/format.js';
import { useToast, LoadingBlock, ErrorState, EmptyState } from './ui.jsx';

const BUCKETS = [
  { id: '0-5', label: '0–5', hint: 'Tight over' },
  { id: '6-10', label: '6–10', hint: 'Par over' },
  { id: '11+', label: '11+', hint: 'Big over' },
];

const jitter = (ms) => new Promise((r) => setTimeout(r, Math.random() * ms));

export function LoginPrompt({ children }) {
  const loc = useLocation();
  return (
    <div className="login-prompt">
      <p>{children}</p>
      <div className="row">
        <Link className="btn btn-primary" to={`/login?next=${encodeURIComponent(loc.pathname)}`}>
          Log in
        </Link>
        <Link className="btn" to={`/signup?next=${encodeURIComponent(loc.pathname)}`}>
          Create account
        </Link>
      </div>
    </div>
  );
}

export function Predict({ matchId, view, subscribe }) {
  const { user } = useAuth();
  const toast = useToast();
  const target = nextPredictableOver(view);
  const [mine, setMine] = useState(null);
  const [crowd, setCrowd] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const cycle = view?.cycle;
  const targetKey = target ? `${target.innings}-${target.over}` : 'none';
  const mineRef = useRef(null);
  mineRef.current = mine;

  const loadMine = useCallback(async () => {
    if (!user) return;
    try {
      setMine(await api(`/matches/${matchId}/predictions/me`));
      setLoadError(null);
    } catch (err) {
      setLoadError(err);
    }
  }, [matchId, user]);

  const loadCrowd = useCallback(async () => {
    try {
      const r = await api(`/matches/${matchId}/predictions/open`);
      setCrowd(r.crowd);
    } catch {
      /* crowd split is optional */
    }
  }, [matchId]);

  useEffect(() => {
    loadMine();
  }, [loadMine]);
  useEffect(() => {
    loadCrowd();
    setError(null);
  }, [loadCrowd, targetKey]);

  // When an over is scored, refresh my results (with jitter so 100k fans don't stampede).
  useEffect(
    () =>
      subscribe(async (m) => {
        if (m.type !== 'over_complete' || !user) return;
        await jitter(2000);
        const before = mineRef.current?.predictions?.find((p) => p.innings === m.innings && p.over === m.over && p.cycle === m.cycle && p.status === 'pending');
        const fresh = await api(`/matches/${matchId}/predictions/me`).catch(() => null);
        if (fresh) setMine(fresh);
        if (before) {
          const after = fresh?.predictions?.find((p) => p.id === before.id);
          if (after?.status === 'scored') {
            toast(
              after.points === 10
                ? `Spot on! Over ${m.over + 1} went for ${m.runs}. +10 points`
                : after.points === 3
                  ? `Close! Over ${m.over + 1} went for ${m.runs} (${m.bucket}). +3 points`
                  : `Over ${m.over + 1} went for ${m.runs} (${m.bucket}). No points this time`,
              { tone: after.points ? 'good' : 'info', ms: 5000 },
            );
          }
        }
      }),
    [subscribe, user, matchId, toast],
  );

  if (!view) return <LoadingBlock />;
  const existing = target && mine?.predictions?.find((p) => p.cycle === cycle && p.innings === target.innings && p.over === target.over);

  const submit = async (bucket) => {
    setBusy(bucket);
    setError(null);
    try {
      await api(`/matches/${matchId}/predictions`, { method: 'POST', body: { innings: target.innings, over: target.over, bucket } });
      toast(`Locked in ${bucket} for over ${target.over + 1}`, { tone: 'good' });
      await Promise.all([loadMine(), loadCrowd()]);
    } catch (err) {
      if (err.code === 'already_predicted') await loadMine();
      setError(err.code === 'prediction_locked' ? 'Too late! That over has started. Try the next one.' : err.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="predict">
      <div className="card">
        <h2 className="h-card">Predict the next over</h2>
        {!target ? (
          <EmptyState title="Predictions are closed" icon="⏸️">
            {view.status === 'completed' ? 'This match is over. A new one starts in a moment.' : 'Waiting for the next innings.'}
          </EmptyState>
        ) : (
          <>
            <p className="muted">
              How many runs in <strong className="text">over {target.over + 1}</strong> of innings {target.innings}? Locks when its first ball is bowled.
            </p>
            {!user ? (
              <LoginPrompt>Log in to predict and climb the leaderboard.</LoginPrompt>
            ) : (
              <div className="buckets" role="group" aria-label={`Runs in over ${target.over + 1}`}>
                {BUCKETS.map((b) => {
                  const chosen = existing?.bucket === b.id;
                  const share = crowd?.total ? Math.round(((crowd.counts[b.id] ?? 0) * 100) / crowd.total) : null;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      className={`bucket ${chosen ? 'is-chosen' : ''}`}
                      aria-pressed={chosen}
                      disabled={Boolean(existing) || Boolean(busy)}
                      onClick={() => submit(b.id)}
                    >
                      <span className="bucket-label tnum">{b.label}</span>
                      <span className="bucket-hint">{busy === b.id ? 'Saving…' : chosen ? 'Your pick' : b.hint}</span>
                      {share != null && <span className="bucket-share tnum">{share}% of fans</span>}
                    </button>
                  );
                })}
              </div>
            )}
            {existing && <p className="note-good">You picked {existing.bucket} for over {target.over + 1}. Good luck!</p>}
            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
            {crowd?.total > 0 && <p className="muted small">{compact(crowd.total)} fans have predicted this over.</p>}
          </>
        )}
        <p className="muted small rules">Scoring: 10 points for the right bucket, 3 for the bucket next to it. One prediction per over.</p>
      </div>

      {user && (
        <div className="card">
          <h2 className="h-card">
            Your predictions
            {mine?.totals && (
              <span className="points-pill tnum" aria-label={`${mine.totals.points} points`}>
                {mine.totals.points} pts
              </span>
            )}
          </h2>
          {loadError ? (
            <ErrorState error={loadError} onRetry={loadMine} />
          ) : !mine ? (
            <LoadingBlock />
          ) : mine.predictions.length === 0 ? (
            <p className="muted">No predictions yet. Pick a bucket above.</p>
          ) : (
            <ul className="my-preds">
              {mine.predictions.slice(0, 12).map((p) => (
                <li key={p.id} className={`pred pred-${p.status}`}>
                  <span>
                    Inn {p.innings}, over {p.over + 1}
                  </span>
                  <span className="tnum">{p.bucket}</span>
                  <span className="tnum pred-result">
                    {p.status === 'pending' ? 'Pending' : p.status === 'void' ? 'Not bowled' : `${p.actualRuns} runs · +${p.points}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function Leaderboard({ matchId, subscribe }) {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      setData(await api(`/matches/${matchId}/leaderboard?limit=50`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [matchId]);

  useEffect(() => {
    load();
  }, [load, user?.id]);

  useEffect(
    () =>
      subscribe(async (m) => {
        if (m.type !== 'leaderboard') return;
        setData((d) => (d ? { ...d, leaderboard: [...m.top, ...d.leaderboard.slice(m.top.length)] } : d));
        await jitter(3000);
        load();
      }),
    [subscribe, load],
  );

  if (error) return <ErrorState error={error} onRetry={load} />;
  if (!data) return <LoadingBlock label="Loading leaderboard…" />;
  if (!data.leaderboard.length) {
    return (
      <EmptyState title="No scores yet" icon="🏆">
        Predict an over to get on the board. Points land as soon as the over ends.
      </EmptyState>
    );
  }
  const inTop = user && data.leaderboard.some((r) => r.userId === user.id);
  return (
    <div className="card">
      <h2 className="h-card">Leaderboard</h2>
      <ol className="leaderboard" aria-label="Top predictors">
        {data.leaderboard.map((r) => (
          <li key={r.userId} className={`lb-row ${user?.id === r.userId ? 'is-me' : ''}`}>
            <span className={`lb-rank tnum rank-${r.rank}`}>{r.rank}</span>
            <span className="lb-name">
              {r.name}
              {user?.id === r.userId && <span className="muted"> (you)</span>}
            </span>
            <span className="lb-exact muted tnum" title="Exact predictions">
              {r.exact} exact
            </span>
            <span className="lb-points tnum">{r.points}</span>
          </li>
        ))}
      </ol>
      {data.me && !inTop && (
        <p className="lb-me">
          You are <strong className="tnum">#{data.me.rank}</strong> of {data.me.players} with <strong className="tnum">{data.me.points}</strong> points.
        </p>
      )}
    </div>
  );
}
