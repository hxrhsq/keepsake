import { useState } from 'react';
import {
  MIN_PASSWORD_LENGTH,
  requestPasswordReset,
  resetPassword,
  signIn,
  signUp,
  type Account,
} from '../services/familyArchive';

type Mode = 'sign-up' | 'sign-in' | 'forgot';

interface FamilyAuthFormProps {
  initialMode?: Mode;
  onSignedIn: (account: Account) => void;
}

export function FamilyAuthForm({ initialMode = 'sign-in', onSignedIn }: FamilyAuthFormProps) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetSent, setResetSent] = useState(false);

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
    setResetSent(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      if (mode === 'forgot') {
        await requestPasswordReset(email);
        setResetSent(true);
      } else if (mode === 'sign-up') {
        onSignedIn(await signUp(name, email, password));
      } else {
        onSignedIn(await signIn(email, password));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <form id="family-auth-form" className="family-auth-form" onSubmit={handleSubmit}>
      <h2 className="family-form-title">
        {mode === 'sign-up' ? 'Create your account' : mode === 'sign-in' ? 'Sign in' : 'Reset your password'}
      </h2>

      {mode === 'sign-up' && (
        <div>
          <label htmlFor="family-name" className="field-label">
            Your name
          </label>
          <input
            id="family-name"
            className="text-input"
            autoComplete="name"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <p className="family-hint">Shown on the stories you keep and share.</p>
        </div>
      )}

      <div>
        <label htmlFor="family-email" className="field-label">
          Email
        </label>
        <input
          id="family-email"
          type="email"
          className="text-input"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
      </div>

      {mode !== 'forgot' && (
        <div>
          <label htmlFor="family-password" className="field-label">
            Password
          </label>
          <input
            id="family-password"
            type="password"
            className="text-input"
            autoComplete={mode === 'sign-up' ? 'new-password' : 'current-password'}
            minLength={mode === 'sign-up' ? MIN_PASSWORD_LENGTH : undefined}
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {mode === 'sign-up' && (
            <p className="family-hint">At least {MIN_PASSWORD_LENGTH} characters.</p>
          )}
        </div>
      )}

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {resetSent && (
        <p className="family-notice" role="status">
          If that address has an account, a reset link is on its way.
        </p>
      )}

      <button id="family-auth-submit" type="submit" className="btn-primary" disabled={isBusy}>
        {isBusy
          ? 'One moment…'
          : mode === 'sign-up'
            ? 'Create account'
            : mode === 'sign-in'
              ? 'Sign in'
              : 'Email me a reset link'}
      </button>

      <div className="family-auth-switch">
        {mode === 'sign-in' ? (
          <>
            <button type="button" className="family-text-link" onClick={() => switchMode('sign-up')}>
              Create an account
            </button>
            <button type="button" className="family-text-link" onClick={() => switchMode('forgot')}>
              Forgot your password?
            </button>
          </>
        ) : (
          <button type="button" className="family-text-link" onClick={() => switchMode('sign-in')}>
            {mode === 'sign-up' ? 'I already have an account' : 'Back to sign in'}
          </button>
        )}
      </div>
    </form>
  );
}

export function FamilyResetForm({ token, onDone }: { token: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsBusy(true);
    setError(null);
    try {
      await resetPassword(token, password);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setIsBusy(false);
    }
  };

  return (
    <form id="family-reset-form" className="family-auth-form" onSubmit={handleSubmit}>
      <h2 className="family-form-title">Choose a new password</h2>
      <div>
        <label htmlFor="family-new-password" className="field-label">
          New password
        </label>
        <input
          id="family-new-password"
          type="password"
          className="text-input"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <p className="family-hint">At least {MIN_PASSWORD_LENGTH} characters.</p>
      </div>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <button type="submit" className="btn-primary" disabled={isBusy}>
        {isBusy ? 'One moment…' : 'Save password'}
      </button>
    </form>
  );
}
