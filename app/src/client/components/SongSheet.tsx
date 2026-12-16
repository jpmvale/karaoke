import { useEffect, useState } from "react";
import type { Song, User } from "../../shared/types.ts";
import { api, type Playlist } from "../lib/api.ts";
import { STEM_ICON, STEM_LABEL } from "../lib/labels.ts";
import { mixToWav, saveBlob } from "../lib/mixdown.ts";
import { Cover } from "./Cover.tsx";
import { useToast } from "./Toast.tsx";

type View = "main" | "party" | "playlist" | "download" | "edit";

export const canManage = (song: Song, user: User) => user.role === "admin" || song.requested_by_id === user.id;

/** Ações de uma música (abre ao tocar no ⋯ da capa). */
export function SongSheet({
  song,
  user,
  playlists,
  onClose,
  onChange,
}: {
  song: Song;
  user: User;
  playlists: Playlist[];
  onClose: () => void;
  onChange: () => void;
}) {
  const toast = useToast();
  const [view, setView] = useState<View>("main");
  const [singer, setSinger] = useState(user.guest ? (localStorage.getItem("karaoke:singer") ?? "") : user.username);
  const [title, setTitle] = useState(song.title);
  const [artist, setArtist] = useState(song.artist);
  const [newPlaylist, setNewPlaylist] = useState("");
  const [mixing, setMixing] = useState<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  const act = (p: Promise<unknown>, ok?: string, close = true) =>
    p.then(
      () => {
        if (ok) toast(ok);
        onChange();
        if (close) onClose();
      },
      (e: Error) => toast(e.message, "error"),
    );

  const manage = canManage(song, user);
  const mine = playlists.filter((p) => p.owner_id === user.id || user.role === "admin");
  const name = `${song.artist ? `${song.artist} - ` : ""}${song.title}`;

  async function downloadMix() {
    setMixing(0);
    try {
      const parts = song.stems.filter((s) => s !== "vocals" && s !== "backing");
      const blob = await mixToWav(parts.map((s) => api.stemUrl(song.id, s)), setMixing);
      saveBlob(blob, `${name} (Sem voz).wav`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setMixing(null);
    }
  }

  return (
    <div className="modal-backdrop sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal sheet">
        <div className="sheet-head">
          <Cover song={song} size="sm" />
          <div className="grow">
            <strong className="ellipsis block">{song.title}</strong>
            <div className="muted small ellipsis">
              {song.artist || "Artista desconhecido"}
              {song.album ? ` · ${song.album}` : ""}
            </div>
          </div>
          <button className="btn ghost round" onClick={view === "main" ? onClose : () => setView("main")} aria-label="Fechar">
            {view === "main" ? "✕" : "←"}
          </button>
        </div>

        {view === "main" && (
          <div className="sheet-actions">
            <a href={`#/musica/${song.id}`}>▶ Cantar agora</a>
            <button onClick={() => setView("party")}>🎉 Pôr na fila da festa</button>
            <button onClick={() => act(api.setFavorite(song.id, !song.favorite), undefined, false)}>
              {song.favorite ? "★ Tirar dos favoritos" : "☆ Favoritar"}
            </button>
            <button onClick={() => setView("playlist")}>📃 Adicionar a uma playlist</button>
            <button onClick={() => setView("download")}>⬇ Baixar faixas</button>
            {song.mode === "karaoke" && (
              <button onClick={() => act(api.reprocess(song.id, "full"), "Pedido de demux completo na fila.")}>🎛️ Separar todos os instrumentos</button>
            )}
            {manage && (
              <>
                {!song.stems.includes("backing") && (
                  <button onClick={() => act(api.reprocess(song.id, song.mode), "Separando de novo (agora com o coro).")}>👥 Separar de novo (com o coro)</button>
                )}
                <button onClick={() => act(api.refreshAlbum(song.id), "Buscando capa e álbum de novo…")}>🖼️ Buscar capa e álbum de novo</button>
                <button onClick={() => setView("edit")}>✎ Editar título e artista</button>
                <button className="danger" onClick={() => confirm(`Apagar "${song.title}"?`) && act(api.remove(song.id), "Música apagada.")}>
                  🗑 Apagar
                </button>
              </>
            )}
            <div className="menu-note">
              Pedida por {song.requested_by ?? "—"}
              {song.plays > 0 && ` · cantada ${song.plays} ${song.plays === 1 ? "vez" : "vezes"}`}
              {song.source_url && (
                <>
                  {" · "}
                  <a href={song.source_url} target="_blank" rel="noreferrer">
                    YouTube
                  </a>
                </>
              )}
            </div>
          </div>
        )}

        {view === "party" && (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              act(api.addToParty(song.id, singer), `"${song.title}" entrou na fila da festa.`);
            }}
          >
            <label className="field">
              <span>Quem vai cantar?</span>
              <input autoFocus value={singer} onChange={(e) => setSinger(e.target.value)} maxLength={60} />
            </label>
            <button className="btn primary">Pôr na fila</button>
          </form>
        )}

        {view === "playlist" && (
          <div className="form">
            {mine.length === 0 && <p className="muted small">Você ainda não tem playlists. Crie uma abaixo.</p>}
            <div className="sheet-actions">
              {mine.map((p) => {
                const has = p.song_ids.includes(song.id);
                return (
                  <button
                    key={p.id}
                    onClick={() =>
                      act(has ? api.removeFromPlaylist(p.id, song.id) : api.addToPlaylist(p.id, song.id), has ? `Tirada de "${p.name}".` : `Adicionada a "${p.name}".`)
                    }
                  >
                    {has ? "✓" : "+"} {p.name} <span className="muted small">({p.song_ids.length})</span>
                  </button>
                );
              })}
            </div>
            <form
              className="input-with-btn"
              onSubmit={(e) => {
                e.preventDefault();
                act(api.createPlaylist(newPlaylist, song.id), `Playlist "${newPlaylist}" criada.`);
              }}
            >
              <input placeholder="Nova playlist" value={newPlaylist} onChange={(e) => setNewPlaylist(e.target.value)} maxLength={80} />
              <button className="btn" disabled={!newPlaylist.trim()}>
                Criar
              </button>
            </form>
          </div>
        )}

        {view === "download" && (
          <div className="sheet-actions">
            {song.mode === "full" && (
              <button onClick={downloadMix} disabled={mixing !== null}>
                🎼 Sem voz (todas as faixas menos a voz, WAV){mixing !== null && ` · ${Math.round(mixing * 100)}%`}
              </button>
            )}
            {song.stems.map((s) => (
              <a key={s} href={api.stemDownloadUrl(song.id, s)} download>
                {STEM_ICON[s]} {s === "instrumental" ? "Sem voz (instrumental)" : STEM_LABEL[s]} <span className="muted small">MP3</span>
              </a>
            ))}
          </div>
        )}

        {view === "edit" && (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              act(api.updateSong(song.id, { title, artist }), "Salvo. A letra e o álbum serão buscados de novo.");
            }}
          >
            <label className="field">
              <span>Título</span>
              <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} required />
            </label>
            <label className="field">
              <span>Artista</span>
              <input value={artist} onChange={(e) => setArtist(e.target.value)} />
            </label>
            <button className="btn primary" disabled={!title.trim()}>
              Salvar
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
