import { useEffect, useState } from "react";
import type { Role, User } from "../../shared/types.ts";
import { api, randomPassword, type Invite } from "../lib/api.ts";
import { timeAgo } from "../lib/labels.ts";
import { useToast } from "./Toast.tsx";

export function Users({ me }: { me: User }) {
  const toast = useToast();
  const [list, setList] = useState<User[]>([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState(randomPassword);
  const [role, setRole] = useState<Role>("user");
  const [created, setCreated] = useState<{ username: string; password: string } | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [inviteRole, setInviteRole] = useState<Role>("user");

  const refresh = () => {
    api.listUsers().then(setList, (e: Error) => toast(e.message, "error"));
    api.invites().then(setInvites, () => {});
  };
  const inviteUrl = (t: string) => `${location.origin}/#/convite/${t}`;
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast("Copiado."), () => prompt("Copie:", text));

  async function newInvite() {
    try {
      const inv = await api.createInvite(inviteRole, 7);
      refresh();
      copy(`Entre no karaokê pelo link (vale 7 dias, uma pessoa): ${inviteUrl(inv.token)}`);
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }
  useEffect(() => {
    refresh();
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    try {
      const u = await api.createUser(username, password, role);
      setCreated({ username: u.username, password });
      setUsername("");
      setPassword(randomPassword());
      setRole("user");
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  async function reset(u: User) {
    const pw = randomPassword();
    if (!confirm(`Gerar uma nova senha para ${u.username}?`)) return;
    try {
      await api.resetPassword(u.id, pw);
      setCreated({ username: u.username, password: pw });
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  async function remove(u: User) {
    if (!confirm(`Apagar a conta de ${u.username}? As músicas que essa pessoa pediu continuam na biblioteca.`)) return;
    try {
      await api.deleteUser(u.id);
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  return (
    <section className="narrow">
      <h1>Usuários</h1>
      <p className="muted">
        Só quem tem conta entra no site. Mande um link de convite (a pessoa escolhe usuário e senha) ou crie a conta você mesmo: a senha gerada é
        temporária e a pessoa troca no primeiro acesso.
      </p>

      <div className="panel form">
        <h2>Convite por link</h2>
        <div className="row">
          <label className="field narrow-field">
            <span>Papel</span>
            <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)}>
              <option value="user">Usuário</option>
              <option value="admin">Admin</option>
            </select>
          </label>
          <button className="btn primary" type="button" onClick={newInvite}>
            Gerar link e copiar
          </button>
        </div>
        {invites.length > 0 && (
          <div className="table">
            {invites.slice(0, 8).map((i) => {
              const expired = Date.parse(i.expires_at) < Date.now();
              return (
                <div key={i.token} className="table-row">
                  <div className="grow">
                    <code className="small ellipsis block">…{i.token.slice(-8)}</code>
                    <div className="muted small">
                      {i.used_by ? `usado por ${i.used_by} ${timeAgo(i.used_at)}` : expired ? "vencido" : `vale até ${new Date(i.expires_at).toLocaleDateString("pt-BR")}`}
                      {i.role === "admin" && " · admin"}
                    </div>
                  </div>
                  {!i.used_by && !expired && (
                    <button className="btn ghost" type="button" onClick={() => copy(inviteUrl(i.token))}>
                      Copiar link
                    </button>
                  )}
                  <button className="btn ghost icon" type="button" title="Apagar convite" onClick={() => api.deleteInvite(i.token).then(refresh)}>
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {created && (
        <div className="panel credentials">
          <div>
            <div className="muted small">Envie para a pessoa:</div>
            <code>
              {location.origin} · usuário <b>{created.username}</b> · senha <b>{created.password}</b>
            </code>
          </div>
          <div className="row">
            <button
              className="btn"
              onClick={() =>
                navigator.clipboard
                  .writeText(`Karaokê: ${location.origin}\nUsuário: ${created.username}\nSenha temporária: ${created.password} (você escolhe a sua no primeiro acesso)`)
                  .then(() => toast("Copiado."))
              }
            >
              Copiar
            </button>
            <button className="btn ghost" onClick={() => setCreated(null)}>
              Fechar
            </button>
          </div>
        </div>
      )}

      <form className="panel form inline-form" onSubmit={create}>
        <label className="field">
          <span>Usuário</span>
          <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="ex.: maria" />
        </label>
        <label className="field">
          <span>Senha</span>
          <div className="input-with-btn">
            <input value={password} onChange={(e) => setPassword(e.target.value)} />
            <button type="button" className="btn ghost" title="Gerar outra" onClick={() => setPassword(randomPassword())}>
              ↻
            </button>
          </div>
        </label>
        <label className="field narrow-field">
          <span>Papel</span>
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="user">Usuário</option>
            <option value="admin">Admin</option>
          </select>
        </label>
        <button className="btn primary" disabled={username.trim().length < 2 || password.length < 8}>
          Criar conta
        </button>
      </form>

      <div className="panel table">
        {list.map((u) => (
          <div key={u.id} className="table-row">
            <span className="avatar">{u.username.slice(0, 1).toUpperCase()}</span>
            <div className="grow">
              <strong>{u.username}</strong> {u.role === "admin" && <span className="badge">admin</span>}{" "}
              {u.must_change_password && <span className="badge">senha temporária</span>}
              <div className="muted small">desde {new Date(u.created_at).toLocaleDateString("pt-BR")}</div>
            </div>
            <button className="btn ghost" onClick={() => reset(u)}>
              Nova senha
            </button>
            {u.id !== me.id && (
              <button className="btn ghost danger" onClick={() => remove(u)}>
                Apagar
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
