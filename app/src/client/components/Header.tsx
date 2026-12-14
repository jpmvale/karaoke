import type { User, WorkerStatus } from "../../shared/types.ts";
import type { Route } from "../hooks/useRoute.ts";
import { api } from "../lib/api.ts";
import { timeAgo } from "../lib/labels.ts";

export function Header({ user, worker, route, onLogout }: { user: User; worker: WorkerStatus | null; route: Route; onLogout: () => void }) {
  return (
    <header className="topbar">
      <a href="#/" className="brand">
        <span className="brand-mark">♪</span> <span className="hide-sm">Karaokê</span>
      </a>
      <nav className="nav">
        <a href="#/" className={route.name === "library" ? "active" : ""}>
          Músicas
        </a>
        {user.role === "admin" && (
          <a href="#/usuarios" className={route.name === "users" ? "active" : ""}>
            Usuários
          </a>
        )}
      </nav>
      <div className="topbar-right">
        <PcStatus worker={worker} />
        <details className="user-menu">
          <summary>
            <span className="avatar">{user.username.slice(0, 1).toUpperCase()}</span>
            <span className="hide-sm">{user.username}</span>
          </summary>
          <div className="menu">
            <a href="#/conta">Trocar senha</a>
            <button onClick={() => api.logout().then(onLogout)}>Sair</button>
          </div>
        </details>
      </div>
    </header>
  );
}

export function PcStatus({ worker }: { worker: WorkerStatus | null }) {
  if (!worker) return <span className="pc-status pc-unknown">…</span>;
  if (worker.online) {
    return (
      <span className="pc-status pc-on" title={worker.gpu ?? undefined}>
        <span className="dot" /> <span className="pc-label">{worker.current_song_id ? "PC separando" : "PC ligado"}</span>
      </span>
    );
  }
  return (
    <span className="pc-status pc-off" title={`Visto por último ${timeAgo(worker.last_seen)}`}>
      <span className="dot" /> <span className="pc-label">PC desligado</span>
    </span>
  );
}
