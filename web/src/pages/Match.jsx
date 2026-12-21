import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMatchStream } from '../lib/useMatchStream.js';
import { api } from '../lib/api.js';
import { teamOf, compact } from '../lib/format.js';
import { pushSupported, pushEnabledFor, enablePush, disablePush } from '../lib/push.js';
import { Scoreboard } from '../components/Scoreboard.jsx';
import { Feed } from '../components/Feed.jsx';
import { Scorecard } from '../components/Scorecard.jsx';
import { Predict, Leaderboard } from '../components/Predict.jsx';
import { Chat } from '../components/Chat.jsx';
import { Ask } from '../components/Ask.jsx';
import { Tabs, TabPanel, useMediaQuery, useAnnouncer, useToast, ErrorState, Skeleton } from '../components/ui.jsx';

const ICONS = { live: '📻', scorecard: '📋', predict: '🎯', ranks: '🏆', chat: '💬', ask: '❓' };
const LABELS = { live: 'Live', scorecard: 'Scorecard', predict: 'Predict', ranks: 'Ranks', chat: 'Chat', ask: 'Ask' };

function ConnectionBanner({ conn, savedAt, onRetry }) {
  if (conn === 'live' || conn === 'connecting') return null;
  if (conn === 'offline') {
    return (
      <div className="banner banner-offline" role="status">
        <span>
          You're offline.{savedAt ? ` Showing the score saved at ${new Date(savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : ''} We'll catch up on every ball when you're back.
        </span>
      </div>
    );
  }
  return (
    <div className="banner banner-reconnecting" role="status">
      <span>Reconnecting… you won't miss a ball.</span>
      <button type="button" className="btn btn-xs" onClick={onRetry}>
        Retry now
      </button>
    </div>
  );
}

function ConnectionPill({ conn, watching }) {
  const text = conn === 'live' ? 'Live' : conn === 'connecting' ? 'Connecting' : conn === 'offline' ? 'Offline' : 'Reconnecting';
  return (
    <span className={`conn conn-${conn}`} role="status" aria-label={`Connection: ${text}${watching ? `, ${watching} watching` : ''}`}>
      <span className="conn-dot" aria-hidden="true" />
      {text}
      {conn === 'live' && watching > 0 && <span className="conn-watch tnum"> · {compact(watching)} watching</span>}
    </span>
  );
}

