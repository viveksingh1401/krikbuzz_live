import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { listen, speak, voiceInputSupported, voiceOutputSupported } from '../lib/speech.js';
import { surname } from '../lib/format.js';

function sourceBadge(a) {
  if (a.refused) return { cls: 'badge-refused', text: a.reason === 'speculative' ? 'No guessing' : 'Not in match data' };
  if (a.source === 'stats') return { cls: 'badge-stats', text: 'From the scorecard' };
  return { cls: 'badge-ai', text: 'AI · checked against match data' };
}

export function Ask({ matchId, view }) {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [readAloud, setReadAloud] = useState(() => localStorage.getItem('kb.readAloud') === '1');
  const stopRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => () => stopRef.current?.(), []);

  const cur = view?.innings?.[view.innings.length - 1];
  const striker = cur?.batting.find((b) => b.onStrike)?.name;
  const suggestions = [
    'Who is the top scorer?',
    'Who is the best bowler?',
    view?.target ? 'What is the required run rate?' : 'What is the run rate?',
    striker ? `How many has ${surname(striker)} scored?` : "What's the score?",
    'What was the last wicket?',
    'Highest partnership?',
  ];

  const ask = async (q) => {
    const text = (q ?? question).trim();
    if (text.length < 2 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const a = await api(`/matches/${matchId}/ask`, { method: 'POST', body: { question: text } });
      setHistory((h) => [{ id: Date.now(), q: text, a }, ...h].slice(0, 20));
      setQuestion('');
      if (readAloud) speak(a.answer);
    } catch (err) {
      setError(err.status === 429 ? 'You are asking very fast. Give it a few seconds.' : err.message);
    } finally {
      setBusy(false);
    }
  };

  const toggleMic = () => {
    if (listening) {
      stopRef.current?.();
      setListening(false);
      return;
    }
    setError(null);
    setListening(true);
    setInterim('');
    stopRef.current = listen({
      onInterim: setInterim,
      onResult: (t) => {
        setQuestion(t);
        setInterim('');
        ask(t);
      },
      onError: (msg) => setError(msg),
      onEnd: () => {
        setListening(false);
        setInterim('');
      },
    });
  };

  return (
    <div className="ask">
      <div className="card">
        <h2 className="h-card">Ask the match</h2>
        <p className="muted small">Answers come only from this match's data. If it isn't in the scorecard, I'll say so instead of guessing.</p>
        <form
          className="ask-form"
          onSubmit={(e) => {
            e.preventDefault();
            ask();
          }}
        >
          <label htmlFor="ask-input" className="sr-only">
            Your question
          </label>
          <input
            id="ask-input"
            ref={inputRef}
            className="input"
            value={listening && interim ? interim : question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={listening ? 'Listening…' : 'e.g. Who is the top scorer?'}
            maxLength={300}
            autoComplete="off"
          />
          {voiceInputSupported() && (
            <button type="button" className={`btn btn-icon ${listening ? 'is-listening' : ''}`} onClick={toggleMic} aria-pressed={listening} aria-label={listening ? 'Stop listening' : 'Ask with your voice'}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z" />
              </svg>
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy || question.trim().length < 2}>
            {busy ? 'Thinking…' : 'Ask'}
          </button>
        </form>
        <div className="suggestions" aria-label="Suggested questions">
          {suggestions.map((s) => (
            <button key={s} type="button" className="suggestion" onClick={() => ask(s)} disabled={busy}>
              {s}
            </button>
          ))}
        </div>
        {voiceOutputSupported() && (
          <label className="toggle small">
            <input
              type="checkbox"
              checked={readAloud}
              onChange={(e) => {
                setReadAloud(e.target.checked);
                localStorage.setItem('kb.readAloud', e.target.checked ? '1' : '0');
              }}
            />
            Read answers aloud
          </label>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>

      <ol className="answers" aria-live="polite" aria-label="Answers">
        {busy && (
          <li className="answer is-busy" aria-busy="true">
            <span className="dots" aria-hidden="true">
              <span>.</span>
              <span>.</span>
              <span>.</span>
            </span>
            <span className="sr-only">Working on your answer</span>
          </li>
        )}
        {history.map(({ id, q, a }) => {
          const b = sourceBadge(a);
          return (
            <li key={id} className={`answer ${a.refused ? 'is-refused' : ''}`}>
              <p className="answer-q">{q}</p>
              <p className="answer-a">{a.answer}</p>
              <p className="answer-meta">
                <span className={`badge ${b.cls}`}>{b.text}</span>
                <span className="muted small tnum">as of {a.asOf?.overs ?? '–'} overs</span>
                {voiceOutputSupported() && (
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => speak(a.answer)} aria-label="Read this answer aloud">
                    🔊
                  </button>
                )}
              </p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
