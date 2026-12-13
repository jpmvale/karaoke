import { useEffect, useRef, useState } from "react";
import type { Song, StemName } from "../../shared/types.ts";
import { api } from "../lib/api";
import { STEM_LABEL } from "../lib/labels";
import { activeLine, parseLrc, type LyricLine } from "../lib/lrc";
import { StemPlayer } from "../lib/stemPlayer";

export function Player({ songId }: { songId: string }) {
  const [song, setSong] = useState<Song | null>(null);
  const [loading, setLoading] = useState<string | null>("Carregando…");
  const [error, setError] = useState<string | null>(null);
  const [lyrics, setLyrics] = useState<{ lines: LyricLine[]; plain: string | null } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [volumes, setVolumes] = useState<Record<string, number>>({});
  const [muted, setMuted] = useState<Record<string, boolean>>({});
  const [lyricsOffset, setLyricsOffset] = useState(0);
  const playerRef = useRef<StemPlayer | null>(null);

  // Carrega música, stems e letra.
  useEffect(() => {
    const player = new StemPlayer();
    playerRef.current = player;
    player.onEnded = () => setPlaying(false);
    let cancelled = false;

    (async () => {
      const s = await api.getSong(songId);
      if (cancelled) return;
      setSong(s);
      setVolumes(Object.fromEntries(s.stems.map((n) => [n, 1])));
      // Padrão do karaokê: voz começa mutada.
      setMuted({ vocals: true });
      player.setMuted("vocals", true);

      api.lyrics(songId).then(
        (l) => !cancelled && setLyrics({ lines: l.synced ? parseLrc(l.synced) : [], plain: l.plain }),
        () => !cancelled && setLyrics({ lines: [], plain: null }),
      );

      await player.load(
        Object.fromEntries(s.stems.map((n) => [n, api.stemUrl(songId, n)])),
        (done, total) => !cancelled && setLoading(`Baixando stems ${done}/${total}…`),
      );
      player.setMuted("vocals", true);
      if (!cancelled) setLoading(null);
    })().catch((e: Error) => !cancelled && setError(e.message));

    return () => {
      cancelled = true;
      player.dispose();
    };
  }, [songId]);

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

  // Barra de espaço = play/pause.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space" && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        toggle();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  function toggle() {
    const p = playerRef.current;
    if (!p || loading) return;
    if (p.playing) p.pause();
    else void p.play();
    setPlaying(p.playing || !playing);
  }

  if (error) return <p className="error">{error}</p>;
  if (!song) return <p className="muted">Carregando…</p>;

  const duration = playerRef.current?.duration ?? 0;
  const current = lyrics ? activeLine(lyrics.lines, time + lyricsOffset) : -1;

  return (
    <div className="player">
      <h1>
        {song.title} {song.artist && <span className="muted">· {song.artist}</span>}
      </h1>

      <Lyrics lines={lyrics?.lines ?? []} plain={lyrics?.plain ?? null} current={current} loaded={!!lyrics} />

      <div className="transport card">
        <button className="play" onClick={toggle} disabled={!!loading}>
          {playing ? "⏸" : "▶"}
        </button>
        <span className="time">{fmt(time)}</span>
        <input
          type="range"
          min={0}
          max={duration || 1}
          step={0.1}
          value={time}
          disabled={!!loading}
          onChange={(e) => playerRef.current?.seek(Number(e.target.value))}
        />
        <span className="time">{fmt(duration)}</span>
      </div>
      {loading && <p className="muted">{loading}</p>}

      <div className="mixer card">
        {song.stems.map((stem: StemName) => (
          <div key={stem} className={`stem ${muted[stem] ? "is-muted" : ""}`}>
            <button
              className="mute"
              onClick={() => {
                const m = !muted[stem];
                setMuted({ ...muted, [stem]: m });
                playerRef.current?.setMuted(stem, m);
              }}
            >
              {muted[stem] ? "🔇" : "🔊"}
            </button>
            <span className="stem-name">{STEM_LABEL[stem]}</span>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.01}
              value={volumes[stem] ?? 1}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolumes({ ...volumes, [stem]: v });
                playerRef.current?.setVolume(stem, v);
              }}
            />
          </div>
        ))}
        <div className="stem">
          <span />
          <span className="stem-name">Atraso da letra</span>
          <input
            type="range"
            min={-2}
            max={2}
            step={0.1}
            value={lyricsOffset}
            onChange={(e) => setLyricsOffset(Number(e.target.value))}
          />
          <span className="muted small">{lyricsOffset > 0 ? "+" : ""}{lyricsOffset.toFixed(1)}s</span>
        </div>
      </div>
    </div>
  );
}

function Lyrics({ lines, plain, current, loaded }: { lines: LyricLine[]; plain: string | null; current: number; loaded: boolean }) {
  const activeRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [current]);

  if (!loaded) return <div className="lyrics card muted">Buscando letra…</div>;
  if (!lines.length) {
    return (
      <div className="lyrics card">
        {plain ? <pre className="plain">{plain}</pre> : <p className="muted">Letra não encontrada no LRCLIB.</p>}
      </div>
    );
  }
  return (
    <div className="lyrics card">
      {lines.map((l, i) => (
        <p
          key={i}
          ref={i === current ? activeRef : undefined}
          className={i === current ? "active" : i < current ? "past" : ""}
        >
          {l.text || "♪"}
        </p>
      ))}
    </div>
  );
}

function fmt(t: number) {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
