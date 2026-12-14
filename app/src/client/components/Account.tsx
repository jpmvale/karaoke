import { useState } from "react";
import type { User } from "../../shared/types.ts";
import { api } from "../lib/api.ts";
import { useToast } from "./Toast.tsx";

/** Trocar senha. Com forced, é a tela obrigatória de quem entrou com senha temporária. */
export function Account({ user, forced, onChanged, onLogout }: { user: User; forced?: boolean; onChanged?: (u: User) => void; onLogout?: () => void }) {
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (next !== confirm) {
      toast("As duas senhas novas não são iguais.", "error");
      return;
    }
    setBusy(true);
    try {
      const r = await api.changePassword(current, next);
      toast("Senha alterada.");
      setCurrent("");
      setNext("");
      setConfirm("");
      onChanged?.(r.user);
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  const form = (
    <form className="panel form" onSubmit={submit}>
      <h2>{forced ? "Escolha a sua senha" : "Trocar senha"}</h2>
      <label className="field">
        <span>{forced ? "Senha que você recebeu" : "Senha atual"}</span>
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      <label className="field">
        <span>Nova senha (mín. 8 caracteres)</span>
        <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
      </label>
      <label className="field">
        <span>Repita a nova senha</span>
        <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </label>
      <button className="btn primary" disabled={busy || !current || next.length < 8 || !confirm}>
        Salvar
      </button>
    </form>
  );

  if (forced) {
    return (
      <div className="login-page">
        <div className="login-glow" />
        <div className="login-card wide">
          <div className="brand big">
            <span className="brand-mark">♪</span> Karaokê
          </div>
          <p className="muted">
            Olá, <strong>{user.username}</strong>! A senha que você recebeu é temporária. Escolha uma senha sua para continuar.
          </p>
          {form}
          <button className="btn ghost" onClick={() => api.logout().then(onLogout)}>
            Sair
          </button>
        </div>
      </div>
    );
  }

  return (
    <section className="narrow">
      <h1>Minha conta</h1>
      <p className="muted">
        Conectado como <strong>{user.username}</strong>
        {user.role === "admin" && " (admin)"}.
      </p>
      {form}
    </section>
  );
}
