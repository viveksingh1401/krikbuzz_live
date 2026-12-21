/**
 * Live match state for one match.
 *
 * 1. Load the match and every ball of the current game over HTTP, fold them through the
 *    shared scorecard engine (the same code the server uses).
 * 2. Open /ws?matchId=..&since=<lastSeq>. The server replays anything missed, then streams.
 * 3. Each ball is applied only if seq === lastSeq + 1. Duplicates are ignored; a gap, a new
 *    game cycle or anything odd triggers a resync (messages are queued meanwhile).
 * 4. On disconnect: reconnect with exponential backoff + jitter (so 100k fans don't all
 *    come back in the same millisecond), immediately when the browser comes back online
 *    or the tab becomes visible. A silent socket (no frames for 20 s) is treated as dead.
 * 5. The current game is saved to localStorage so the scorecard opens offline.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createMatch, applyDelivery, matchView } from '@krikbuzz/shared/cricket';
import { api, wsUrl } from './api.js';

const STALE_MS = 20_000;
const snapKey = (id) => `kb.snapshot.${id}`;

function loadSnapshot(matchId) {
  try {
    return JSON.parse(localStorage.getItem(snapKey(matchId)) || 'null');
  } catch {
    return null;
  }
}

export function useMatchStream(matchId) {
  const [version, bump] = useReducer((x) => x + 1, 0);
  const [conn, setConn] = useState('connecting'); // connecting | live | reconnecting | offline
  const [details, setDetails] = useState(null);
  const [error, setError] = useState(null);
  const [watching, setWatching] = useState(0);
  const [savedAt, setSavedAt] = useState(null);
  const store = useRef({ engine: null, balls: [], lastSeq: 0, cycle: null });
  const listeners = useRef(new Set());
  const reconnectNow = useRef(() => {});

  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  useEffect(() => {
    const s = { engine: null, balls: [], lastSeq: 0, cycle: null };
    store.current = s;
    let ws = null;
    let stopped = false;
    let retry = 0;
    let retryTimer = null;
    let staleTimer = null;
    let saveTimer = null;
    let resyncing = false;
    let pending = [];
    let currentDetails = null;
    let fromSnapshot = false;
    const emit = (m) => listeners.current.forEach((fn) => fn(m));

    const init = (d, balls) => {
      currentDetails = d;
      const teams = Object.fromEntries((d.teams ?? []).map((t) => [t.code, t.name]));
      s.cycle = d.cycle;
      s.engine = createMatch({ matchId: d.id, cycle: d.cycle, maxOvers: d.maxOvers, teams });
      s.balls = [];
      s.lastSeq = Math.max(0, (d.cycleStartSeq ?? 1) - 1);
      for (const b of balls) if (b.cycle === d.cycle) applyBall(b);
      s.lastSeq = Math.max(s.lastSeq, d.lastSeq ?? 0);
      setDetails(d);
      bump();
    };

    const applyBall = (b) => {
      if (b.seq <= s.lastSeq) return 'dup';
      if (b.cycle !== s.cycle) return 'resync';
      if (s.balls.length && b.seq !== s.lastSeq + 1) return 'resync';
      try {
        applyDelivery(s.engine, b);
      } catch {
        return 'resync';
      }
      s.balls.push(b);
      s.lastSeq = b.seq;
      return 'ok';
    };

    const save = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        try {
          localStorage.setItem(snapKey(matchId), JSON.stringify({ details: currentDetails, balls: s.balls, savedAt: Date.now() }));
        } catch {
          /* storage full: not fatal */
        }
      }, 1500);
    };

    const load = async () => {
      const { match } = await api(`/matches/${encodeURIComponent(matchId)}`);
      const since = Math.max(0, match.cycleStartSeq - 1);
      const { balls } = await api(`/matches/${encodeURIComponent(matchId)}/balls?since=${since}`);
      if (stopped) return;
      init(match, balls);
      setWatching(match.watching ?? 0);
      setSavedAt(null);
      setError(null);
      save();
    };

    const resync = async () => {
      if (resyncing) return;
      resyncing = true;
      try {
        await load();
      } catch {
        /* keep what we have; the socket loop will retry */
      } finally {
        resyncing = false;
        const queued = pending;
        pending = [];
        for (const m of queued) handle(m);
      }
    };

    const handle = (m) => {
      if (resyncing) {
        pending.push(m);
        return;
      }
      switch (m.type) {
        case 'hello':
          setWatching(m.watching ?? 0);
          if (m.lastSeq < s.lastSeq) resync(); // server history was reset
          break;
        case 'ball': {
          const r = applyBall(m);
          if (r === 'ok') {
            bump();
            emit(m);
            save();
          } else if (r === 'resync') {
            pending.push(m);
            resync();
          }
          break;
        }
        case 'commentary': {
          for (let i = s.balls.length - 1; i >= 0 && i >= s.balls.length - 300; i--) {
            if (s.balls[i].seq === m.seq) {
              s.balls[i] = { ...s.balls[i], commentary: m.text, commentarySource: m.source };
              bump();
              save();
              break;
            }
          }
          break;
        }
        case 'match_start':
        case 'match_reset':
          emit(m);
          resync();
          break;
        case 'presence':
          setWatching(m.watching);
          break;
        default:
          emit(m);
      }
    };

    const armStale = () => {
      clearTimeout(staleTimer);
      staleTimer = setTimeout(() => ws?.close(), STALE_MS);
    };

    const schedule = () => {
      clearTimeout(retryTimer);
      const base = Math.min(10_000, 500 * 2 ** retry);
      const delay = base * (0.5 + Math.random());
      retry++;
      retryTimer = setTimeout(connect, delay);
    };

    function connect() {
      if (stopped) return;
      clearTimeout(retryTimer);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      const sock = new WebSocket(wsUrl(`/ws?matchId=${encodeURIComponent(matchId)}&since=${s.lastSeq}`));
      ws = sock;
      sock.onopen = () => {
        retry = 0;
        setConn('live');
        armStale();
        // Opened from an offline snapshot (or never loaded): fetch fresh state now.
        if (fromSnapshot || !s.engine) {
          fromSnapshot = false;
          resync();
        }
      };
      sock.onmessage = (ev) => {
        armStale();
        let m;
        try {
          m = JSON.parse(ev.data);
        } catch {
          return;
        }
        handle(m);
      };
      sock.onclose = () => {
        if (ws !== sock || stopped) return;
        clearTimeout(staleTimer);
        setConn(navigator.onLine ? 'reconnecting' : 'offline');
        schedule();
      };
      sock.onerror = () => sock.close();
    }

    reconnectNow.current = () => {
      if (!ws || ws.readyState > 1) {
        retry = 0;
        connect();
      }
    };
    const onOnline = () => reconnectNow.current();
    const onOffline = () => setConn('offline');
    const onVisible = () => document.visibilityState === 'visible' && reconnectNow.current();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);

    (async () => {
      try {
        await load();
      } catch (err) {
        const snap = loadSnapshot(matchId);
        if (snap?.details) {
          init(snap.details, snap.balls ?? []);
          fromSnapshot = true;
          setSavedAt(snap.savedAt);
          setConn('offline');
        } else {
          setError(err);
        }
      }
      if (!stopped) connect();
    })();

    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearTimeout(staleTimer);
      clearTimeout(saveTimer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId]);

  const view = useMemo(() => (store.current.engine ? matchView(store.current.engine) : null), [version]);
  const balls = store.current.balls;
  const lastBall = balls[balls.length - 1] ?? null;

  return {
    conn,
    details,
    error,
    watching,
    savedAt,
    view,
    balls,
    lastBall,
    version,
    subscribe,
    retry: () => reconnectNow.current(),
  };
}
