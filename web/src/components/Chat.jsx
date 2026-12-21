import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { LoadingBlock, ErrorState, EmptyState } from './ui.jsx';
import { LoginPrompt } from './Predict.jsx';

const MAX = 280;

export function Chat({ matchId, subscribe, onUnread, visible }) {
  const { user } = useAuth();
  const [messages, setMessages] = useState(null);
  const [error, setError] = useState(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState(null); // { tone, text }
  const [cooldown, setCooldown] = useState(0);
  const listRef = useRef(null);
  const atBottom = useRef(true);

  const load = useCallback(async () => {
    try {
      const r = await api(`/matches/${matchId}/chat?limit=60`);
      setMessages(r.messages);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [matchId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(
    () =>
      subscribe((m) => {
        if (m.type !== 'chat') return;
        setMessages((list) => {
          if (!list) return list;
          if (list.some((x) => x.id === m.message.id)) return list;
          return [...list.slice(-199), m.message];
        });
        if (!visible) onUnread?.();
      }),
    [subscribe, visible, onUnread],
  );

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const onScroll = () => {
    const el = listRef.current;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  const send = async (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || sending || cooldown) return;
    setSending(true);
    setNotice(null);
    try {
      const { message } = await api(`/matches/${matchId}/chat`, { method: 'POST', body: { text: t } });
      setText('');
      atBottom.current = true;
      setMessages((list) => (list && !list.some((x) => x.id === message.id) ? [...list, message] : list));
    } catch (err) {
      if (err.status === 422) setNotice({ tone: 'error', text: `Not posted: ${err.message}. Keep it about the cricket.` });
      else if (err.status === 429) {
        setCooldown(err.data?.retryAfter ?? 5);
        setNotice({ tone: 'warn', text: err.message });
      } else setNotice({ tone: 'error', text: err.message });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="chat card">
      <h2 className="h-card">Fan chat</h2>
      {error ? (
        <ErrorState error={error} onRetry={load} />
      ) : !messages ? (
        <LoadingBlock label="Loading chat…" />
      ) : (
        <ol className="chat-list" ref={listRef} onScroll={onScroll} aria-label="Chat messages" aria-live="off" tabIndex={0}>
          {messages.length === 0 && (
            <li>
              <EmptyState title="Say hi!" icon="💬">
                Be the first to talk about this match.
              </EmptyState>
            </li>
          )}
          {messages.map((m) => (
            <li key={m.id} className={`chat-msg ${m.user.id === user?.id ? 'is-mine' : ''}`}>
              <span className="chat-author">
                {m.user.name}
                {m.user.role === 'admin' && <span className="badge badge-admin">admin</span>}
              </span>
              <span className="chat-text">{m.text}</span>
            </li>
          ))}
        </ol>
      )}
      {!user ? (
        <LoginPrompt>Log in to join the chat.</LoginPrompt>
      ) : (
        <form className="chat-form" onSubmit={send}>
          <label htmlFor="chat-input" className="sr-only">
            Message
          </label>
          <input
            id="chat-input"
            className="input"
            value={text}
            maxLength={MAX}
            autoComplete="off"
            placeholder={cooldown ? `Wait ${cooldown}s…` : 'Say something about the match'}
            onChange={(e) => setText(e.target.value)}
            aria-describedby="chat-help"
          />
          <button type="submit" className="btn btn-primary" disabled={!text.trim() || sending || cooldown > 0}>
            {sending ? 'Sending…' : 'Send'}
          </button>
          <p id="chat-help" className={`chat-help ${notice ? `tone-${notice.tone}` : 'muted'}`} role={notice ? 'alert' : undefined}>
            {notice ? notice.text : `${MAX - text.length} characters left · 5 messages per 10 s · messages are moderated`}
          </p>
        </form>
      )}
    </div>
  );
}
