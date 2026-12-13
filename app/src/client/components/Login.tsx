import { useState } from "react";
import { api } from "../lib/api";

export function Login({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(password);
      onLogin();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card login" onSubmit={submit}>
      <h2>Entrar</h2>
      <input type="password" placeholder="Senha" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
      <button disabled={busy || !password}>{busy ? "Entrando…" : "Entrar"}</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
