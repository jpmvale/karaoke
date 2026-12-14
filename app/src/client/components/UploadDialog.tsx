import { useEffect, useMemo, useState } from "react";
import type { SeparationMode, Song } from "../../shared/types.ts";
import { askNotificationPermission } from "../hooks/useSongNotifications.ts";
import { api, ApiError, readDuration, type Usage, type YoutubeInfo } from "../lib/api.ts";
import { fmtBytes, fmtTime } from "../lib/labels.ts";

export type UploadSource = { kind: "file"; file: File } | { kind: "youtube"; url?: string };

const AUDIO_EXT = /\.(mp3|flac|wav|m4a|ogg|oga|opus|aac)$/i;

/** "Artista - Título.mp3" é o padrão mais comum de nome de arquivo. */
function guessFromName(name: string): { title: string; artist: string } {
  const base = name.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/_/g, " ").trim();
  const parts = base.split(/\s+[-–]\s+/);
  return parts.length >= 2 ? { artist: parts[0].trim(), title: parts.slice(1).join(" - ").trim() } : { artist: "", title: base };
}

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s*[([].*?[)\]]\s*/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function UploadDialog({
  source,
  library,
  initial,
  onClose,
  onUploaded,
}: {
  source: UploadSource;
  library: Song[];
  initial?: { title: string; artist: string; wishId: string };
  onClose: () => void;
  onUploaded: (song: Song) => void;
}) {
  const file = source.kind === "file" ? source.file : null;
  const guess = initial ?? (file ? guessFromName(file.name) : { title: "", artist: "" });
  const [title, setTitle] = useState(guess.title);
  const [artist, setArtist] = useState(guess.artist);
  const [url, setUrl] = useState(source.kind === "youtube" ? (source.url ?? "") : "");
  const [yt, setYt] = useState<YoutubeInfo | null>(null);
  const [ytLoading, setYtLoading] = useState(false);
  const [mode, setMode] = useState<SeparationMode>("karaoke");
  const [duration, setDuration] = useState<number | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<{ text: string; songId?: string } | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);

  const looksLikeAudio = !file || AUDIO_EXT.test(file.name) || file.type.startsWith("audio/");

  useEffect(() => {
    if (file) readDuration(file).then(setDuration);
    api.usage().then(setUsage, () => {});
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && progress === null && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [file]);

  // Link do YouTube: busca título e canal para preencher os campos.
  useEffect(() => {
    if (source.kind !== "youtube" || !/youtu\.?be/.test(url)) {
      setYt(null);
      return;
    }
    const t = setTimeout(() => {
      setYtLoading(true);
      setError(null);
      api.youtubeInfo(url).then(
        (info) => {
          setYt(info);
          if (!initial) {
            setTitle((cur) => cur || info.title);
            setArtist((cur) => cur || info.artist);
          }
          if (info.existing) setError({ text: `Esse vídeo já está na biblioteca: "${info.existing.title}".`, songId: info.existing.id });
        },
        (e: Error) => {
          setYt(null);
          setError({ text: e.message });
        },
      ).finally(() => setYtLoading(false));
    }, 400);
    return () => clearTimeout(t);
  }, [url, source.kind]);

  // Aviso (não bloqueia) quando já existe uma música com o mesmo título e artista.
  const similar = useMemo(() => {
    const t = norm(title);
    if (!t) return null;
    const a = norm(artist);
    return library.find((s) => norm(s.title) === t && (!a || !norm(s.artist) || norm(s.artist) === a)) ?? null;
  }, [title, artist, library]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setProgress(0);
    askNotificationPermission();
    try {
      const song = file
        ? await api.upload({ file, title, artist, mode, duration, wish_id: initial?.wishId }, setProgress)
        : await api.requestYoutube({ url: yt?.url ?? url, title, artist, mode, wish_id: initial?.wishId });
      onUploaded(song);
    } catch (err) {
      const songId = err instanceof ApiError && typeof err.body.song_id === "string" ? err.body.song_id : undefined;
      setError({ text: (err as Error).message, songId });
      setProgress(null);
    }
  }

  const limitReached = !!usage && usage.max_pending > 0 && usage.pending >= usage.max_pending;
  const canSend = looksLikeAudio && !!title.trim() && progress === null && (file ? true : !!yt && !yt.existing) && !limitReached;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && progress === null && onClose()}>
      <form className="modal" onSubmit={submit}>
        <h2>Pedir música</h2>
        {file ? (
          <div className="file-chip">
            <span>🎵</span>
            <span className="ellipsis grow">{file.name}</span>
            <span className="muted small">
              {(file.size / 1024 / 1024).toFixed(1)} MB · {fmtTime(duration)}
            </span>
          </div>
        ) : (
          <label className="field">
            <span>Link do YouTube</span>
            <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" />
            {ytLoading && <span className="muted small">Buscando o vídeo…</span>}
            {yt && !yt.existing && (
              <div className="file-chip">
                {yt.thumbnail ? <img src={yt.thumbnail} alt="" className="yt-thumb" /> : <span>▶</span>}
                <span className="ellipsis grow">{[yt.artist, yt.title].filter(Boolean).join(" - ")}</span>
              </div>
            )}
          </label>
        )}
        {!looksLikeAudio && <p className="error">Esse arquivo não parece ser áudio. Aceitamos MP3, FLAC, WAV, M4A, AAC e OGG.</p>}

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
        {similar && (
          <p className="warn small">
            Já existe <a href={`#/musica/${similar.id}`}>"{similar.title}"{similar.artist ? ` de ${similar.artist}` : ""}</a> na biblioteca. Pode enviar
            mesmo assim se for outra versão.
          </p>
        )}

        <div className="choice-group">
          <label className={`choice ${mode === "karaoke" ? "on" : ""}`}>
            <input type="radio" name="mode" checked={mode === "karaoke"} onChange={() => setMode("karaoke")} />
            <strong>🎤 Só tirar a voz</strong>
            <span className="muted small">Mais rápido. Voz, coro e instrumental separados.</span>
          </label>
          <label className={`choice ${mode === "full" ? "on" : ""}`}>
            <input type="radio" name="mode" checked={mode === "full"} onChange={() => setMode("full")} />
            <strong>🎛️ Todos os instrumentos</strong>
            <span className="muted small">Voz, coro, bateria, baixo, guitarra, piano e outros.</span>
          </label>
        </div>

        {usage && (usage.max_pending > 0 || usage.quota_mb > 0) && (
          <p className={`muted small ${limitReached ? "error" : ""}`}>
            {usage.max_pending > 0 && `Pedidos na fila: ${usage.pending} de ${usage.max_pending}. `}
            {usage.quota_mb > 0 && `Espaço usado: ${fmtBytes(usage.bytes)} de ${usage.quota_mb} MB.`}
          </p>
        )}

        {progress !== null && file && (
          <div className="progress">
            <div style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
        {error && (
          <p className="error">
            {error.text}{" "}
            {error.songId && (
              <a href={`#/musica/${error.songId}`} onClick={onClose}>
                Abrir a música
              </a>
            )}
          </p>
        )}

        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose} disabled={progress !== null}>
            Cancelar
          </button>
          <button className="btn primary" disabled={!canSend}>
            {progress === null ? "Enviar" : file ? `Enviando ${Math.round(progress * 100)}%` : "Enviando…"}
          </button>
        </div>
      </form>
    </div>
  );
}
