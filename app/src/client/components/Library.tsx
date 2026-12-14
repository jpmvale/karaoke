import { useCallback, useEffect, useMemo, useState } from "react";
import type { Song, User, WorkerStatus } from "../../shared/types.ts";
import { api, type Play, type Playlist } from "../lib/api.ts";
import { displayStatus, fmtTime, timeAgo } from "../lib/labels.ts";
import { Cover } from "./Cover.tsx";
import { canManage, SongSheet } from "./SongSheet.tsx";
import { useToast } from "./Toast.tsx";
import { UploadDialog, type UploadSource } from "./UploadDialog.tsx";

type Filter = "all" | "favorites" | "mine";
type Sort = "recent" | "title" | "artist" | "album" | "year" | "plays";
type ModeFilter = "any" | "karaoke" | "full";

const SORT_LABEL: Record<Sort, string> = {
  recent: "Mais recentes",
  title: "Título",
  artist: "Artista",
  album: "Álbum",
  year: "Ano",
  plays: "Mais cantadas",
};

const PREFS_KEY = "karaoke:library";
const loadPrefs = (): { sort: Sort; mode: ModeFilter } => {
  try {
    return { sort: "recent", mode: "any", ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") };
  } catch {
    return { sort: "recent", mode: "any" };
  }
};

const collator = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });

