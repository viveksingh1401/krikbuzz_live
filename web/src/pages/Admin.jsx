import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useToast, ErrorState, LoadingBlock, EmptyState, Field } from '../components/ui.jsx';

const OUTCOMES = [
  ['dot', 'Dot'],
  ['1', '1'],
  ['4', 'Four'],
  ['6', 'Six'],
  ['wicket', 'Wicket'],
  ['wide', 'Wide'],
  ['noball', 'No-ball'],
];
const TEAM_CODES = ['MUM', 'CHE', 'BLR', 'KOL', 'DEL', 'HYD', 'PUN', 'JAI'];

function Stat({ label, value }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd className="tnum">{value ?? '–'}</dd>
    </div>
  );
}

export default function Admin() {
  const { user, isAdmin } = useAuth();
  const toast = useToast();
  const [matches, setMatches] = useState(null);
  const [matchId, setMatchId] = useState('demo');
  const [health, setHealth] = useState(null);
  const [blocked, setBlocked] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ id: '', home: 'MUM', away: 'CHE', overs: 5 });

  const load = useCallback(async () => {
    try {
      const [m, h] = await Promise.all([api('/matches'), api('/health/details')]);
      setMatches(m.matches);
      setHealth(h);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  const loadBlocked = useCallback(async () => {
    try {
      setBlocked((await api(`/matches/${matchId}/moderation`)).blocked);
    } catch {
      setBlocked([]);
    }
  }, [matchId]);

  useEffect(() => {
    if (!isAdmin) return;
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [isAdmin, load]);
  useEffect(() => {
    if (isAdmin) loadBlocked();
  }, [isAdmin, loadBlocked]);

  if (!user || !isAdmin) {
    return (
      <main id="main" className="container">
        <EmptyState title="Admins only" icon="🔒" action={<Link className="btn btn-primary" to="/login?next=/admin">Log in as admin</Link>}>
          The control room is for match admins. Roles are checked on the server for every action.
        </EmptyState>
      </main>
    );
  }

  const simulate = async (body, msg) => {
    setBusy(true);
    try {
      const r = await api(`/matches/${matchId}/simulate`, { method: 'POST', body });
      if (msg) toast(msg, { tone: 'good' });
      else if (r.balls?.length) toast(`Bowled seq ${r.balls.at(-1).seq}: ${r.balls.at(-1).label}`, { tone: 'good' });
      load();
    } catch (err) {
      toast(err.message, { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const create = async (e) => {
    e.preventDefault();
    if (form.home === form.away) return toast('Pick two different teams', { tone: 'error' });
    setBusy(true);
    try {
      const r = await api('/matches', { method: 'POST', body: { id: form.id || undefined, teams: [form.home, form.away], overs: Number(form.overs), loop: false } });
      toast(`Created ${r.match.id}`, { tone: 'good' });
      setMatchId(r.match.id);
      load();
    } catch (err) {
      toast(err.message, { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const current = matches?.find((m) => m.id === matchId);
  const ws = health?.websockets;
  const ai = health?.ai;

  return (
    <main id="main" className="container admin">
      <h1 className="h-page">Control room</h1>
      {error && <ErrorState error={error} onRetry={load} />}
      {!matches ? (
        <LoadingBlock />
      ) : (
        <div className="admin-grid">
          <section className="card" aria-labelledby="sim-h">
            <h2 id="sim-h" className="h-card">
              Simulator
            </h2>
            <Field label="Match">
              {(p) => (
                <select {...p} className="input" value={matchId} onChange={(e) => setMatchId(e.target.value)}>
                  {matches.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}: {m.title} ({m.status})
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {current && (
              <p className="muted small">
                Seq {current.lastSeq} · cycle {current.cycle} · {current.current ? `${current.current.battingTeam} ${current.current.runs}/${current.current.wickets} (${current.current.overs})` : 'not started'}
              </p>
            )}
            <div className="row wrap">
              <button className="btn" disabled={busy} onClick={() => simulate({ action: 'pause' }, 'Simulator paused')}>
                Pause
              </button>
              <button className="btn" disabled={busy} onClick={() => simulate({ action: 'resume' }, 'Simulator running')}>
                Resume
              </button>
              <label className="inline-field">
                Speed
                <select className="input input-sm" onChange={(e) => simulate({ action: 'speed', intervalMs: Number(e.target.value) }, `Interval set to ${e.target.value} ms`)} defaultValue="">
                  <option value="" disabled>
                    choose
                  </option>
                  <option value="500">0.5 s/ball</option>
                  <option value="1000">1 s/ball</option>
                  <option value="2500">2.5 s/ball</option>
                  <option value="3000">3 s/ball</option>
                </select>
              </label>
            </div>
            <h3 className="h-sub">Bowl the next ball now</h3>
            <div className="row wrap" role="group" aria-label="Scripted outcome">
              {OUTCOMES.map(([id, label]) => (
                <button key={id} className="btn btn-sm" disabled={busy} onClick={() => simulate({ action: 'ball', outcome: id })}>
                  {label}
                </button>
              ))}
              <button className="btn btn-sm" disabled={busy} onClick={() => simulate({ action: 'ball', count: 6 }, 'Bowled an over')}>
                +6 balls
              </button>
            </div>
            <button className="btn btn-danger" disabled={busy} onClick={() => confirm('End this game and start a new one?') && simulate({ action: 'restart' }, 'New match started')}>
              Restart match
            </button>
          </section>

          <section className="card" aria-labelledby="health-h">
            <h2 id="health-h" className="h-card">
              System
            </h2>
            {health && (
              <dl className="stats">
                <Stat label="Instance" value={health.instance} />
                <Stat label="Database" value={`${health.database.kind}${health.database.ok ? '' : ' (down)'}`} />
                <Stat label="Pub/sub" value={health.bus} />
                <Stat label="Sim leader" value={health.simulatorLeader ? 'this instance' : 'another instance'} />
                <Stat label="Sockets here" value={ws?.connections} />
                <Stat label="Ball → socket p50" value={ws?.ballToSocketMs?.p50 != null ? `${ws.ballToSocketMs.p50} ms` : null} />
                <Stat label="p99" value={ws?.ballToSocketMs?.p99 != null ? `${ws.ballToSocketMs.p99} ms` : null} />
                <Stat label="Replays served" value={`${ws?.replays} (${ws?.replayedBalls} balls)`} />
                <Stat label="AI mode" value={ai?.mode === 'llm' ? ai.providers.map((p) => `${p.name}:${p.fast}`).join(', ') : 'deterministic (no key)'} />
                <Stat label="Commentary" value={`${ai?.commentary.ai} AI · ${ai?.commentary.template} template · ${ai?.commentary.rejected} rejected`} />
                <Stat label="Ask" value={`${ai?.ask.routed} stats · ${ai?.ask.ai} AI · ${ai?.ask.refused} refused · ${ai?.ask.rejected} rejected`} />
                <Stat label="Moderation" value={`${ai?.moderation.blockedRules} rules · ${ai?.moderation.blockedAi} AI blocks`} />
              </dl>
            )}
          </section>

          <section className="card" aria-labelledby="new-h">
            <h2 id="new-h" className="h-card">
              New exhibition match
            </h2>
            <form onSubmit={create} className="stack">
              <Field label="Match id (optional)" hint="lowercase letters, digits and dashes">
                {(p) => <input {...p} className="input" value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} />}
              </Field>
              <div className="row">
                <Field label="Home">
                  {(p) => (
                    <select {...p} className="input" value={form.home} onChange={(e) => setForm({ ...form, home: e.target.value })}>
                      {TEAM_CODES.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  )}
                </Field>
                <Field label="Away">
                  {(p) => (
                    <select {...p} className="input" value={form.away} onChange={(e) => setForm({ ...form, away: e.target.value })}>
                      {TEAM_CODES.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  )}
                </Field>
                <Field label="Overs">
                  {(p) => <input {...p} className="input" type="number" min={1} max={20} value={form.overs} onChange={(e) => setForm({ ...form, overs: e.target.value })} />}
                </Field>
              </div>
              <button className="btn btn-primary" disabled={busy}>
                Create and start
              </button>
            </form>
          </section>

          <section className="card" aria-labelledby="mod-h">
            <h2 id="mod-h" className="h-card">
              Moderation log
              <button className="btn btn-ghost btn-xs" onClick={loadBlocked}>
                Refresh
              </button>
            </h2>
            {!blocked ? (
              <LoadingBlock />
            ) : blocked.length === 0 ? (
              <p className="muted">Nothing blocked yet.</p>
            ) : (
              <ul className="mod-log">
                {blocked.map((b) => (
                  <li key={b.id}>
                    <span className="mod-text">“{b.text}”</span>
                    <span className="muted small">
                      {b.user} · {b.verdict?.category} · {b.verdict?.source === 'ai' ? 'AI' : 'rules'}: {b.verdict?.reason}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
