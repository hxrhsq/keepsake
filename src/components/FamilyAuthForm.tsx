import { useState } from 'react';
import {
  MIN_PASSWORD_LENGTH,
  requestPasswordReset,
  resendConfirmation,
  resetPassword,
  signIn,
  signUp,
  type Account,
  type ArchiveError,
} from '../services/familyArchive';

type Mode = 'sign-up' | 'sign-in' | 'forgot' | 'confirm';

interface FamilyAuthFormProps {
  initialMode?: 'sign-up' | 'sign-in';
  /** Someone signing up from an invite link, who has to find their way back to it. */
  isInvited?: boolean;
  onSignedIn: (account: Account) => void;
}

export function FamilyAuthForm({ initialMode = 'sign-in', isInvited = false, onSignedIn }: FamilyAuthFormProps) {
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
        const account = await signUp(name, email, password);
        if (account) onSignedIn(account);
        else switchMode('confirm');
      } else {
        onSignedIn(await signIn(email, password));
      }
    } catch (err) {
      if ((err as ArchiveError).code === 'EMAIL_NOT_VERIFIED') switchMode('confirm');
      else setError((err as Error).message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleResend = async () => {
    setIsBusy(true);
    setError(null);
    try {
      await resendConfirmation(email);
      setResetSent(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIsBusy(false);
    }
  };

  if (mode === 'confirm') {
    return (
      <div id="family-confirm-email" className="family-auth-form">
        <h2 className="family-form-title">Check your email</h2>
        <p className="family-quiet">
          If {email.trim()} is new here, we’ve sent it a link. Open it within an hour to confirm the address is
          yours. It keeps your stories safe if an address was mistyped.
        </p>
        {isInvited && (
          <p className="family-quiet">
            Open it in this browser and your invitation will be waiting. Anywhere else, open the invitation link
            again once you’ve confirmed.
          </p>
        )}
        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}
        {resetSent && (
          <p className="family-notice" role="status">
            Sent. One link a minute is the most we can send, so give it a moment.
          </p>
        )}
        <button type="button" className="btn-primary" onClick={() => switchMode('sign-in')}>
          I’ve confirmed it, sign me in
        </button>
        <button type="button" className="family-text-link" disabled={isBusy} onClick={handleResend}>
          Send the link again
        </button>
      </div>
    );
  }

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
            <p className="family-hint">At least {MIN_PASSWORD_LENGTH} characters. Keepsake is for adults (18+).</p>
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
