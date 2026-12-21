import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';

/* ---------- Toasts ---------- */
const ToastContext = createContext(() => {});

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((text, { tone = 'info', ms = 4000 } = {}) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t.slice(-3), { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);

/* ---------- Screen-reader announcer (key moments only, throttled) ---------- */
const AnnounceContext = createContext({ announce: () => {}, enabled: true, setEnabled: () => {} });

export function AnnouncerProvider({ children }) {
  const [message, setMessage] = useState('');
  const [enabled, setEnabledState] = useState(() => localStorage.getItem('kb.announce') !== '0');
  const last = useRef(0);
  const announce = useCallback(
    (text, { force = false } = {}) => {
      if (!enabled && !force) return;
      const now = Date.now();
      if (!force && now - last.current < 1500) return;
      last.current = now;
      setMessage('');
      setTimeout(() => setMessage(text), 50);
    },
    [enabled],
  );
  const setEnabled = useCallback((v) => {
    localStorage.setItem('kb.announce', v ? '1' : '0');
    setEnabledState(v);
  }, []);
  const value = useMemo(() => ({ announce, enabled, setEnabled }), [announce, enabled, setEnabled]);
  return (
    <AnnounceContext.Provider value={value}>
      {children}
      <div className="sr-only" aria-live="assertive" aria-atomic="true">
        {message}
      </div>
    </AnnounceContext.Provider>
  );
}
export const useAnnouncer = () => useContext(AnnounceContext);

/* ---------- Tabs (WAI-ARIA tabs pattern, arrow-key navigation) ---------- */
export function Tabs({ tabs, active, onChange, label, className = '', variant = 'top' }) {
  const refs = useRef({});
  const onKeyDown = (e) => {
    const i = tabs.findIndex((t) => t.id === active);
    let next = null;
    if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
    if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
    if (e.key === 'Home') next = tabs[0];
    if (e.key === 'End') next = tabs[tabs.length - 1];
    if (next) {
      e.preventDefault();
      onChange(next.id);
      refs.current[next.id]?.focus();
    }
  };
  return (
    <div role="tablist" aria-label={label} className={`tabs tabs-${variant} ${className}`} onKeyDown={onKeyDown}>
      {tabs.map((t) => (
        <button
          key={t.id}
          ref={(el) => (refs.current[t.id] = el)}
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={active === t.id}
          aria-controls={`panel-${t.id}`}
          tabIndex={active === t.id ? 0 : -1}
          className="tab"
          onClick={() => onChange(t.id)}
        >
          {t.icon && <span className="tab-icon" aria-hidden="true">{t.icon}</span>}
          <span className="tab-label">{t.label}</span>
          {t.badge ? <span className="tab-badge" aria-label={`${t.badge} new`}>{t.badge > 9 ? '9+' : t.badge}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, active, children, className = '' }) {
  if (active !== id) return null;
  return (
    <section role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} className={`panel ${className}`} tabIndex={-1}>
      {children}
    </section>
  );
}

/* ---------- States ---------- */
export function Spinner({ label = 'Loading' }) {
  return <span className="spinner" role="progressbar" aria-label={label} />;
}

export function Skeleton({ lines = 3, className = '' }) {
  return (
    <div className={`skeleton ${className}`} aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="skeleton-line" style={{ width: `${90 - ((i * 17) % 40)}%` }} />
      ))}
    </div>
  );
}

export function LoadingBlock({ label = 'Loading…' }) {
  return (
    <div className="state" aria-busy="true">
      <Spinner label={label} />
      <p className="muted">{label}</p>
    </div>
  );
}

export function EmptyState({ icon = '🏏', title, children, action }) {
  return (
    <div className="state">
      <div className="state-icon" aria-hidden="true">{icon}</div>
      <h3 className="state-title">{title}</h3>
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ title = 'Something went wrong', error, onRetry }) {
  return (
    <div className="state state-error" role="alert">
      <div className="state-icon" aria-hidden="true">⚠️</div>
      <h3 className="state-title">{title}</h3>
      <p className="muted">{error?.message ?? 'Please try again.'}</p>
      {onRetry && (
        <button type="button" className="btn" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const fn = () => setMatches(mq.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, [query]);
  return matches;
}

export function Field({ label, error, hint, children }) {
  const id = useId();
  const describedBy = [error ? `${id}-err` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`field ${error ? 'field-invalid' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': Boolean(error) })}
      {hint && !error && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-err`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
