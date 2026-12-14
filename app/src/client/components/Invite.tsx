import { useEffect, useState } from "react";
import type { User } from "../../shared/types.ts";
import { api } from "../lib/api.ts";

/** Página do link de convite: a pessoa escolhe usuário e senha e já entra. */
export function Invite({ token, onJoined }: { token: string; onJoined: (u: User) => void }) {
  const [valid, setValid] = useState<boolean | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.invite(token).then(
      () => setValid(true),
      () => setValid(false),
    );
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user } = await api.acceptInvite(token, username.trim(), password);
      location.hash = "#/";
      onJoined(user);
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
        {valid === false ? (
          <>
            <p className="error">Esse convite não vale mais (já foi usado ou venceu). Peça um link novo para quem te convidou.</p>
            <a className="btn block" href="#/">
              Já tenho conta
            </a>
          </>
        ) : (
          <>
            <p className="muted">Você foi convidado! Escolha um nome de usuário e uma senha.</p>
            <label className="field">
              <span>Usuário</span>
              <input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="ex.: maria" />
            </label>
            <label className="field">
              <span>Senha (mín. 8 caracteres)</span>
              <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <button className="btn primary block" disabled={busy || valid !== true || username.trim().length < 2 || password.length < 8}>
              {busy ? "Criando…" : "Criar conta e entrar"}
            </button>
            {error && <p className="error">{error}</p>}
          </>
        )}
      </form>
    </div>
  );
}
