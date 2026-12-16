import type { User, WorkerStatus } from "../../shared/types.ts";
import type { Route } from "../hooks/useRoute.ts";
import { api } from "../lib/api.ts";
import { timeAgo } from "../lib/labels.ts";

export function Header({ user, worker, route, onLogout }: { user: User; worker: WorkerStatus | null; route: Route; onLogout: () => void }) {
  const isAdmin = user.role === "admin";
  return (
    <header className="topbar">
      <a href="#/" className="brand">
        <span className="brand-mark">♪</span> <span className="hide-sm">Karaokê</span>
      </a>
      <nav className="nav">
        <a href="#/" className={route.name === "library" ? "active" : ""}>
          Músicas
        </a>
        <a href="#/festa" className={route.name === "party" ? "active" : ""}>
          Festa
        </a>
        <a href="#/desejos" className={route.name === "wishes" ? "active" : ""}>
          Pedidos
        </a>
        {isAdmin && (
          <a href="#/painel" className={`hide-sm ${route.name === "admin" || route.name === "users" ? "active" : ""}`}>
            Admin
          </a>
        )}
      </nav>
      <div className="topbar-right">
        <PcStatus worker={worker} />
        {user.guest ? (
          <details className="user-menu">
            <summary>
              <span className="avatar">♪</span>
              <span className="hide-sm">Visitante</span>
            </summary>
            <div className="menu">
              <a href="#/tv">📺 Modo TV</a>
              <a href="#/controle">📱 Controle remoto</a>
              <a href="#/entrar">🔑 Entrar com conta</a>
            </div>
          </details>
        ) : (
          <details className="user-menu">
            <summary>
              <span className="avatar">{user.username.slice(0, 1).toUpperCase()}</span>
              <span className="hide-sm">{user.username}</span>
            </summary>
            <div className="menu">
              <a href="#/tv">📺 Modo TV</a>
              <a href="#/controle">📱 Controle remoto</a>
              {isAdmin && <a href="#/painel">⚙️ Painel do admin</a>}
              {isAdmin && <a href="#/usuarios">👥 Usuários e convites</a>}
              <a href="#/conta">🔑 Trocar senha</a>
              <button onClick={() => api.logout().then(onLogout)}>Sair</button>
            </div>
          </details>
        )}
      </div>
    </header>
  );
}

export function PcStatus({ worker }: { worker: WorkerStatus | null }) {
  if (!worker) return <span className="pc-status pc-unknown">…</span>;
  const online = worker.workers.filter((w) => w.online);
  if (worker.online) {
    const busy = online.filter((w) => w.current_song_id).length;
    const label = online.length > 1 ? `${online.length} PCs · ${busy} separando` : busy ? "PC separando" : "PC ligado";
    return (
      <span className="pc-status pc-on" title={online.map((w) => `${w.id}: ${w.gpu ?? "CPU"}`).join("\n")}>
        <span className="dot" /> <span className="pc-label">{label}</span>
      </span>
    );
  }
  return (
    <span className="pc-status pc-off" title={`Visto por último ${timeAgo(worker.last_seen)}`}>
      <span className="dot" /> <span className="pc-label">PC desligado</span>
    </span>
  );
}
