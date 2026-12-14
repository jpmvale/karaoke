import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Song, StemName, User } from "../../shared/types.ts";
import { api, type LyricsResult, type PartyEntry } from "../lib/api.ts";
import { fmtTime, hue, STEM_COLOR, STEM_ICON, STEM_LABEL } from "../lib/labels.ts";
import { activeLine, buildLrc, parseLrc, textLines, type LyricLine } from "../lib/lrc.ts";
import { saveBlob } from "../lib/mixdown.ts";
import { StemPlayer } from "../lib/stemPlayer.ts";
import { LyricsDialog } from "./LyricsDialog.tsx";
import { partyHref } from "./Party.tsx";
import { useToast } from "./Toast.tsx";

const PITCH_KEY = (id: string) => `karaoke:pitch:${id}`;
const RATES = [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.2];

type TapSync = { lines: string[]; times: (number | null)[]; idx: number; end: number | null };

/** Comando do controle remoto (modo TV). */
export type RemoteCommand = { type: string; value?: number; stem?: string };

/** Depois de tocar por esse tempo, a música conta como cantada no histórico. */
const PLAY_COUNT_AFTER_S = 30;
const NEXT_COUNTDOWN_S = 10;

export function Player({
  songId,
  partyEntryId = null,
  user,
  remote = null,
  onExit,
  onOpenEntry,
}: {
  songId: string;
  partyEntryId?: string | null;
  user: User;
  /** Código da sala do modo TV: recebe comandos do celular e envia o estado. */
  remote?: string | null;
  /** Modo TV: sair do palco sem mudar de página. */
  onExit?: () => void;
  /** Modo TV: abrir a próxima da festa sem mudar de página. */
  onOpenEntry?: (e: PartyEntry) => void;
}) {
  const toast = useToast();
  const [singer, setSinger] = useState<string | null>(null);
  const [nextUp, setNextUp] = useState<{ entry: PartyEntry; left: number } | null>(null);
  const [mic, setMic] = useState<{ on: boolean; monitor: number; echo: number; recording: boolean }>({ on: false, monitor: 0, echo: 0.35, recording: false });
  const playedFor = useRef(0);
  const counted = useRef(false);
  const [song, setSong] = useState<Song | null>(null);
  const [loading, setLoading] = useState<{ done: number; total: number } | null>({ done: 0, total: 1 });
  const [error, setError] = useState<string | null>(null);
  const [lyrics, setLyrics] = useState<LyricsResult | null | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [time, setTime] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volumes, setVolumes] = useState<Record<string, number>>({});
  const [muted, setMuted] = useState<Record<string, boolean>>({ vocals: true });
  const [offset, setOffset] = useState(0);
  const [semitones, setSemitones] = useState(() => Number(localStorage.getItem(PITCH_KEY(songId)) ?? 0));
  const [rate, setRate] = useState(1);
  const [mixerOpen, setMixerOpen] = useState(false);
  const [lyricsDialog, setLyricsDialog] = useState(false);
  const [tap, setTap] = useState<TapSync | null>(null);
  const [idle, setIdle] = useState(false);
  const playerRef = useRef<StemPlayer | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const offsetSaved = useRef(0);

  // Carrega música, stems e letra.
  useEffect(() => {
    const player = new StemPlayer();
    playerRef.current = player;
    player.onEnded = () => {
      setPlaying(false);
      // Na festa: mostra quem canta em seguida e abre sozinha depois da contagem.
      if (partyEntryId)
        api.party().then((list) => list[0] && setNextUp({ entry: list[0], left: NEXT_COUNTDOWN_S }), () => {});
    };
    let cancelled = false;

    // Veio da fila da festa: guarda quem canta e tira a música da fila (agora ela está tocando).
    if (partyEntryId) {
      api.party().then((list) => {
        const entry = list.find((e) => e.id === partyEntryId);
        if (!entry || cancelled) return;
        setSinger(entry.singer);
        void api.removeFromParty(entry.id);
      }, () => {});
    }

    (async () => {
      const s = await api.getSong(songId);
      if (cancelled) return;
      if (s.status !== "done") throw new Error("Essa música ainda não está pronta.");
      setSong(s);
      setVolumes(Object.fromEntries(s.stems.map((n) => [n, 1])));
      setLoading({ done: 0, total: s.stems.length });

      api.lyrics(songId).then(
        (l) => {
          if (cancelled) return;
          setLyrics(l);
          setOffset(l.offset);
          offsetSaved.current = l.offset;
        },
        () => !cancelled && setLyrics(null),
      );

      await player.load(
        Object.fromEntries(s.stems.map((n) => [n, api.stemUrl(songId, n)])),
        (done, total) => !cancelled && setLoading({ done, total }),
      );
      // Padrão do karaokê: voz (e coro, se houver) começam mutados.
      player.setMuted("vocals", true);
      if (s.stems.includes("backing")) {
        player.setMuted("backing", true);
        setMuted((m) => ({ ...m, backing: true }));
      }
      player.setSemitones(Number(localStorage.getItem(PITCH_KEY(songId)) ?? 0));
      if (!cancelled) setLoading(null);
    })().catch((e: Error) => !cancelled && setError(e.message));

    return () => {
      cancelled = true;
      player.dispose();
    };
  }, [songId, partyEntryId]);

  // Contagem para a próxima música da festa.
  useEffect(() => {
    if (!nextUp) return;
    if (nextUp.left <= 0) {
      if (onOpenEntry) onOpenEntry(nextUp.entry);
      else location.hash = partyHref(nextUp.entry);
      return;
    }
    const t = setTimeout(() => setNextUp((n) => n && { ...n, left: n.left - 1 }), 1000);
    return () => clearTimeout(t);
  }, [nextUp, onOpenEntry]);

  // Tom: guardado por música neste navegador (cada pessoa canta num tom).
  useEffect(() => {
    localStorage.setItem(PITCH_KEY(songId), String(semitones));
    playerRef.current?.setSemitones(semitones);
  }, [songId, semitones]);

  useEffect(() => playerRef.current?.setRate(rate), [rate]);

  // Sincronia da letra: salva no servidor (vale para todos) um pouco depois do último ajuste.
  useEffect(() => {
    if (!lyrics || lyrics.status === "not_found" || offset === offsetSaved.current) return;
    const t = setTimeout(() => {
      api.setLyricsOffset(songId, offset).then(
        () => (offsetSaved.current = offset),
        (e: Error) => toast(e.message, "error"),
      );
    }, 700);
    return () => clearTimeout(t);
  }, [songId, offset, lyrics, toast]);

  // Relógio da interface.
  useEffect(() => {
    let raf = 0;
    let n = 0;
    let last = performance.now();
    const tick = () => {
      const p = playerRef.current;
      const now = performance.now();
      if (p) {
        if (p.playing && !p.buffering) playedFor.current += (now - last) / 1000;
        if (!counted.current && playedFor.current >= PLAY_COUNT_AFTER_S) {
          counted.current = true;
          api.registerPlay(songId, singer ?? undefined).catch(() => {});
        }
        setTime(p.currentTime);
        setBuffering(p.buffering);
        if (++n % 15 === 0) setBuffered(p.buffered);
      }
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [songId, singer]);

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

  const exit = useCallback(() => {
    if (onExit) onExit();
    else location.hash = partyEntryId ? "#/festa" : "#/";
  }, [onExit, partyEntryId]);

  // ---------- Microfone ----------
  const toggleMic = useCallback(async () => {
    const p = playerRef.current;
    if (!p) return;
    if (p.micOn) {
      if (p.recording) {
        const blob = await p.stopRecording();
        if (blob) saveBlob(blob, `${song?.title ?? "karaoke"} - gravação.${blob.type.includes("mp4") ? "m4a" : "webm"}`);
      }
      p.disableMic();
      setMic((m) => ({ ...m, on: false, recording: false }));
      return;
    }
    try {
      await p.enableMic();
      p.setMonitor(mic.monitor);
      p.setEcho(mic.echo);
      setMic((m) => ({ ...m, on: true }));
    } catch {
      toast("Não consegui usar o microfone. Libere o acesso no navegador (o site precisa estar em https ou localhost).", "error");
    }
  }, [mic.monitor, mic.echo, song, toast]);

  const toggleRecording = useCallback(async () => {
    const p = playerRef.current;
    if (!p) return;
    if (p.recording) {
      const blob = await p.stopRecording();
      setMic((m) => ({ ...m, recording: false }));
      if (blob) {
        saveBlob(blob, `${song?.title ?? "karaoke"} - gravação.${blob.type.includes("mp4") ? "m4a" : "webm"}`);
        toast("Gravação salva nos downloads.");
      }
    } else {
      p.startRecording();
      setMic((m) => ({ ...m, recording: true }));
      if (!p.playing) {
        void p.play();
        setPlaying(true);
      }
    }
  }, [song, toast]);

  const changePitch = useCallback((d: number) => setSemitones((s) => Math.max(-6, Math.min(6, s + d))), []);
  const changeRate = useCallback((d: number) => setRate((r) => RATES[Math.max(0, Math.min(RATES.length - 1, RATES.indexOf(r) + d))]), []);

  // ---------- Sincronizar no ritmo ----------
  const startTapSync = useCallback((text: string) => {
    const lines = textLines(text);
    if (!lines.length) return;
    setLyricsDialog(false);
    setMixerOpen(false);
    setTap({ lines, times: lines.map(() => null), idx: 0, end: null });
    playerRef.current?.pause();
    playerRef.current?.seek(0);
    setPlaying(false);
  }, []);

  const tapMark = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    if (!p.playing) {
      void p.play();
      setPlaying(true);
      return;
    }
    setTap((s) => {
      if (!s) return s;
      if (s.idx < s.lines.length) {
        const times = [...s.times];
        times[s.idx] = Math.max(0, p.currentTime - 0.1); // compensa um pouco o tempo de reação
        return { ...s, times, idx: s.idx + 1 };
      }
      return s.end === null ? { ...s, end: p.currentTime } : s;
    });
  }, []);

  const tapUndo = useCallback(() => {
    setTap((s) => {
      if (!s || s.idx === 0) return s;
      if (s.end !== null) return { ...s, end: null };
      const times = [...s.times];
      const idx = s.idx - 1;
      const back = times[idx];
      times[idx] = null;
      if (back != null) playerRef.current?.seek(Math.max(0, back - 3));
      return { ...s, times, idx };
    });
  }, []);

  const tapSave = useCallback(async () => {
    if (!tap) return;
    try {
      const l = await api.setLyrics(songId, { text: buildLrc(tap.lines, tap.times, tap.end) }, 0);
      setLyrics(l);
      setOffset(0);
      offsetSaved.current = 0;
      setTap(null);
      toast("Letra sincronizada salva para todo mundo.");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }, [tap, songId, toast]);

  // Modo TV: executa os comandos do celular e manda o estado de volta.
  useEffect(() => {
    if (!remote) return;
    const onCmd = (e: Event) => {
      const cmd = (e as CustomEvent<RemoteCommand>).detail;
      const p = playerRef.current;
      if (!p) return;
      switch (cmd.type) {
        case "toggle":
          toggle();
          break;
        case "seek":
          seek(p.currentTime + (cmd.value ?? 0));
          break;
        case "restart":
          seek(0);
          break;
        case "stem":
          if (cmd.stem) setStemMuted(cmd.stem, !muted[cmd.stem]);
          break;
        case "pitch":
          changePitch(cmd.value ?? 0);
          break;
        case "pitch-reset":
          setSemitones(0);
          break;
        case "rate":
          changeRate(cmd.value ?? 0);
          break;
        case "offset":
          setOffset((o) => Math.round((o + (cmd.value ?? 0)) * 10) / 10);
          break;
      }
    };
    addEventListener("karaoke:remote", onCmd);
    return () => removeEventListener("karaoke:remote", onCmd);
  }, [remote, toggle, seek, setStemMuted, muted, changePitch, changeRate]);

  const remoteState = useRef<Record<string, unknown>>({});
  remoteState.current = {
    song_id: songId,
    title: song?.title,
    artist: song?.artist,
    has_cover: song?.has_cover,
    stems: song?.stems ?? [],
    muted,
    playing,
    time,
    duration: playerRef.current?.duration || song?.duration || 0,
    semitones,
    rate,
    offset,
    singer,
    loading: !!loading,
  };
  useEffect(() => {
    if (!remote) return;
    const send = () => api.sendState(remote, remoteState.current).catch(() => {});
    send();
    const t = setInterval(send, 1000);
    return () => clearInterval(t);
  }, [remote]);

  // Atalhos de teclado.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || lyricsDialog) return;
      const p = playerRef.current;
      if (tap) {
        if (e.code === "Space" || e.code === "Enter" || e.code === "ArrowDown") {
          e.preventDefault();
          tapMark();
        } else if (e.code === "Backspace") {
          e.preventDefault();
          tapUndo();
        } else if (e.code === "KeyP") toggle();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        toggle();
      } else if (e.code === "ArrowLeft" && p) seek(p.currentTime - 5);
      else if (e.code === "ArrowRight" && p) seek(p.currentTime + 5);
      else if (e.key === "v" || e.key === "V") setStemMuted("vocals", !muted.vocals);
      else if ((e.key === "b" || e.key === "B") && song?.stems.includes("backing")) setStemMuted("backing", !muted.backing);
      else if (e.key === "f" || e.key === "F") fullscreen();
      else if (e.key === "m" || e.key === "M") setMixerOpen((o) => !o);
      else if (e.key === "+" || e.key === "=") changePitch(1);
      else if (e.key === "-" || e.key === "_") changePitch(-1);
      else if (e.key === "]") changeRate(1);
      else if (e.key === "[") changeRate(-1);
      else if (e.key === "Escape" && !document.fullscreenElement) exit();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [toggle, seek, setStemMuted, fullscreen, muted, song, tap, tapMark, tapUndo, lyricsDialog, changePitch, changeRate]);

  const lines = useMemo(() => (lyrics?.synced ? parseLrc(lyrics.synced) : []), [lyrics]);
  const duration = playerRef.current?.duration || song?.duration || 0;
  const h = song ? hue(song.title + song.artist) : 300;
  const hasBacking = song?.stems.includes("backing") ?? false;

  return (
    <div
      ref={stageRef}
      className={`stage ${idle && playing && !mixerOpen && !tap ? "idle" : ""} ${mixerOpen ? "mixer-open" : ""}`}
      style={{ "--h": h } as React.CSSProperties}
    >
      <div className="stage-bg" />
      {song && api.coverUrl(song) && <div className="stage-cover-bg" style={{ backgroundImage: `url("${api.coverUrl(song)}")` }} />}

      <div className="stage-top">
        <button className="btn ghost round" title="Voltar (Esc)" onClick={exit}>
          ←
        </button>
        {song && (
          <div className="stage-title">
            {api.coverUrl(song) && <img className="stage-thumb" src={api.coverUrl(song)!} alt="" />}
            <div className="stage-title-text">
              <strong>{song.title}</strong>
              <span className="muted">
                {song.artist}
                {song.album && ` · ${song.album}`}
                {song.year ? ` (${song.year})` : ""}
              </span>
              {singer && <span className="singer-tag">🎤 {singer}</span>}
            </div>
          </div>
        )}
        <button className="btn ghost round" onClick={() => setLyricsDialog(true)} title="Trocar a letra" disabled={!song}>
          ✎
        </button>
        <button className="btn ghost round" onClick={fullscreen} title="Tela cheia (F)">
          ⛶
        </button>
      </div>

      <div className="stage-lyrics" onClick={tap ? tapMark : undefined}>
        {error ? (
          <div className="stage-message">
            <p className="error">{error}</p>
            <button className="btn" onClick={exit}>
              Voltar
            </button>
          </div>
        ) : tap ? (
          <TapSyncView tap={tap} playing={playing} />
        ) : (
          <Lyrics
            lines={lyrics === undefined ? null : lines}
            plain={lyrics?.plain ?? null}
            time={time + offset}
            onSeek={(t) => seek(t - offset)}
            onFix={() => setLyricsDialog(true)}
          />
        )}
      </div>

      {nextUp && (
        <div className="next-up">
          <div className="muted small">Próxima da festa em {nextUp.left}s</div>
          <div className="next-up-title">
            🎤 <strong>{nextUp.entry.singer}</strong> canta <strong>{nextUp.entry.title}</strong>
          </div>
          <div className="row">
            <button className="btn primary" onClick={() => setNextUp({ ...nextUp, left: 0 })}>
              Começar agora
            </button>
            <button className="btn ghost" onClick={() => setNextUp(null)}>
              Esperar
            </button>
          </div>
        </div>
      )}

      <div className="stage-controls">
        {loading && !error ? (
          <div className="loading-stems">
            <div className="progress">
              <div style={{ width: `${(loading.done / Math.max(loading.total, 1)) * 100}%` }} />
            </div>
            <span className="muted small">
              Preparando faixas {loading.done}/{loading.total}…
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
                style={
                  {
                    "--fill": `${(time / (duration || 1)) * 100}%`,
                    "--buffered": `${Math.max(buffered, time / (duration || 1)) * 100}%`,
                  } as React.CSSProperties
                }
                className="seek-bar"
              />
              <span className="time">{fmtTime(duration)}</span>
            </div>
            {tap ? (
              <div className="transport tap-transport">
                <button className="btn ghost" onClick={() => setTap(null)}>
                  Cancelar
                </button>
                <div className="transport-center">
                  <button className="btn ghost" onClick={tapUndo} disabled={tap.idx === 0} title="Desfazer (Backspace)">
                    ↶ Desfazer
                  </button>
                  <button className="play-btn tap-btn" onClick={tapMark} title="Marcar (Espaço)">
                    {playing ? "●" : "▶"}
                  </button>
                  <button className="btn ghost round" onClick={toggle} title="Pausar (P)">
                    {playing ? "❚❚" : "▶"}
                  </button>
                </div>
                <button className="btn primary" onClick={tapSave} disabled={tap.idx === 0}>
                  Salvar
                </button>
              </div>
            ) : (
              <div className="transport">
                <div className="chips">
                  <button
                    className={`btn chip ${muted.vocals ? "" : "on"}`}
                    onClick={() => setStemMuted("vocals", !muted.vocals)}
                    title="Voz guia (V)"
                  >
                    🎤 Voz guia {muted.vocals ? "desligada" : "ligada"}
                  </button>
                  {hasBacking && (
                    <button className={`btn chip ${muted.backing ? "" : "on"}`} onClick={() => setStemMuted("backing", !muted.backing)} title="Coro (B)">
                      👥 Coro {muted.backing ? "desligado" : "ligado"}
                    </button>
                  )}
                </div>
                <div className="transport-center">
                  <button className="btn ghost round" onClick={() => seek(time - 10)} title="Voltar 10s">
                    ↺
                  </button>
                  <button className={`play-btn ${buffering ? "is-buffering" : ""}`} onClick={toggle} title="Tocar/pausar (Espaço)">
                    {playing ? "❚❚" : "▶"}
                  </button>
                  <button className="btn ghost round" onClick={() => seek(time + 10)} title="Avançar 10s">
                    ↻
                  </button>
                </div>
                <div className="chips chips-right">
                  {(semitones !== 0 || rate !== 1) && (
                    <span className="badge badge-full" title="Tom e velocidade">
                      {semitones !== 0 && `${semitones > 0 ? "+" : ""}${semitones} tom`}
                      {semitones !== 0 && rate !== 1 && " · "}
                      {rate !== 1 && `${Math.round(rate * 100)}%`}
                    </span>
                  )}
                  <button className={`btn chip ${mixerOpen ? "on" : ""}`} onClick={() => setMixerOpen((o) => !o)} title="Mixer, tom e velocidade (M)">
                    🎛️ Mixer
                  </button>
                </div>
              </div>
            )}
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

          <div className="knobs">
            <Stepper
              label="Tom"
              value={semitones === 0 ? "original" : `${semitones > 0 ? "+" : ""}${semitones} semitom${Math.abs(semitones) > 1 ? "s" : ""}`}
              onDown={() => changePitch(-1)}
              onUp={() => changePitch(1)}
              onReset={semitones !== 0 ? () => setSemitones(0) : undefined}
              disabled={playerRef.current ? !playerRef.current.pitchSupported : false}
              hint="- / +"
            />
            <Stepper
              label="Velocidade"
              value={rate === 1 ? "normal" : `${Math.round(rate * 100)}%`}
              onDown={() => changeRate(-1)}
              onUp={() => changeRate(1)}
              onReset={rate !== 1 ? () => setRate(1) : undefined}
              hint="[ / ]"
            />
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
          {lyrics && lyrics.status !== "not_found" && lines.length > 0 && (
            <div className="offset">
              <div className="strip-name">
                Sincronia da letra
                <span className="muted small">
                  {offset > 0 ? "+" : ""}
                  {offset.toFixed(1)}s · salva para todos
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
          )}
          <div className="offset mic-panel">
            <div className="strip-name">
              Microfone
              <button className={`btn chip ${mic.on ? "on" : ""}`} onClick={toggleMic}>
                🎙️ {mic.on ? "Ligado" : "Ligar"}
              </button>
            </div>
            {mic.on && (
              <>
                <label className="mini-slider">
                  <span>Ouvir minha voz {mic.monitor === 0 ? "(desligado)" : ""}</span>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.01}
                    value={mic.monitor}
                    style={{ "--fill": `${(mic.monitor / 1.5) * 100}%` } as React.CSSProperties}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setMic((m) => ({ ...m, monitor: v }));
                      playerRef.current?.setMonitor(v);
                    }}
                  />
                </label>
                <label className="mini-slider">
                  <span>Eco</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={mic.echo}
                    style={{ "--fill": `${mic.echo * 100}%` } as React.CSSProperties}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setMic((m) => ({ ...m, echo: v }));
                      playerRef.current?.setEcho(v);
                    }}
                  />
                </label>
                <p className="muted small">Para ouvir a própria voz, use fone de ouvido (nas caixas o microfone apita).</p>
              </>
            )}
            <button className={`btn ${mic.recording ? "danger" : "ghost"}`} onClick={toggleRecording}>
              {mic.recording ? "⏹ Parar e salvar gravação" : "⏺ Gravar apresentação"}
            </button>
          </div>

          <button className="btn ghost" onClick={() => setLyricsDialog(true)}>
            ✎ Letra errada? Trocar ou sincronizar
          </button>
          <p className="muted small shortcuts">Espaço tocar · ←/→ 5s · V voz · {hasBacking ? "B coro · " : ""}-/+ tom · [/] velocidade · F tela cheia</p>
        </aside>
      )}

      {lyricsDialog && song && (
        <LyricsDialog
          song={song}
          current={lyrics ?? null}
          onClose={() => setLyricsDialog(false)}
          onSaved={(l) => {
            setLyrics(l);
            setOffset(l.offset);
            offsetSaved.current = l.offset;
            setLyricsDialog(false);
            toast(l.synced ? "Letra trocada." : "Letra salva sem tempos. Use \"Sincronizar no ritmo\" para marcar as linhas.");
          }}
          onStartTapSync={startTapSync}
        />
      )}
    </div>
  );
}

