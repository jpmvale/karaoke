import { useState } from "react";
import type { User } from "../../shared/types.ts";
import { api } from "../lib/api.ts";

export function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onLogin((await api.login(username, password)).user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-glow" />
      <form className="login-card" onSubmit={submit}>
        <div className="brand big">
          <span className="brand-mark">♪</span> Karaokê
        </div>
        <p className="muted">O site é aberto a todos. Entre só se o admin criou uma conta para você.</p>
        <label className="field">
          <span>Usuário</span>
          <input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label className="field">
          <span>Senha</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <button className="btn primary block" disabled={busy || !username || !password}>
          {busy ? "Entrando…" : "Entrar"}
        </button>
        {error && <p className="error">{error}</p>}
        <a href="#/" className="btn ghost block">
          Voltar sem entrar
        </a>
      </form>
    </div>
  );
}
