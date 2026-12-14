import { useCallback, useEffect, useMemo, useState } from "react";
import type { Song, User, WorkerStatus } from "../../shared/types.ts";
import { api } from "../lib/api.ts";
import { displayStatus, fmtTime, hue, timeAgo } from "../lib/labels.ts";
import { useToast } from "./Toast.tsx";
import { UploadDialog } from "./UploadDialog.tsx";

type Filter = "all" | "mine";

export function Library({ user, worker }: { user: User; worker: WorkerStatus | null }) {
  const toast = useToast();
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);

  const refresh = useCallback(() => {
    api.listSongs().then(setSongs, (e: Error) => toast(e.message, "error"));
  }, [toast]);

  const hasPending = songs?.some((s) => s.status === "queued" || s.status === "processing") ?? false;
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, hasPending ? 4000 : 30000);
    return () => clearInterval(t);
  }, [refresh, hasPending]);

  // Arrastar um MP3 em qualquer lugar da página abre o envio.
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      depth++;
      setDragging(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) setPendingFile(f);
    };
    addEventListener("dragenter", enter);
    addEventListener("dragleave", leave);
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragenter", enter);
      removeEventListener("dragleave", leave);
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
    };
  }, []);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (songs ?? []).filter(
      (s) =>
        (filter === "all" || s.requested_by === user.username) &&
        (!q || s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q)),
    );
  }, [songs, query, filter, user.username]);

  const pending = visible
    .filter((s) => s.status !== "done")
    .sort((a, b) => (a.queue_position ?? 0) - (b.queue_position ?? 0));
  const ready = visible.filter((s) => s.status === "done");

  return (
    <>
      <section className="hero">
        <div>
          <h1>O que vamos cantar hoje?</h1>
          <p className="muted">
            Envie um MP3: a voz é removida na GPU do PC e a letra aparece sincronizada.
          </p>
        </div>
        <label className="btn primary big">
          + Pedir música
          <input
            type="file"
            accept="audio/mpeg,.mp3"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setPendingFile(f);
              e.target.value = "";
            }}
          />
        </label>
      </section>

      {worker && !worker.online && (
        <div className="banner banner-off">
          <strong>O PC que separa as faixas está desligado.</strong> Pode pedir músicas normalmente: elas ficam na fila e são
          processadas quando ele ligar (visto por último {timeAgo(worker.last_seen)}).
        </div>
      )}

      <div className="toolbar">
        <input className="search" placeholder="Buscar música ou artista…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="segmented">
          <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>
            Todas
          </button>
          <button className={filter === "mine" ? "on" : ""} onClick={() => setFilter("mine")}>
            Meus pedidos
          </button>
        </div>
      </div>

      {pending.length > 0 && (
        <section>
          <h2 className="section-title">Fila</h2>
          <div className="queue">
            {pending.map((s) => (
              <QueueItem key={s.id} song={s} worker={worker} user={user} onChange={refresh} />
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="section-title">
          Prontas para cantar <span className="count">{ready.length}</span>
        </h2>
        {songs === null ? (
          <div className="grid">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="card skeleton" />
            ))}
          </div>
        ) : ready.length === 0 ? (
          <div className="empty">
            <div className="empty-icon">🎤</div>
            <p>{query ? "Nada encontrado." : "Nenhuma música pronta ainda. Arraste um MP3 para esta página para começar."}</p>
          </div>
        ) : (
          <div className="grid">
            {ready.map((s) => (
              <SongCard key={s.id} song={s} user={user} onChange={refresh} />
            ))}
          </div>
        )}
      </section>

      {dragging && (
        <div className="drop-overlay">
          <div>Solte o MP3 para pedir a música</div>
        </div>
      )}

      {pendingFile && (
        <UploadDialog
          file={pendingFile}
          onClose={() => setPendingFile(null)}
          onUploaded={() => {
            setPendingFile(null);
            refresh();
            toast(worker?.online ? "Música na fila. Já já fica pronta." : "Pedido guardado. A separação começa quando o PC ligar.");
          }}
        />
      )}
    </>
  );
}