function Stepper({
  label,
  value,
  onDown,
  onUp,
  onReset,
  disabled,
  hint,
}: {
  label: string;
  value: string;
  onDown: () => void;
  onUp: () => void;
  onReset?: () => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <div className="stepper">
      <div className="strip-name">
        {label}
        <span className="muted small">{hint}</span>
      </div>
      <div className="stepper-row">
        <button className="btn ghost round" onClick={onDown} disabled={disabled} aria-label={`${label} menos`}>
          −
        </button>
        <button className="stepper-value" onClick={onReset} disabled={!onReset} title={onReset ? "Voltar ao normal" : undefined}>
          {disabled ? "indisponível" : value}
        </button>
        <button className="btn ghost round" onClick={onUp} disabled={disabled} aria-label={`${label} mais`}>
          +
        </button>
      </div>
    </div>
  );
}

/** Modo de sincronizar: mostra a linha a marcar e as próximas. */
function TapSyncView({ tap, playing }: { tap: TapSync; playing: boolean }) {
  const done = tap.idx >= tap.lines.length;
  return (
    <div className="karaoke-lines tap-sync">
      <p className="muted small">
        {!playing
          ? "Toque ▶ para começar. Depois toque na tela (ou Espaço) quando cada linha começar a ser cantada."
          : done
            ? tap.end === null
              ? "Última linha marcada. Toque mais uma vez quando ela terminar, ou salve."
              : "Tudo marcado. Salve para todo mundo usar."
            : `Linha ${tap.idx + 1} de ${tap.lines.length}`}
      </p>
      <p className="line line-prev">{tap.idx > 0 ? tap.lines[tap.idx - 1] : ""}</p>
      <p className="line line-current">{done ? "✓" : tap.lines[tap.idx]}</p>
      {tap.lines.slice(tap.idx + 1, tap.idx + 3).map((l, k) => (
        <p key={tap.idx + k} className={`line line-next ${k === 1 ? "far" : ""}`}>
          {l}
        </p>
      ))}
    </div>
  );
}

