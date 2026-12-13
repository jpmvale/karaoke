import { useCallback, useEffect, useState } from "react";
import type { SeparationMode, Song } from "../../shared/types.ts";
import { api, readDuration } from "../lib/api";
import { STATUS_LABEL } from "../lib/labels";

export function Library() {
  const [songs, setSongs] = useState<Song[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.listSongs().then(setSongs, (e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    refresh();
    // Enquanto houver música na fila, atualiza a lista periodicamente.
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  return (
    <>
      <UploadForm onUploaded={refresh} />
      {error && <p className="error">{error}</p>}
      <h2>Músicas</h2>
      {songs.length === 0 && <p className="muted">Nenhuma música ainda. Envie um MP3 acima.</p>}
      <ul className="songs">
        {songs.map((s) => (
          <li key={s.id} className={`song status-${s.status}`}>
            <div>
              <strong>{s.title}</strong>
              {s.artist && <span className="muted"> · {s.artist}</span>}
              <div className="muted small">
                {STATUS_LABEL[s.status]} · {s.mode === "full" ? "demux completo" : "sem voz"}
                {s.error && <> · {s.error}</>}
              </div>
            </div>
            <div className="actions">
              {s.status === "done" && <a className="button" href={`#/musica/${s.id}`}>Cantar</a>}
              {s.status === "done" && s.mode === "karaoke" && (
                <button onClick={() => api.reprocess(s.id, "full").then(refresh)}>Demux completo</button>
              )}
              {s.status === "error" && <button onClick={() => api.reprocess(s.id, s.mode).then(refresh)}>Tentar de novo</button>}
              <button
                className="danger"
                onClick={() => confirm(`Apagar "${s.title}"?`) && api.remove(s.id).then(refresh)}
              >
                Apagar
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function UploadForm({ onUploaded }: { onUploaded: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [mode, setMode] = useState<SeparationMode>("karaoke");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function pickFile(f: File | null) {
    setFile(f);
    if (f && !title) {
      // "Artista - Título.mp3" é o padrão mais comum de nome de arquivo.
      const base = f.name.replace(/\.mp3$/i, "");
      const [a, t] = base.includes(" - ") ? base.split(" - ", 2) : ["", base];
      setArtist((cur) => cur || a.trim());
      setTitle(t.trim());
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const duration = await readDuration(file);
      await api.upload({ file, title, artist, mode, duration });
      setFile(null);
      setTitle("");
      setArtist("");
      (e.target as HTMLFormElement).reset();
      onUploaded();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card upload" onSubmit={submit}>
      <h2>Enviar música</h2>
      <input type="file" accept="audio/mpeg,.mp3" required onChange={(e) => pickFile(e.target.files?.[0] ?? null)} />
      <div className="row">
        <input placeholder="Título" value={title} required onChange={(e) => setTitle(e.target.value)} />
        <input placeholder="Artista" value={artist} onChange={(e) => setArtist(e.target.value)} />
      </div>
      <div className="row">
        <label>
          <input type="radio" checked={mode === "karaoke"} onChange={() => setMode("karaoke")} /> Só remover a voz
        </label>
        <label>
          <input type="radio" checked={mode === "full"} onChange={() => setMode("full")} /> Demux completo (voz, bateria,
          baixo, guitarra, piano, outros)
        </label>
      </div>
      <button disabled={busy || !file}>{busy ? "Enviando…" : "Enviar"}</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
