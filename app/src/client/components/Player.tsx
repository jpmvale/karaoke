import { useCallback, useEffect, useRef, useState } from "react";
import type { Song, StemName } from "../../shared/types.ts";
import { api } from "../lib/api.ts";
import { fmtTime, hue, STEM_COLOR, STEM_ICON, STEM_LABEL } from "../lib/labels.ts";
import { activeLine, parseLrc, type LyricLine } from "../lib/lrc.ts";
import { StemPlayer } from "../lib/stemPlayer.ts";

const OFFSET_KEY = (id: string) => `karaoke:offset:${id}`;

export function Player({ songId }: { songId: string }) {
  const [song, setSong] = useState<Song | null>(null);
  const [loading, setLoading] = useState<{ done: number; total: number } | null>({ done: 0, total: 1 });
  const [error, setError] = useState<string | null>(null);
  const [lyrics, setLyrics] = useState<{ lines: LyricLine[]; plain: string | null } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [volumes, setVolumes] = useState<Record<string, number>>({});
  const [muted, setMuted] = useState<Record<string, boolean>>({ vocals: true });
  const [offset, setOffset] = useState(() => Number(localStorage.getItem(OFFSET_KEY(songId)) ?? 0));
  const [mixerOpen, setMixerOpen] = useState(false);
  const [idle, setIdle] = useState(false);
  const playerRef = useRef<StemPlayer | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  // Carrega música, stems e letra.
  useEffect(() => {
    const player = new StemPlayer();
    playerRef.current = player;
    player.onEnded = () => setPlaying(false);
    let cancelled = false;

    (async () => {
      const s = await api.getSong(songId);
      if (cancelled) return;
      if (s.status !== "done") throw new Error("Essa música ainda não está pronta.");
      setSong(s);
      setVolumes(Object.fromEntries(s.stems.map((n) => [n, 1])));
      setLoading({ done: 0, total: s.stems.length });

      api.lyrics(songId).then(
        (l) => !cancelled && setLyrics({ lines: l.synced ? parseLrc(l.synced) : [], plain: l.plain }),
        () => !cancelled && setLyrics({ lines: [], plain: null }),
      );

      await player.load(
        Object.fromEntries(s.stems.map((n) => [n, api.stemUrl(songId, n)])),
        (done, total) => !cancelled && setLoading({ done, total }),
      );
      // Padrão do karaokê: voz começa mutada.
      player.setMuted("vocals", true);
      if (!cancelled) setLoading(null);
    })().catch((e: Error) => !cancelled && setError(e.message));

    return () => {
      cancelled = true;
      player.dispose();
    };
  }, [songId]);

  useEffect(() => localStorage.setItem(OFFSET_KEY(songId), String(offset)), [songId, offset]);

  // Relógio da interface.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (playerRef.current) setTime(playerRef.current.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Esconde os controles quando o mouse fica parado tocando.
  useEffect(() => {
    let t = 0;
    const wake = () => {
      setIdle(false);
      clearTimeout(t);
      t = window.setTimeout(() => setIdle(true), 3000);
    };
    wake();
    addEventListener("mousemove", wake);
    addEventListener("touchstart", wake);
    return () => {
      clearTimeout(t);
      removeEventListener("mousemove", wake);
      removeEventListener("touchstart", wake);
    };
  }, []);

  const toggle = useCallback(() => {
    const p = playerRef.current;
    if (!p || loading) return;
    if (p.playing) {
      p.pause();
      setPlaying(false);
    } else {
      void p.play();
      setPlaying(true);
    }
  }, [loading]);

  const seek = useCallback((t: number) => playerRef.current?.seek(t), []);

  const setStemMuted = useCallback((stem: string, m: boolean) => {
    setMuted((cur) => ({ ...cur, [stem]: m }));
    playerRef.current?.setMuted(stem, m);
  }, []);

  const fullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen();
  }, []);

  // Atalhos de teclado.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const p = playerRef.current;
      if (e.code === "Space") {
        e.preventDefault();
        toggle();
      } else if (e.code === "ArrowLeft" && p) seek(p.currentTime - 5);
      else if (e.code === "ArrowRight" && p) seek(p.currentTime + 5);
      else if (e.key === "v" || e.key === "V") setStemMuted("vocals", !muted.vocals);
      else if (e.key === "f" || e.key === "F") fullscreen();
      else if (e.key === "m" || e.key === "M") setMixerOpen((o) => !o);
      else if (e.key === "Escape" && !document.fullscreenElement) location.hash = "#/";
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [toggle, seek, setStemMuted, fullscreen, muted.vocals]);

  const duration = playerRef.current?.duration || song?.duration || 0;
  const h = song ? hue(song.title + song.artist) : 300;

  return (
    <div
      ref={stageRef}
      className={`stage ${idle && playing && !mixerOpen ? "idle" : ""} ${mixerOpen ? "mixer-open" : ""}`}
      style={{ "--h": h } as React.CSSProperties}
    >
      <div className="stage-bg" />

      <div className="stage-top">
        <a href="#/" className="btn ghost round" title="Voltar (Esc)">
          ←
        </a>
        {song && (
          <div className="stage-title">
            <strong>{song.title}</strong>
            <span className="muted">{song.artist}</span>
          </div>
        )}
        <button className="btn ghost round" onClick={fullscreen} title="Tela cheia (F)">
          ⛶
        </button>
      </div>

      <div className="stage-lyrics">
        {error ? (
          <div className="stage-message">
            <p className="error">{error}</p>
            <a className="btn" href="#/">
              Voltar
            </a>
          </div>
        ) : (
          <Lyrics lines={lyrics?.lines ?? null} plain={lyrics?.plain ?? null} time={time + offset} onSeek={(t) => seek(t - offset)} />
        )}
      </div>

      <div className="stage-controls">
        {loading && !error ? (
          <div className="loading-stems">
            <div className="progress">
              <div style={{ width: `${(loading.done / Math.max(loading.total, 1)) * 100}%` }} />
            </div>
            <span className="muted small">
              Carregando faixas {loading.done}/{loading.total}…
            </span>
          </div>
        ) : (
          <>
            <div className="seek">
              <span className="time">{fmtTime(time)}</span>
              <input
                type="range"
                min={0}
                max={duration || 1}
                step={0.1}
                value={Math.min(time, duration || 1)}
                onChange={(e) => seek(Number(e.target.value))}
                style={{ "--fill": `${(time / (duration || 1)) * 100}%` } as React.CSSProperties}
              />
              <span className="time">{fmtTime(duration)}</span>
            </div>
            <div className="transport">
              <button
                className={`btn chip ${muted.vocals ? "" : "on"}`}
                onClick={() => setStemMuted("vocals", !muted.vocals)}
                title="Voz guia (V)"
              >
                🎤 Voz guia {muted.vocals ? "desligada" : "ligada"}
              </button>
              <div className="transport-center">
                <button className="btn ghost round" onClick={() => seek(time - 10)} title="Voltar 10s">
                  ↺
                </button>
                <button className="play-btn" onClick={toggle} title="Tocar/pausar (Espaço)">
                  {playing ? "❚❚" : "▶"}
                </button>
                <button className="btn ghost round" onClick={() => seek(time + 10)} title="Avançar 10s">
                  ↻
                </button>
              </div>
              <button className={`btn chip ${mixerOpen ? "on" : ""}`} onClick={() => setMixerOpen((o) => !o)} title="Mixer (M)">
                🎛️ Mixer
              </button>
            </div>
          </>
        )}
      </div>

      {mixerOpen && song && (
        <aside className="mixer">
          <div className="mixer-head">
            <strong>Mixer</strong>
            <button className="btn ghost round" onClick={() => setMixerOpen(false)}>
              ✕
            </button>
          </div>
          {song.stems.map((stem: StemName) => (
            <div key={stem} className={`strip ${muted[stem] ? "is-muted" : ""}`} style={{ "--c": STEM_COLOR[stem] } as React.CSSProperties}>
              <button className="strip-btn" onClick={() => setStemMuted(stem, !muted[stem])} title={muted[stem] ? "Ligar" : "Mutar"}>
                <span>{STEM_ICON[stem]}</span>
              </button>
              <div className="strip-body">
                <div className="strip-name">
                  {STEM_LABEL[stem]}
                  <span className="muted small">{muted[stem] ? "mudo" : `${Math.round((volumes[stem] ?? 1) * 100)}%`}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.01}
                  value={volumes[stem] ?? 1}
                  style={{ "--fill": `${((volumes[stem] ?? 1) / 1.5) * 100}%` } as React.CSSProperties}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setVolumes((cur) => ({ ...cur, [stem]: v }));
                    playerRef.current?.setVolume(stem, v);
                    if (muted[stem] && v > 0) setStemMuted(stem, false);
                  }}
                />
              </div>
            </div>
          ))}
          {song.mode === "karaoke" && (
            <p className="muted small">Quer controlar bateria, baixo e outros? Peça "Separar todos os instrumentos" no menu da música.</p>
          )}
          <div className="offset">
            <div className="strip-name">
              Sincronia da letra
              <span className="muted small">
                {offset > 0 ? "+" : ""}
                {offset.toFixed(1)}s
              </span>
            </div>
            <div className="row">
              <button className="btn ghost" onClick={() => setOffset((o) => Math.round((o - 0.2) * 10) / 10)}>
                Atrasar
              </button>
              <button className="btn ghost" onClick={() => setOffset(0)}>
                Zerar
              </button>
              <button className="btn ghost" onClick={() => setOffset((o) => Math.round((o + 0.2) * 10) / 10)}>
                Adiantar
              </button>
            </div>
          </div>
          <p className="muted small shortcuts">Espaço tocar · ←/→ 5s · V voz · M mixer · F tela cheia</p>
        </aside>
      )}
    </div>
  );
}

