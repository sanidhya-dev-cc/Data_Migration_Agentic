import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { IconSparkle, IconLock, IconUser, IconAlert } from '../components/ui/Icons';
import './LoginPage.css';

const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Enter your username and password.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await login(username.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
      setSubmitting(false);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark">
            <IconSparkle size={20} />
          </span>
          <span className="brand-text">
            <span className="brand-name">Agentic Ops</span>
            <span className="brand-sub">Enterprise AI platform</span>
          </span>
        </div>

        <h1 className="login-title">Sign in</h1>
        <p className="login-subtitle">
          Use your platform credentials to access the workspace.
        </p>

        <form className="login-form" onSubmit={handleSubmit} noValidate>
          <label className="login-field">
            <span className="login-label">Username</span>
            <span className="login-input-wrap">
              <IconUser size={16} />
              <input
                type="text"
                autoComplete="username"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={submitting}
                placeholder="Enter username"
              />
            </span>
          </label>

          <label className="login-field">
            <span className="login-label">Password</span>
            <span className="login-input-wrap">
              <IconLock size={16} />
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
                placeholder="Enter password"
              />
            </span>
          </label>

          {error && (
            <div className="login-error" role="alert">
              <IconAlert size={15} />
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="login-submit" disabled={submitting}>
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
};

export default LoginPage;
