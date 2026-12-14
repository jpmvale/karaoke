import { useEffect, useState } from "react";
import type { Song } from "../../shared/types.ts";
import { api, type LyricsCandidate, type LyricsResult } from "../lib/api.ts";
import { fmtTime } from "../lib/labels.ts";

type Tab = "search" | "paste";

/** Trocar a letra: outro resultado do LRCLIB ou uma letra colada. */
export function LyricsDialog({
  song,
  current,
  onClose,
  onSaved,
  onStartTapSync,
}: {
  song: Song;
  current: LyricsResult | null;
  onClose: () => void;
  onSaved: (l: LyricsResult) => void;
  onStartTapSync: (text: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("search");
  const [query, setQuery] = useState(`${song.artist} ${song.title}`.trim());
  const [results, setResults] = useState<LyricsCandidate[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [text, setText] = useState(current?.synced ?? current?.plain ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    setSearching(true);
    setError(null);
    try {
      setResults(await api.searchLyrics(song.id, query));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSearching(false);
    }
  }

  useEffect(() => {
    void search();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  async function save(data: { lrclib_id: number } | { text: string }) {
    setBusy(true);
    setError(null);
    try {
      // Letra nova começa sem ajuste de sincronia.
      onSaved(await api.setLyrics(song.id, data, 0));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const hasTimes = /^\s*\[\d{1,3}:\d{1,2}(?:\.\d{1,3})?\]/m.test(text);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide">
        <div className="modal-head">
          <h2>Trocar a letra</h2>
          <button className="btn ghost round" onClick={onClose} aria-label="Fechar">
            ✕
          </button>
        </div>
        <div className="segmented">
          <button className={tab === "search" ? "on" : ""} onClick={() => setTab("search")}>
            Buscar no LRCLIB
          </button>
          <button className={tab === "paste" ? "on" : ""} onClick={() => setTab("paste")}>
            Colar ou sincronizar
          </button>
        </div>

        {tab === "search" ? (
          <>
            <form className="input-with-btn" onSubmit={search}>
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="artista e música" autoFocus />
              <button className="btn" disabled={searching || !query.trim()}>
                {searching ? "Buscando…" : "Buscar"}
              </button>
            </form>
            <div className="candidates">
              {results?.length === 0 && <p className="muted">Nada encontrado. Tente outro nome ou cole a letra.</p>}
              {results?.map((r) => {
                const isCurrent = current?.source?.id === r.id;
                const diff = song.duration ? Math.round(r.duration - song.duration) : null;
                return (
                  <div key={r.id} className={`candidate ${isCurrent ? "on" : ""}`}>
                    <div className="grow">
                      <div className="ellipsis">
                        <strong>{r.track}</strong> <span className="muted">· {r.artist}</span>
                      </div>
                      <div className="muted small ellipsis">
                        {r.album ? `${r.album} · ` : ""}
                        {fmtTime(r.duration)}
                        {diff !== null && Math.abs(diff) >= 2 && ` (${diff > 0 ? "+" : ""}${diff}s do arquivo)`}
                      </div>
                      <div className="muted small ellipsis preview">{r.preview}</div>
                    </div>
                    <span className={`badge ${r.synced ? "badge-ok" : ""}`}>{r.synced ? "sincronizada" : "só texto"}</span>
                    <button className="btn" disabled={busy || isCurrent} onClick={() => save({ lrclib_id: r.id })}>
                      {isCurrent ? "Atual" : "Usar"}
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <>
            <p className="muted small">
              Cole a letra. Se ela tiver os tempos no formato <code>[01:23.45]</code>, já fica sincronizada. Sem tempos, use
              "Sincronizar no ritmo": a música toca e você toca na tela a cada linha.
            </p>
            <textarea className="lyrics-text" value={text} onChange={(e) => setText(e.target.value)} rows={12} placeholder="Uma linha da música por linha" />
            <div className="modal-actions">
              <button className="btn ghost" disabled={!text.trim()} onClick={() => onStartTapSync(text)}>
                🎯 Sincronizar no ritmo
              </button>
              <button className="btn primary" disabled={busy || !text.trim()} onClick={() => save({ text })}>
                {hasTimes ? "Salvar letra sincronizada" : "Salvar só o texto"}
              </button>
            </div>
          </>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
