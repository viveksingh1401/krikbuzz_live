import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, session, onUnauthorized } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => session.user);

  const logout = useCallback(() => {
    session.clear();
    setUser(null);
  }, []);

  useEffect(() => onUnauthorized(logout), [logout]);

  // Re-validate a stored session once on load (expired tokens, deleted accounts, role changes).
  useEffect(() => {
    if (!session.token) return;
    api('/auth/me')
      .then(({ user: fresh }) => {
        session.set({ token: session.token, user: fresh });
        setUser(fresh);
      })
      .catch(() => {});
  }, []);

  const login = useCallback(async (email, password) => {
    const res = await api('/auth/login', { method: 'POST', body: { email, password }, auth: false });
    session.set(res);
    setUser(res.user);
    return res.user;
  }, []);

  const signup = useCallback(async (name, email, password) => {
    const res = await api('/auth/signup', { method: 'POST', body: { name, email, password }, auth: false });
    session.set(res);
    setUser(res.user);
    return res.user;
  }, []);

  const value = useMemo(() => ({ user, login, signup, logout, isAdmin: user?.role === 'admin' }), [user, login, signup, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
