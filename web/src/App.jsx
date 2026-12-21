import { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth.jsx';
import { ToastProvider, AnnouncerProvider, LoadingBlock } from './components/ui.jsx';
import Home from './pages/Home.jsx';
import MatchPage from './pages/Match.jsx';
import AuthPage from './pages/Auth.jsx';
import NotFound from './pages/NotFound.jsx';

const Admin = lazy(() => import('./pages/Admin.jsx'));

function Logo() {
  return (
    <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
      <circle cx="16" cy="16" r="14" fill="#d7263d" />
      <path d="M7 9c4 3 4 11 0 14M25 9c-4 3-4 11 0 14" stroke="#fff" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeDasharray="2 2.2" />
    </svg>
  );
}

function Header() {
  const { user, logout, isAdmin } = useAuth();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  return (
    <header className="site-header">
      <div className="container header-inner">
        <Link to="/" className="brand" aria-label="Krikbuzz Live home">
          <Logo />
          <span>
            Krikbuzz <span className="accent">Live</span>
          </span>
        </Link>
        <nav aria-label="Main" className="header-nav">
          <NavLink to="/match/demo" className="nav-link">
            Live match
          </NavLink>
          {isAdmin && (
            <NavLink to="/admin" className="nav-link">
              Admin
            </NavLink>
          )}
          {user ? (
            <div className="user-menu">
              <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)}>
                <span className="avatar" aria-hidden="true">
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="hide-xs">{user.name}</span>
              </button>
              {open && (
                <div className="menu" role="menu">
                  <p className="menu-meta muted small">
                    {user.email}
                    <br />
                    Role: {user.role}
                  </p>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      logout();
                      setOpen(false);
                    }}
                  >
                    Log out
                  </button>
                </div>
              )}
            </div>
          ) : (
            <Link to={`/login?next=${encodeURIComponent(loc.pathname)}`} className="btn btn-primary btn-sm">
              Log in
            </Link>
          )}
        </nav>
      </div>
    </header>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <AnnouncerProvider>
            <a href="#main" className="skip-link">
              Skip to main content
            </a>
            <Header />
            <Suspense fallback={<LoadingBlock />}>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/match/:id" element={<MatchPage />} />
                <Route path="/login" element={<AuthPage mode="login" />} />
                <Route path="/signup" element={<AuthPage mode="signup" />} />
                <Route path="/admin" element={<Admin />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </AnnouncerProvider>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
