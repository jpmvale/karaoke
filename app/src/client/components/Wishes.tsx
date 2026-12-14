import { useCallback, useEffect, useRef, useState } from "react";
import type { Song, User } from "../../shared/types.ts";
import { api, type Wish } from "../lib/api.ts";
import { timeAgo } from "../lib/labels.ts";
import { useToast } from "./Toast.tsx";
import { UploadDialog, type UploadSource } from "./UploadDialog.tsx";

/** Lista de desejos: músicas que alguém quer cantar mas ninguém enviou ainda. */
export function Wishes({ user }: { user: User }) {
  const toast = useToast();
  const [list, setList] = useState<Wish[] | null>(null);
  const [songs, setSongs] = useState<Song[]>([]);
  const [title, setTitle] = useState(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("q") ?? "");
  const [artist, setArtist] = useState("");
  const [note, setNote] = useState("");
  const [upload, setUpload] = useState<{ source: UploadSource; wish: Wish } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pickFor = useRef<Wish | null>(null);

  const refresh = useCallback(() => {
    api.wishes().then(setList, (e: Error) => toast(e.message, "error"));
    api.listSongs().then(setSongs, () => {});
  }, [toast]);
  useEffect(refresh, [refresh]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api.addWish({ title, artist, note });
      setTitle("");
      setArtist("");
      setNote("");
      toast("Pedido na lista. Quem tiver o arquivo pode enviar.");
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  const open = list?.filter((w) => !w.song_id) ?? [];
  const done = list?.filter((w) => w.song_id) ?? [];

  return (
    <section className="narrow">
      <h1>Lista de desejos</h1>
      <p className="muted">Quer cantar uma música que ninguém enviou? Peça aqui. Quem tiver o arquivo (ou achar no YouTube) envia depois.</p>

      <form className="panel form inline-form" onSubmit={add}>
        <label className="field">
          <span>Música</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} required />
        </label>
        <label className="field">
          <span>Artista</span>
          <input value={artist} onChange={(e) => setArtist(e.target.value)} />
        </label>
        <label className="field">
          <span>Observação</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex.: versão ao vivo" />
        </label>
        <button className="btn primary" disabled={!title.trim()}>
          Pedir
        </button>
      </form>

      <input
        ref={fileRef}
        type="file"
        accept="audio/*,.mp3,.flac,.wav,.m4a,.ogg,.aac"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f && pickFor.current) setUpload({ source: { kind: "file", file: f }, wish: pickFor.current });
          e.target.value = "";
        }}
      />

      <h2 className="section-title">
        Esperando alguém enviar <span className="count">{open.length}</span>
      </h2>
      <div className="panel table">
        {list && open.length === 0 && <p className="muted">Nenhum pedido aberto.</p>}
        {open.map((w) => (
          <div key={w.id} className="table-row">
            <div className="grow">
              <strong>{w.title}</strong>
              {w.artist && <span className="muted"> · {w.artist}</span>}
              <div className="muted small">
                {w.requested_by ?? "—"} · {timeAgo(w.created_at)}
                {w.note && ` · ${w.note}`}
              </div>
            </div>
            <button
              className="btn"
              onClick={() => {
                pickFor.current = w;
                fileRef.current?.click();
              }}
            >
              Enviar arquivo
            </button>
            <button className="btn ghost" onClick={() => setUpload({ source: { kind: "youtube" }, wish: w })}>
              YouTube
            </button>
            {(user.role === "admin" || w.requested_by_id === user.id) && (
              <button className="btn ghost danger icon" title="Tirar da lista" onClick={() => api.deleteWish(w.id).then(refresh)}>
                ✕
              </button>
            )}
          </div>
        ))}
      </div>

      {done.length > 0 && (
        <>
          <h2 className="section-title">Atendidos</h2>
          <div className="panel table">
            {done.slice(0, 20).map((w) => (
              <div key={w.id} className="table-row">
                <div className="grow">
                  <a href={`#/musica/${w.song_id}`}>
                    <strong>{w.title}</strong>
                  </a>
                  {w.artist && <span className="muted"> · {w.artist}</span>}
                  <div className="muted small">pedida por {w.requested_by ?? "—"}</div>
                </div>
                {(user.role === "admin" || w.requested_by_id === user.id) && (
                  <button className="btn ghost icon" title="Tirar da lista" onClick={() => api.deleteWish(w.id).then(refresh)}>
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {upload && (
        <UploadDialog
          source={upload.source}
          library={songs}
          initial={{ title: upload.wish.title, artist: upload.wish.artist, wishId: upload.wish.id }}
          onClose={() => setUpload(null)}
          onUploaded={() => {
            setUpload(null);
            dispatchEvent(new Event("karaoke:song-requested"));
            toast("Música na fila. Quem pediu vai ver na lista.");
            refresh();
          }}
        />
      )}
    </section>
  );
}
