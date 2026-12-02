// L'écran de connexion : le mot de passe de Hive, ou, la première fois, le choix du mot de passe avec le code écrit dans
// les journaux du serveur (src/core/auth.ts).
import { useState, type FormEvent } from 'react';
import { api, type AuthState } from '../api';
import { ErrorBox, Logo } from '../lib';

export function LoginPage({ state, onConnected }: { state: AuthState; onConnected: () => void }) {
  const first = !state.motDePasseDefini;
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (first && password !== confirm) return setError('Les deux mots de passe ne sont pas identiques.');
    setBusy(true);
    setError(undefined);
    try {
      await (first ? api.firstLogin(code, password) : api.login(password));
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <main className="login-screen hex-field">
      <form className="panel login-card" onSubmit={submit}>
        <div className="brand login-brand">
          <Logo size={34} />
          <span>Hive</span>
        </div>
        <h1>{first ? 'Choisis ton mot de passe' : 'Connexion'}</h1>
        {first && (
          <p className="muted small">
            Première connexion : le code est écrit dans les journaux du serveur, et change à chaque redémarrage.
          </p>
        )}
        {/* Pour les gestionnaires de mots de passe : un identifiant fixe, à côté du mot de passe. */}
        <input type="text" name="username" autoComplete="username" value="hive" readOnly hidden />
        {first && (
          <label className="field">
            <span>Code de première connexion</span>
            <input
              className="mono"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="XXXX-XXXX-XXXX"
              autoComplete="one-time-code"
              spellCheck={false}
              required
              autoFocus
            />
          </label>
        )}
        <label className="field">
          <span>{first ? 'Mot de passe (12 caractères au moins)' : 'Mot de passe'}</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={first ? 'new-password' : 'current-password'}
            minLength={first ? 12 : undefined}
            required
            autoFocus={!first}
          />
        </label>
        {first && (
          <label className="field">
            <span>Encore une fois</span>
            <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
          </label>
        )}
        <ErrorBox message={error} />
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Un instant…' : first ? 'Choisir ce mot de passe' : 'Se connecter'}
        </button>
      </form>
    </main>
  );
}
