import { useEffect, useState } from "react";
import type { SeparationMode } from "../../shared/types.ts";
import { api, readDuration } from "../lib/api.ts";
import { fmtTime } from "../lib/labels.ts";

/** "Artista - Título.mp3" é o padrão mais comum de nome de arquivo. */
function guessFromName(name: string): { title: string; artist: string } {
  const base = name.replace(/\.mp3$/i, "").replace(/_/g, " ").trim();
  const parts = base.split(/\s+[-–]\s+/);
  return parts.length >= 2 ? { artist: parts[0].trim(), title: parts.slice(1).join(" - ").trim() } : { artist: "", title: base };
}

export function UploadDialog({ file, onClose, onUploaded }: { file: File; onClose: () => void; onUploaded: () => void }) {
  const guess = guessFromName(file.name);
  const [title, setTitle] = useState(guess.title);
  const [artist, setArtist] = useState(guess.artist);
  const [mode, setMode] = useState<SeparationMode>("karaoke");
  const [duration, setDuration] = useState<number | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isMp3 = /\.mp3$/i.test(file.name) || file.type === "audio/mpeg";

  useEffect(() => {
    readDuration(file).then(setDuration);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && progress === null && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [file]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setProgress(0);
    try {
      await api.upload({ file, title, artist, mode, duration }, setProgress);
      onUploaded();
    } catch (err) {
      setError((err as Error).message);
      setProgress(null);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && progress === null && onClose()}>
      <form className="modal" onSubmit={submit}>
        <h2>Pedir música</h2>
        <div className="file-chip">
          <span>🎵</span>
          <span className="ellipsis grow">{file.name}</span>
          <span className="muted small">
            {(file.size / 1024 / 1024).toFixed(1)} MB · {fmtTime(duration)}
          </span>
        </div>
        {!isMp3 && <p className="error">Por enquanto só aceitamos arquivos MP3.</p>}

        <div className="row">
          <label className="field grow">
            <span>Título</span>
            <input value={title} required onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field grow">
            <span>Artista</span>
            <input value={artist} onChange={(e) => setArtist(e.target.value)} placeholder="ajuda a achar a letra" />
          </label>
        </div>

        <div className="choice-group">
          <label className={`choice ${mode === "karaoke" ? "on" : ""}`}>
            <input type="radio" name="mode" checked={mode === "karaoke"} onChange={() => setMode("karaoke")} />
            <strong>🎤 Só tirar a voz</strong>
            <span className="muted small">Mais rápido. Voz e instrumental separados.</span>
          </label>
          <label className={`choice ${mode === "full" ? "on" : ""}`}>
            <input type="radio" name="mode" checked={mode === "full"} onChange={() => setMode("full")} />
            <strong>🎛️ Todos os instrumentos</strong>
            <span className="muted small">Voz, bateria, baixo, guitarra, piano e outros.</span>
          </label>
        </div>

        {progress !== null && (
          <div className="progress">
            <div style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
        {error && <p className="error">{error}</p>}

        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose} disabled={progress !== null}>
            Cancelar
          </button>
          <button className="btn primary" disabled={!isMp3 || !title.trim() || progress !== null}>
            {progress === null ? "Enviar" : `Enviando ${Math.round(progress * 100)}%`}
          </button>
        </div>
      </form>
    </div>
  );
}