export function Library({ user, worker }: { user: User; worker: WorkerStatus | null }) {
  const toast = useToast();
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [history, setHistory] = useState<Play[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>(() => loadPrefs().sort);
  const [mode, setMode] = useState<ModeFilter>(() => loadPrefs().mode);
  const [playlistId, setPlaylistId] = useState<string>("");
  const [upload, setUpload] = useState<UploadSource | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sheet, setSheet] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.listSongs().then(setSongs, (e: Error) => toast(e.message, "error"));
    api.playlists().then(setPlaylists, () => {});
    api.history(12).then(setHistory, () => {});
  }, [toast]);

  useEffect(() => localStorage.setItem(PREFS_KEY, JSON.stringify({ sort, mode })), [sort, mode]);

  const hasPending = songs?.some((s) => s.status === "queued" || s.status === "processing") ?? false;
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, hasPending ? 4000 : 30000);
    return () => clearInterval(t);
  }, [refresh, hasPending]);

  // Arrastar um arquivo de áudio em qualquer lugar da página abre o envio.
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
      if (f) setUpload({ kind: "file", file: f });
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

  const playlist = playlists.find((p) => p.id === playlistId) ?? null;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (songs ?? []).filter(
      (s) =>
        (filter === "all" || (filter === "mine" ? s.requested_by_id === user.id : s.favorite)) &&
        (mode === "any" || s.mode === mode) &&
        (!playlist || playlist.song_ids.includes(s.id)) &&
        (!q || s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q) || (s.album ?? "").toLowerCase().includes(q)),
    );
  }, [songs, query, filter, mode, playlist, user.id]);

  const pending = visible
    .filter((s) => s.status !== "done")
    .sort((a, b) => (a.status === "processing" ? -1 : 0) - (b.status === "processing" ? -1 : 0) || (a.queue_position ?? 999) - (b.queue_position ?? 999));

  const ready = useMemo(() => {
    const list = visible.filter((s) => s.status === "done");
    if (playlist) return list.sort((a, b) => playlist.song_ids.indexOf(a.id) - playlist.song_ids.indexOf(b.id));
    const by: Record<Sort, (a: Song, b: Song) => number> = {
      recent: (a, b) => b.created_at.localeCompare(a.created_at),
      title: (a, b) => collator.compare(a.title, b.title),
      artist: (a, b) => collator.compare(a.artist || "~", b.artist || "~") || collator.compare(a.title, b.title),
      album: (a, b) => collator.compare(a.album || "~", b.album || "~") || collator.compare(a.title, b.title),
      year: (a, b) => (b.year ?? 0) - (a.year ?? 0) || collator.compare(a.title, b.title),
      plays: (a, b) => b.plays - a.plays || (b.last_played ?? "").localeCompare(a.last_played ?? ""),
    };
    return list.sort(by[sort]);
  }, [visible, sort, playlist]);

  const topSung = useMemo(
    () => (songs ?? []).filter((s) => s.status === "done" && s.plays > 0).sort((a, b) => b.plays - a.plays).slice(0, 8),
    [songs],
  );
  const showHighlights = !query && filter === "all" && mode === "any" && !playlist && topSung.length > 0;
  const sheetSong = songs?.find((s) => s.id === sheet) ?? null;

  return (
    <>
      <section className="hero">
        <div>
          <h1>O que vamos cantar hoje?</h1>
          <p className="muted">Envie um áudio ou um link do YouTube: a voz é removida na GPU do PC e a letra aparece sincronizada.</p>
        </div>
        <div className="hero-actions">
          <label className="btn primary big">
            + Enviar áudio
            <input
              type="file"
              accept="audio/*,.mp3,.flac,.wav,.m4a,.ogg,.aac"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) setUpload({ kind: "file", file: f });
                e.target.value = "";
              }}
            />
          </label>
          <button className="btn big" onClick={() => setUpload({ kind: "youtube" })}>
            ▶ Link do YouTube
          </button>
        </div>
      </section>

      {worker && !worker.online && (
        <div className="banner banner-off">
          <strong>O PC que separa as faixas está desligado.</strong> Pode pedir músicas normalmente: elas ficam na fila e são
          processadas quando ele ligar (visto por último {timeAgo(worker.last_seen)}).
        </div>
      )}

      {pending.length > 0 && (
        <section>
          <h2 className="section-title">
            Fila <span className="count">{pending.length}</span>
          </h2>
          <div className="queue">
            {pending.map((s) => (
              <QueueItem key={s.id} song={s} worker={worker} user={user} onChange={refresh} />
            ))}
          </div>
        </section>
      )}

      {showHighlights && (
        <section>
          <h2 className="section-title">Mais cantadas</h2>
          <div className="strip-row">
            {topSung.map((s) => (
              <a key={s.id} className="mini-card" href={`#/musica/${s.id}`}>
                <Cover song={s} size="sm" />
                <div className="grow">
                  <div className="ellipsis">
                    <strong>{s.title}</strong>
                  </div>
                  <div className="muted small ellipsis">
                    {s.artist} · {s.plays}×
                  </div>
                </div>
              </a>
            ))}
          </div>
          {history.length > 0 && (
            <p className="muted small history-line">
              Cantadas por último:{" "}
              {history.slice(0, 6).map((h, i) => (
                <span key={`${h.song_id}-${h.played_at}`}>
                  {i > 0 && " · "}
                  <a href={`#/musica/${h.song_id}`}>{h.title}</a>
                  {h.singer && <span> ({h.singer})</span>}
                </span>
              ))}
            </p>
          )}
        </section>
      )}

      <div className="toolbar">
        <input className="search" placeholder="Buscar música, artista ou álbum…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="segmented">
          <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>
            Todas
          </button>
          <button className={filter === "favorites" ? "on" : ""} onClick={() => setFilter("favorites")}>
            ★ Favoritas
          </button>
          <button className={filter === "mine" ? "on" : ""} onClick={() => setFilter("mine")}>
            Meus pedidos
          </button>
        </div>
        <div className="toolbar-selects">
          <select value={playlistId} onChange={(e) => setPlaylistId(e.target.value)} title="Playlist">
            <option value="">Todas as músicas</option>
            {playlists.map((p) => (
              <option key={p.id} value={p.id}>
                📃 {p.name} ({p.song_ids.length}){p.owner_id !== user.id && p.owner ? ` · ${p.owner}` : ""}
              </option>
            ))}
          </select>
          <select value={mode} onChange={(e) => setMode(e.target.value as ModeFilter)} title="Tipo de separação">
            <option value="any">Sem voz e 6 faixas</option>
            <option value="karaoke">Só sem voz</option>
            <option value="full">Só 6 faixas</option>
          </select>
          {!playlist && (
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} title="Ordenar">
              {Object.entries(SORT_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {playlist && <PlaylistHeader playlist={playlist} user={user} onChange={refresh} onDeleted={() => setPlaylistId("")} />}

      <section>
        <h2 className="section-title">
          {playlist ? playlist.name : "Prontas para cantar"} <span className="count">{ready.length}</span>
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
            <p>
              {query
                ? "Nada encontrado."
                : filter === "favorites"
                  ? "Nenhuma favorita ainda. Toque na ☆ de uma música."
                  : playlist
                    ? "Playlist vazia. Use o ⋯ de uma música para adicionar."
                    : "Nenhuma música pronta ainda. Arraste um arquivo de áudio para esta página para começar."}
            </p>
            {query && (
              <a className="btn" href={`#/desejos?q=${encodeURIComponent(query)}`}>
                Pedir "{query}" na lista de desejos
              </a>
            )}
          </div>
        ) : (
          <div className="grid">
            {ready.map((s) => (
              <SongCard key={s.id} song={s} onMenu={() => setSheet(s.id)} onChange={refresh} />
            ))}
          </div>
        )}
      </section>

      {dragging && (
        <div className="drop-overlay">
          <div>Solte o arquivo para pedir a música</div>
        </div>
      )}

      {upload && (
        <UploadDialog
          source={upload}
          library={songs ?? []}
          onClose={() => setUpload(null)}
          onUploaded={() => {
            setUpload(null);
            refresh();
            dispatchEvent(new Event("karaoke:song-requested"));
            toast(worker?.online ? "Música na fila. Você recebe um aviso quando ficar pronta." : "Pedido guardado. A separação começa quando o PC ligar.");
          }}
        />
      )}

      {sheetSong && <SongSheet song={sheetSong} user={user} playlists={playlists} onClose={() => setSheet(null)} onChange={refresh} />}
    </>
  );
}