export function Cover({ song, size = "md" }: { song: Song; size?: "sm" | "md" }) {
  const h = hue(song.title + song.artist);
  const url = api.coverUrl(song);
  if (url) return <img className={`cover cover-${size} cover-img`} src={url} alt={song.album ?? song.title} loading="lazy" />;
  return (
    <div
      className={`cover cover-${size}`}
      style={{ background: `linear-gradient(135deg, hsl(${h} 80% 55%), hsl(${(h + 60) % 360} 70% 35%))` }}
    >
      <span>{(song.title[0] ?? "♪").toUpperCase()}</span>
    </div>
  );
}

function canManage(song: Song, user: User) {
  return user.role === "admin" || song.requested_by === user.username;
}

function SongCard({ song, user, onChange }: { song: Song; user: User; onChange: () => void }) {
  const toast = useToast();
  const act = (p: Promise<unknown>, ok?: string) =>
    p.then(
      () => {
        if (ok) toast(ok);
        onChange();
      },
      (e: Error) => toast(e.message, "error"),
    );

  return (
    <article className="card">
      <a href={`#/musica/${song.id}`} className="card-link">
        <Cover song={song} />
        <div className="card-play">▶</div>
      </a>
      <div className="card-body">
        <a href={`#/musica/${song.id}`} className="card-title" title={song.title}>
          {song.title}
        </a>
        <div className="muted small ellipsis">{song.artist || "Artista desconhecido"}</div>
        <div className="muted small ellipsis album-line" title={song.album ?? undefined}>
          {song.album ? `${song.album}${song.year ? ` · ${song.year}` : ""}` : "\u00a0"}
        </div>
        <div className="card-meta">
          <span className={`badge ${song.mode === "full" ? "badge-full" : ""}`}>{song.mode === "full" ? "6 faixas" : "sem voz"}</span>
          <span className="muted small">{fmtTime(song.duration)}</span>
        </div>
      </div>
      <details className="card-menu">
        <summary aria-label="Mais opções">⋯</summary>
        <div className="menu">
          {song.mode === "karaoke" && (
            <button onClick={() => act(api.reprocess(song.id, "full"), "Pedido de demux completo na fila.")}>Separar todos os instrumentos</button>
          )}
          {canManage(song, user) && (
            <>
              <button onClick={() => act(api.refreshAlbum(song.id), "Buscando capa e álbum de novo…")}>Buscar capa e álbum de novo</button>
              <button
                onClick={() => {
                  const title = prompt("Título", song.title);
                  if (title === null) return;
                  const artist = prompt("Artista", song.artist);
                  if (artist === null) return;
                  act(api.updateSong(song.id, { title, artist }));
                }}
              >
                Editar título/artista
              </button>
              <button className="danger" onClick={() => confirm(`Apagar "${song.title}"?`) && act(api.remove(song.id))}>
                Apagar
              </button>
            </>
          )}
          <div className="menu-note">Pedida por {song.requested_by ?? "—"}</div>
        </div>
      </details>
    </article>
  );
}

function QueueItem({ song, worker, user, onChange }: { song: Song; worker: WorkerStatus | null; user: User; onChange: () => void }) {
  const toast = useToast();
  const st = displayStatus(song, worker);
  return (
    <div className={`queue-item tone-${st.tone}`}>
      <Cover song={song} size="sm" />
      <div className="grow">
        <div className="ellipsis">
          <strong>{song.title}</strong>
          {song.artist && <span className="muted"> · {song.artist}</span>}
        </div>
        <div className="muted small ellipsis">
          {st.detail ?? `${song.mode === "full" ? "Demux completo" : "Sem voz"} · pedida por ${song.requested_by ?? "—"}`}
        </div>
        {st.tone === "busy" && <div className="progress indeterminate" />}
      </div>
      <span className={`status-pill tone-${st.tone}`}>{st.label}</span>
      {song.status === "error" && (
        <button className="btn ghost" onClick={() => api.reprocess(song.id, song.mode).then(onChange, (e: Error) => toast(e.message, "error"))}>
          Tentar de novo
        </button>
      )}
      {canManage(song, user) && song.status !== "processing" && (
        <button
          className="btn ghost danger icon"
          title="Cancelar pedido"
          onClick={() => confirm(`Cancelar "${song.title}"?`) && api.remove(song.id).then(onChange, (e: Error) => toast(e.message, "error"))}
        >
          ✕
        </button>
      )}
    </div>
  );
}