/** Letra estilo karaokê: linha atual grande com preenchimento progressivo, próximas linhas abaixo. */
function Lyrics({ lines, plain, time, onSeek }: { lines: LyricLine[] | null; plain: string | null; time: number; onSeek: (t: number) => void }) {
  if (lines === null) return <div className="stage-message muted">Buscando letra…</div>;
  if (lines.length === 0) {
    return plain ? (
      <pre className="plain-lyrics">{plain}</pre>
    ) : (
      <div className="stage-message muted">Letra não encontrada no LRCLIB. Dá para cantar de ouvido 😉</div>
    );
  }

  const i = activeLine(lines, time);
  const cur = i >= 0 ? lines[i] : null;
  const next = lines[i + 1];
  const curEnd = next ? next.time : (cur?.time ?? 0) + 5;

  // Linha vazia (instrumental) ou antes da primeira linha: mostra contagem regressiva.
  const waiting = !cur || !cur.text;
  const untilNext = next ? next.time - time : Infinity;
  const countdown = waiting && untilNext <= 4 && untilNext > 0 ? Math.ceil(untilNext) : null;

  const progress = cur ? Math.min(1, Math.max(0, (time - cur.time) / Math.max(0.5, Math.min(curEnd - cur.time, 8)))) : 0;
  const upcoming = lines.slice(i + 1, i + 3).filter((l) => l.text);
  const prev = i > 0 ? lines[i - 1] : null;

  return (
    <div className="karaoke-lines">
      <p className="line line-prev">{prev?.text ?? ""}</p>
      {waiting ? (
        <p className="line line-current waiting">
          {countdown ? <span className="countdown">{"● ".repeat(countdown).trim()}</span> : <span className="notes">♪ ♪ ♪</span>}
        </p>
      ) : (
        <p className="line line-current">
          <FilledWords text={cur!.text} progress={progress} />
        </p>
      )}
      {(waiting ? lines.slice(i + 1).filter((l) => l.text).slice(0, 2) : upcoming).map((l, k) => (
        <p key={`${l.time}-${k}`} className={`line line-next ${k === 1 ? "far" : ""}`} onClick={() => onSeek(l.time - 0.3)}>
          {l.text}
        </p>
      ))}
    </div>
  );
}

/** Distribui o progresso da linha pelas palavras, proporcional ao tamanho de cada uma. */
function FilledWords({ text, progress }: { text: string; progress: number }) {
  const words = text.split(/\s+/).filter(Boolean);
  const total = words.reduce((n, w) => n + w.length, 0) || 1;
  let acc = 0;
  return (
    <>
      {words.map((w, k) => {
        const start = acc / total;
        acc += w.length;
        const end = acc / total;
        const p = Math.min(1, Math.max(0, (progress - start) / (end - start)));
        return (
          <span key={k}>
            <span className="word" style={{ "--p": `${p * 100}%` } as React.CSSProperties}>
              {w}
            </span>
            {k < words.length - 1 ? " " : ""}
          </span>
        );
      })}
    </>
  );
}