/** Letra linha a linha: a linha atual em destaque, a anterior apagada e as próximas abaixo. */
function Lyrics({
  lines,
  plain,
  time,
  onSeek,
  onFix,
}: {
  lines: LyricLine[] | null;
  plain: string | null;
  time: number;
  onSeek: (t: number) => void;
  onFix: () => void;
}) {
  if (lines === null) return <div className="stage-message muted">Buscando letra…</div>;
  if (lines.length === 0) {
    return plain ? (
      <div className="plain-wrap">
        <pre className="plain-lyrics">{plain}</pre>
        <button className="btn ghost" onClick={onFix}>
          🎯 Essa letra não tem tempos. Sincronizar no ritmo
        </button>
      </div>
    ) : (
      <div className="stage-message muted">
        <p>Letra não encontrada no LRCLIB.</p>
        <button className="btn" onClick={onFix}>
          Buscar outra ou colar a letra
        </button>
      </div>
    );
  }

  const i = activeLine(lines, time);
  const cur = i >= 0 ? lines[i] : null;
  const next = lines[i + 1];

  // Linha vazia (instrumental) ou antes da primeira linha: mostra contagem regressiva.
  const waiting = !cur || !cur.text;
  const untilNext = next ? next.time - time : Infinity;
  const countdown = waiting && untilNext <= 4 && untilNext > 0 ? Math.ceil(untilNext) : null;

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
        <p key={i} className="line line-current">
          {cur!.text}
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