function PushToggle({ matchId }) {
  const toast = useToast();
  const [on, setOn] = useState(() => pushSupported() && pushEnabledFor(matchId));
  const [busy, setBusy] = useState(false);
  if (!pushSupported()) return null;
  const toggle = async () => {
    setBusy(true);
    try {
      if (on) {
        await disablePush(matchId);
        setOn(false);
        toast('Wicket alerts turned off');
      } else {
        await enablePush(matchId);
        setOn(true);
        toast('Wicket alerts on. We will ping you when a wicket falls.', { tone: 'good' });
      }
    } catch (err) {
      toast(err.message, { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={`btn btn-ghost btn-sm ${on ? 'is-on' : ''}`} aria-pressed={on} onClick={toggle} disabled={busy}>
      <span aria-hidden="true">{on ? '🔔' : '🔕'}</span> Wicket alerts
    </button>
  );
}

export default function MatchPage() {
  const { id } = useParams();
  const stream = useMatchStream(id);
  const { view, details, balls, lastBall, conn, watching, subscribe, savedAt, error, version } = stream;
  const desktop = useMediaQuery('(min-width: 1024px)');
  const [tab, setTab] = useState('live');
  const [sideTab, setSideTab] = useState('predict');
  const [summaries, setSummaries] = useState([]);
  const [unread, setUnread] = useState(0);
  const { announce, enabled: announceOn, setEnabled: setAnnounceOn } = useAnnouncer();
  const meta = details?.meta;
  const cycle = details?.cycle;

  const loadSummaries = useCallback(async () => {
    if (cycle == null) return;
    try {
      const r = await api(`/matches/${id}/summaries?cycle=${cycle}`);
      setSummaries(r.summaries);
    } catch {
      /* optional */
    }
  }, [id, cycle]);
  useEffect(() => {
    loadSummaries();
  }, [loadSummaries]);

  const chatVisible = desktop ? sideTab === 'chat' : tab === 'chat';
  useEffect(() => {
    if (chatVisible) setUnread(0);
  }, [chatVisible]);

  // Live events: summaries, unread chat, screen-reader announcements for key moments.
  useEffect(
    () =>
      subscribe((m) => {
        if (m.type === 'innings_summary') setSummaries((s) => [...s.filter((x) => !(x.cycle === m.cycle && x.innings === m.innings)), { cycle: m.cycle, innings: m.innings, summary: m.summary, source: m.source }]);
        if (m.type === 'match_start') setSummaries([]);
        if (m.type === 'chat' && !chatVisible) setUnread((u) => u + 1);
        if (m.type === 'ball') {
          const team = teamOf(meta, m.battingTeam);
          const score = `${team.name} ${m.score.runs} for ${m.score.wickets}, ${m.score.overs} overs.`;
          if (m.matchEnd && m.result) announce(`${m.result.text}.`, { force: true });
          else if (m.wicket) announce(`Wicket! ${m.wicket.playerOut}, ${m.wicket.kind}. ${score}`);
          else if (m.isSix) announce(`Six! ${m.batter}. ${score}`);
          else if (m.isFour) announce(`Four! ${m.batter}. ${score}`);
          else if (m.overComplete) announce(`End of over ${m.over + 1}, ${m.overRuns} runs. ${score}`);
        }
      }),
    [subscribe, chatVisible, meta, announce],
  );

  // Tab title shows the live score.
  useEffect(() => {
    const c = view?.current;
    if (c && meta) document.title = `${teamOf(meta, c.battingTeam).code} ${c.runs}/${c.wickets} (${c.overs}) · Krikbuzz Live`;
    return () => {
      document.title = 'Krikbuzz Live';
    };
  }, [view, meta]);

  if (error && !view) {
    return (
      <main id="main" className="container">
        <ErrorState title={error.status === 404 ? 'Match not found' : 'Could not load the match'} error={error} onRetry={() => location.reload()} />
        <p className="center">
          <Link to="/">Back to matches</Link>
        </p>
      </main>
    );
  }

  const panels = {
    live: <Feed balls={balls} version={version} summaries={summaries} meta={meta} />,
    scorecard: <Scorecard view={view} meta={meta} />,
    predict: <Predict matchId={id} view={view} subscribe={subscribe} />,
    ranks: <Leaderboard matchId={id} subscribe={subscribe} />,
    chat: <Chat matchId={id} subscribe={subscribe} visible={chatVisible} />,
    ask: <Ask matchId={id} view={view} />,
  };
  const tabDefs = (ids) => ids.map((t) => ({ id: t, label: LABELS[t], icon: ICONS[t], badge: t === 'chat' ? unread : 0 }));

  return (
    <main id="main" className="match-page">
      <div className="match-bar container">
        <ConnectionPill conn={conn} watching={watching} />
        <div className="match-bar-actions">
          <PushToggle matchId={id} />
          <label className="toggle small" title="Announce wickets, boundaries and over ends to screen readers">
            <input type="checkbox" checked={announceOn} onChange={(e) => setAnnounceOn(e.target.checked)} />
            Announce
          </label>
        </div>
      </div>
      <ConnectionBanner conn={conn} savedAt={savedAt} onRetry={stream.retry} />

      <div className="container match-grid">
        <div className="match-main">
          {!view ? (
            <div className="scoreboard" aria-busy="true">
              <Skeleton lines={5} />
            </div>
          ) : (
            <Scoreboard view={view} details={details} lastBall={lastBall} watching={watching} compact={!desktop && tab !== 'live' && tab !== 'scorecard'} />
          )}

          {desktop ? (
            <>
              <Tabs tabs={tabDefs(['live', 'scorecard', 'ask'])} active={tab === 'predict' || tab === 'ranks' || tab === 'chat' ? 'live' : tab} onChange={setTab} label="Match views" />
              {['live', 'scorecard', 'ask'].map((t) => (
                <TabPanel key={t} id={t} active={tab === 'predict' || tab === 'ranks' || tab === 'chat' ? 'live' : tab}>
                  {view ? panels[t] : <Skeleton lines={8} />}
                </TabPanel>
              ))}
            </>
          ) : (
            <>
              {['live', 'scorecard', 'predict', 'ranks', 'chat', 'ask'].map((t) => (
                <TabPanel key={t} id={t} active={tab}>
                  {view ? panels[t] : <Skeleton lines={8} />}
                </TabPanel>
              ))}
            </>
          )}
        </div>

        {desktop && (
          <aside className="match-side" aria-label="Predictions, leaderboard and chat">
            <Tabs tabs={tabDefs(['predict', 'ranks', 'chat'])} active={sideTab} onChange={setSideTab} label="Fan zone" />
            {['predict', 'ranks', 'chat'].map((t) => (
              <TabPanel key={t} id={t} active={sideTab}>
                {view ? panels[t] : <Skeleton lines={6} />}
              </TabPanel>
            ))}
          </aside>
        )}
      </div>

      {!desktop && (
        <nav className="bottom-nav" aria-label="Match sections">
          <Tabs tabs={tabDefs(['live', 'scorecard', 'predict', 'ranks', 'chat', 'ask'])} active={tab} onChange={setTab} label="Match sections" variant="bottom" />
        </nav>
      )}
    </main>
  );
}