function PlaylistHeader({ playlist, user, onChange, onDeleted }: { playlist: Playlist; user: User; onChange: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const mine = playlist.owner_id === user.id || user.role === "admin";
  const party = async () => {
    try {
      for (const id of playlist.song_ids) await api.addToParty(id, user.username);
      toast(`${playlist.song_ids.length} músicas na fila da festa.`);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  return (
    <div className="panel playlist-head">
      <div className="grow">
        <strong>📃 {playlist.name}</strong>
        <div className="muted small">
          {playlist.song_ids.length} músicas{playlist.owner ? ` · de ${playlist.owner}` : ""}
        </div>
      </div>
      {playlist.song_ids.length > 0 && (
        <button className="btn" onClick={party}>
          🎉 Tudo para a festa
        </button>
      )}
      {mine && (
        <>
          <button
            className="btn ghost"
            onClick={() => {
              const name = prompt("Nome da playlist", playlist.name);
              if (name?.trim()) api.updatePlaylist(playlist.id, { name }).then(onChange, (e: Error) => toast(e.message, "error"));
            }}
          >
            Renomear
          </button>
          <button
            className="btn ghost danger"
            onClick={() =>
              confirm(`Apagar a playlist "${playlist.name}"? As músicas continuam na biblioteca.`) &&
              api.deletePlaylist(playlist.id).then(() => {
                onDeleted();
                onChange();
              })
            }
          >
            Apagar
          </button>
        </>
      )}
    </div>
  );
}

function SongCard({ song, onMenu, onChange }: { song: Song; onMenu: () => void; onChange: () => void }) {
  const toast = useToast();
  const [fav, setFav] = useState(song.favorite);
  useEffect(() => setFav(song.favorite), [song.favorite]);
  return (
    <article className="card">
      <a href={`#/musica/${song.id}`} className="card-link">
        <Cover song={song} />
        <div className="card-play">▶</div>
      </a>
      <button
        className={`card-fav ${fav ? "on" : ""}`}
        title={fav ? "Tirar dos favoritos" : "Favoritar"}
        onClick={() => {
          setFav(!fav);
          api.setFavorite(song.id, !fav).then(onChange, (e: Error) => {
            setFav(fav);
            toast(e.message, "error");
          });
        }}
      >
        {fav ? "★" : "☆"}
      </button>
      <button className="card-more" aria-label="Mais opções" onClick={onMenu}>
        ⋯
      </button>
      <div className="card-body">
        <a href={`#/musica/${song.id}`} className="card-title" title={song.title}>
          {song.title}
        </a>
        <div className="muted small ellipsis">{song.artist || "Artista desconhecido"}</div>
        <div className="muted small ellipsis album-line" title={song.album ?? undefined}>
          {song.album ? `${song.album}${song.year ? ` · ${song.year}` : ""}` : " "}
        </div>
        <div className="card-meta">
          <span className={`badge ${song.mode === "full" ? "badge-full" : ""}`}>{song.mode === "full" ? "6 faixas" : "sem voz"}</span>
          {song.stems.includes("backing") && (
            <span className="badge" title="Coro separado">
              coro
            </span>
          )}
          <span className="muted small">{fmtTime(song.duration)}</span>
        </div>
      </div>
    </article>
  );
}

function QueueItem({ song, worker, user, onChange }: { song: Song; worker: WorkerStatus | null; user: User; onChange: () => void }) {
  const toast = useToast();
  const st = displayStatus(song, worker);
  const isAdmin = user.role === "admin";
  const run = (p: Promise<unknown>) => p.then(onChange, (e: Error) => toast(e.message, "error"));
  return (
    <div className={`queue-item tone-${st.tone}`}>
      <Cover song={song} size="sm" />
      <div className="grow">
        <div className="ellipsis">
          <strong>{song.title}</strong>
          {song.artist && <span className="muted"> · {song.artist}</span>}
        </div>
        <div className="muted small ellipsis">
          {st.detail ??
            `${song.mode === "full" ? "Demux completo" : "Sem voz"}${song.source_url ? " · YouTube" : ""} · pedida por ${song.requested_by ?? "—"}`}
        </div>
        {st.tone === "busy" &&
          (song.progress != null ? (
            <div className="progress">
              <div style={{ width: `${Math.round(song.progress * 100)}%` }} />
            </div>
          ) : (
            <div className="progress indeterminate" />
          ))}
      </div>
      <span className={`status-pill tone-${st.tone}`}>{st.label}</span>
      {isAdmin && song.status === "queued" && (
        <div className="queue-move">
          <button className="btn ghost icon" title="Passar para a frente" onClick={() => run(api.moveInQueue(song.id, "top"))} disabled={song.queue_position === 1}>
            ⤒
          </button>
          <button className="btn ghost icon" title="Subir" onClick={() => run(api.moveInQueue(song.id, "up"))} disabled={song.queue_position === 1}>
            ↑
          </button>
          <button className="btn ghost icon" title="Descer" onClick={() => run(api.moveInQueue(song.id, "down"))}>
            ↓
          </button>
        </div>
      )}
      {song.status === "error" && (
        <button className="btn ghost" onClick={() => run(api.reprocess(song.id, song.mode))}>
          Tentar de novo
        </button>
      )}
      {(canManage(song, user) && song.status !== "processing") || (isAdmin && song.status === "processing") ? (
        <button
          className="btn ghost danger icon"
          title={song.status === "processing" ? "Interromper e apagar" : "Cancelar pedido"}
          onClick={() => confirm(`Cancelar "${song.title}"?`) && run(api.remove(song.id))}
        >
          ✕
        </button>
      ) : null}
    </div>
  );
}
