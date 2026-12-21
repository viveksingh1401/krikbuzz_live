import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { Field } from '../components/ui.jsx';

export default function AuthPage({ mode }) {
  const isSignup = mode === 'signup';
  const { login, signup } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const next = params.get('next') || '/match/demo';
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const validate = () => {
    const e = {};
    if (isSignup && !form.name.trim()) e.name = 'Enter a display name';
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) e.email = 'Enter a valid email address';
    if (isSignup ? form.password.length < 8 : !form.password) e.password = isSignup ? 'Use at least 8 characters' : 'Enter your password';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const submit = async (ev) => {
    ev.preventDefault();
    setFormError(null);
    if (!validate()) return;
    setBusy(true);
    try {
      if (isSignup) await signup(form.name.trim(), form.email.trim(), form.password);
      else await login(form.email.trim(), form.password);
      nav(next.startsWith('/') ? next : '/', { replace: true });
    } catch (err) {
      if (err.data?.fields) setErrors(err.data.fields);
      setFormError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main id="main" className="container auth">
      <div className="card auth-card">
        <h1 className="h-page">{isSignup ? 'Create your account' : 'Welcome back'}</h1>
        <p className="muted">{isSignup ? 'Predict overs, climb the leaderboard and join the chat.' : 'Log in to predict, chat and track your points.'}</p>
        <form onSubmit={submit} noValidate>
          {isSignup && (
            <Field label="Display name" error={errors.name} hint="Shown on the leaderboard and in chat">
              {(p) => <input {...p} className="input" autoComplete="nickname" maxLength={40} value={form.name} onChange={set('name')} />}
            </Field>
          )}
          <Field label="Email" error={errors.email}>
            {(p) => <input {...p} className="input" type="email" autoComplete="email" inputMode="email" value={form.email} onChange={set('email')} />}
          </Field>
          <Field label="Password" error={errors.password} hint={isSignup ? 'At least 8 characters' : undefined}>
            {(p) => <input {...p} className="input" type="password" autoComplete={isSignup ? 'new-password' : 'current-password'} value={form.password} onChange={set('password')} />}
          </Field>
          {formError && (
            <p className="field-error form-error" role="alert">
              {formError}
            </p>
          )}
          <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={busy}>
            {busy ? 'Please wait…' : isSignup ? 'Create account' : 'Log in'}
          </button>
        </form>
        <p className="center small">
          {isSignup ? (
            <>
              Already have an account? <Link to={`/login?next=${encodeURIComponent(next)}`}>Log in</Link>
            </>
          ) : (
            <>
              New here? <Link to={`/signup?next=${encodeURIComponent(next)}`}>Create an account</Link>
            </>
          )}
        </p>
      </div>
    </main>
  );
}
