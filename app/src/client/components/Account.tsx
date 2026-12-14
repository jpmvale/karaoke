import { useState } from "react";
import type { User } from "../../shared/types.ts";
import { api } from "../lib/api.ts";
import { useToast } from "./Toast.tsx";

export function Account({ user }: { user: User }) {
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.changePassword(current, next);
      toast("Senha alterada.");
      setCurrent("");
      setNext("");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="narrow">
      <h1>Minha conta</h1>
      <p className="muted">
        Conectado como <strong>{user.username}</strong>
        {user.role === "admin" && " (admin)"}.
      </p>
      <form className="panel form" onSubmit={submit}>
        <h2>Trocar senha</h2>
        <label className="field">
          <span>Senha atual</span>
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label className="field">
          <span>Nova senha (mín. 8 caracteres)</span>
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <button className="btn primary" disabled={busy || !current || next.length < 8}>
          Salvar
        </button>
      </form>
    </section>
  );
}
