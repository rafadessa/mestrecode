import { useState, type FormEvent } from 'react';
import { login } from '../api';

export function Login({ onSuccess }: { onSuccess: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError('');
    try {
      await login(password);
      setPassword('');
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha no login.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form className="login-card" onSubmit={(e) => void submit(e)}>
        <img src="/icons/icon-192.png" alt="" className="login-icon" />
        <h1>MestreCode</h1>
        <p className="muted">O Gemini escreve, outro modelo Gemini revisa e o GitHub grava.</p>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Senha de acesso"
          autoComplete="current-password"
          autoFocus
        />
        {error && <div className="alert error">{error}</div>}
        <button type="submit" className="primary" disabled={busy || !password}>
          {busy ? 'Entrando...' : 'Entrar'}
        </button>
      </form>
    </div>
  );
}
