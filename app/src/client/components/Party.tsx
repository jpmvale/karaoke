import { useCallback, useEffect, useMemo, useState } from "react";
import type { Song, User } from "../../shared/types.ts";
import { api, type PartyEntry } from "../lib/api.ts";
import { Cover } from "./Cover.tsx";
import { useToast } from "./Toast.tsx";

export const partyHref = (e: PartyEntry) => `#/musica/${e.song_id}?festa=${e.id}`;

/** Fila da festa: o que vai tocar e quem canta em seguida. */
export function Party({ user }: { user: User }) {
  const toast = useToast();
  const [list, setList] = useState<PartyEntry[] | null>(null);
  const [songs, setSongs] = useState<Song[]>([]);
  const [query, setQuery] = useState("");
  const [singer, setSinger] = useState(() => localStorage.getItem("karaoke:singer") ?? (user.guest ? "" : user.username));

  const refresh = useCallback(() => api.party().then(setList, (e: Error) => toast(e.message, "error")), [toast]);
  useEffect(() => {
    void refresh();
    api.listSongs().then(setSongs, () => {});
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);
  useEffect(() => localStorage.setItem("karaoke:singer", singer), [singer]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return songs.filter((s) => s.status === "done" && (s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q))).slice(0, 8);
  }, [songs, query]);

  const run = (p: Promise<PartyEntry[]>) => p.then(setList, (e: Error) => toast(e.message, "error"));
  const move = (i: number, d: number) => {
    if (!list) return;
    const ids = list.map((e) => e.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void run(api.reorderParty(ids));
  };

  return (
    <section className="narrow">
      <div className="page-head">
        <div>
          <h1>Fila da festa</h1>
          <p className="muted">Monte a sequência: ao acabar uma música, o palco mostra quem canta a próxima. Abra o palco numa TV pelo Modo TV.</p>
        </div>
        <div className="row">
          <a className="btn" href="#/tv">
            📺 Modo TV
          </a>
          {list && list.length > 0 && (
            <a className="btn primary" href={partyHref(list[0])}>
              ▶ Começar
            </a>
          )}
        </div>
      </div>

      <div className="panel form">
        <div className="row">
          <label className="field grow">
            <span>Adicionar música</span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar música ou artista…" />
          </label>
          <label className="field narrow-field">
            <span>Quem canta</span>
            <input value={singer} onChange={(e) => setSinger(e.target.value)} maxLength={60} />
          </label>
        </div>
        {results.length > 0 && (
          <div className="pick-list">
            {results.map((s) => (
              <button
                key={s.id}
                className="pick"
                onClick={() => {
                  void run(api.addToParty(s.id, singer));
                  setQuery("");
                  toast(`"${s.title}" na fila, cantada por ${singer || user.username}.`);
                }}
              >
                <Cover song={s} size="sm" />
                <span className="grow ellipsis">
                  <strong>{s.title}</strong> <span className="muted">· {s.artist}</span>
                </span>
                <span className="badge">+ fila</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <h2 className="section-title">
        Próximas <span className="count">{list?.length ?? 0}</span>
      </h2>
      <div className="panel table">
        {list?.length === 0 && <p className="muted">A fila está vazia. Busque uma música acima ou use "Pôr na fila da festa" no ⋯ de uma música.</p>}
        {list?.map((e, i) => (
          <div key={e.id} className={`table-row party-row ${i === 0 ? "next" : ""}`}>
            <span className="party-pos">{i + 1}</span>
            <Cover song={{ id: e.song_id, title: e.title, artist: e.artist, has_cover: e.has_cover }} size="sm" />
            <div className="grow">
              <strong>{e.title}</strong> <span className="muted">· {e.artist}</span>
              <div className="small">
                🎤 <strong>{e.singer}</strong>
                {e.added_by && e.added_by !== e.singer && <span className="muted"> · por {e.added_by}</span>}
              </div>
            </div>
            <button className="btn ghost icon" onClick={() => move(i, -1)} disabled={i === 0} title="Subir">
              ↑
            </button>
            <button className="btn ghost icon" onClick={() => move(i, 1)} disabled={i === list.length - 1} title="Descer">
              ↓
            </button>
            <a className="btn ghost icon" href={partyHref(e)} title="Cantar agora">
              ▶
            </a>
            <button className="btn ghost danger icon" onClick={() => run(api.removeFromParty(e.id))} title="Tirar da fila">
              ✕
            </button>
          </div>
        ))}
      </div>
      {list && list.length > 1 && (
        <button className="btn ghost danger" onClick={() => confirm("Esvaziar a fila da festa?") && run(api.clearParty())}>
          Esvaziar a fila
        </button>
      )}
    </section>
  );
}
