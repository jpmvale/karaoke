import { useEffect, useMemo, useState } from "react";
import type { Song, StemName } from "../../shared/types.ts";
import { api, type PartyEntry } from "../lib/api.ts";
import { fmtTime, STEM_ICON, STEM_LABEL } from "../lib/labels.ts";
import { Cover } from "./Cover.tsx";
import { partyHref } from "./Party.tsx";
import { useToast } from "./Toast.tsx";

interface TvState {
  idle?: boolean;
  song_id?: string;
  title?: string;
  artist?: string;
  has_cover?: boolean;
  stems?: StemName[];
  muted?: Record<string, boolean>;
  playing?: boolean;
  time?: number;
  duration?: number;
  semitones?: number;
  rate?: number;
  singer?: string | null;
  loading?: boolean;
}

/** Controle remoto pelo celular para o modo TV. */
export function RemoteControl({ code: initial }: { code: string | null }) {
  const toast = useToast();
  const [input, setInput] = useState(initial ?? localStorage.getItem("karaoke:remote-code") ?? "");
  const [code, setCode] = useState<string | null>(initial);
  const [state, setState] = useState<TvState | null>(null);
  const [tvOnline, setTvOnline] = useState(true);
  const [party, setParty] = useState<PartyEntry[]>([]);
  const [songs, setSongs] = useState<Song[]>([]);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!code) return;
    localStorage.setItem("karaoke:remote-code", code);
    let es: EventSource | null = null;
    let retry = 0;
    const connect = () => {
      api.room(code).then(
        (r) => {
          setTvOnline(r.tv_online);
          es = new EventSource(api.roomEventsUrl(code, "ctrl"));
          es.addEventListener("hello", (e) => {
            const d = JSON.parse((e as MessageEvent).data);
            setState(d.state);
            setParty(d.party);
          });
          es.addEventListener("state", (e) => setState(JSON.parse((e as MessageEvent).data)));
          es.addEventListener("party", (e) => setParty(JSON.parse((e as MessageEvent).data)));
          es.addEventListener("tv", (e) => setTvOnline(JSON.parse((e as MessageEvent).data).online));
          es.onerror = () => {
            es?.close();
            retry = window.setTimeout(connect, 3000);
          };
        },
        (e: Error) => {
          toast(e.message, "error");
          setCode(null);
        },
      );
    };
    connect();
    api.listSongs().then(setSongs, () => {});
    return () => {
      clearTimeout(retry);
      es?.close();
    };
  }, [code, toast]);

  const cmd = (c: Record<string, unknown>) =>
    code &&
    api.sendCommand(code, c).then(
      (r) => setTvOnline(r.tv_online),
      (e: Error) => toast(e.message, "error"),
    );

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return songs.filter((s) => s.status === "done" && (s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q))).slice(0, 8);
  }, [songs, query]);

  if (!code) {
    return (
      <section className="narrow">
        <h1>Controle remoto</h1>
        <p className="muted">Abra o Modo TV na televisão (menu do seu usuário → Modo TV) e digite aqui o código que aparece na tela.</p>
        <form
          className="panel form inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            setCode(input.trim());
            location.hash = `#/controle/${input.trim()}`;
          }}
        >
          <label className="field">
            <span>Código da TV</span>
            <input value={input} onChange={(e) => setInput(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" placeholder="1234" autoFocus />
          </label>
          <button className="btn primary" disabled={input.length !== 4}>
            Conectar
          </button>
        </form>
      </section>
    );
  }

  const playing = state && !state.idle && state.song_id;
  return (
    <section className="narrow remote">
      <div className="page-head">
        <h1>📱 TV {code}</h1>
        <span className={`pc-status ${tvOnline ? "pc-on" : "pc-off"}`}>
          <span className="dot" /> {tvOnline ? "TV conectada" : "TV desconectada"}
        </span>
      </div>

      {playing ? (
        <div className="panel remote-now">
          <div className="row nowrap">
            <Cover song={{ id: state.song_id!, title: state.title ?? "", artist: state.artist ?? "", has_cover: !!state.has_cover }} size="sm" />
            <div className="grow">
              <strong>{state.title}</strong>
              <div className="muted small">
                {state.artist}
                {state.singer && ` · 🎤 ${state.singer}`}
              </div>
            </div>
          </div>
          <div className="progress">
            <div style={{ width: `${((state.time ?? 0) / (state.duration || 1)) * 100}%` }} />
          </div>
          <div className="muted small remote-time">
            {fmtTime(state.time)} / {fmtTime(state.duration)}
          </div>
          <div className="remote-transport">
            <button className="btn round big" onClick={() => cmd({ type: "seek", value: -10 })}>
              ↺
            </button>
            <button className="play-btn" onClick={() => cmd({ type: "toggle" })}>
              {state.playing ? "❚❚" : "▶"}
            </button>
            <button className="btn round big" onClick={() => cmd({ type: "seek", value: 10 })}>
              ↻
            </button>
          </div>
          <div className="remote-grid">
            {(state.stems ?? []).map((s) => (
              <button key={s} className={`btn chip ${state.muted?.[s] ? "" : "on"}`} onClick={() => cmd({ type: "stem", stem: s })}>
                {STEM_ICON[s]} {STEM_LABEL[s]}
              </button>
            ))}
          </div>
          <div className="remote-grid">
            <button className="btn" onClick={() => cmd({ type: "pitch", value: -1 })}>
              Tom −
            </button>
            <button className="btn ghost" onClick={() => cmd({ type: "pitch-reset" })}>
              {state.semitones ? `${state.semitones > 0 ? "+" : ""}${state.semitones}` : "Tom original"}
            </button>
            <button className="btn" onClick={() => cmd({ type: "pitch", value: 1 })}>
              Tom +
            </button>
            <button className="btn" onClick={() => cmd({ type: "rate", value: -1 })}>
              Mais lenta
            </button>
            <span className="btn ghost">{Math.round((state.rate ?? 1) * 100)}%</span>
            <button className="btn" onClick={() => cmd({ type: "rate", value: 1 })}>
              Mais rápida
            </button>
            <button className="btn" onClick={() => cmd({ type: "offset", value: -0.2 })}>
              Letra atrasar
            </button>
            <button className="btn ghost" onClick={() => cmd({ type: "restart" })}>
              Do início
            </button>
            <button className="btn" onClick={() => cmd({ type: "offset", value: 0.2 })}>
              Letra adiantar
            </button>
          </div>
          <button className="btn ghost danger" onClick={() => cmd({ type: "close" })}>
            Parar e voltar à tela inicial da TV
          </button>
        </div>
      ) : (
        <p className="muted">Nada tocando na TV. Escolha uma música abaixo ou comece a fila da festa.</p>
      )}

      <div className="panel form">
        <label className="field">
          <span>Tocar na TV</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar música ou artista…" />
        </label>
        {results.length > 0 && (
          <div className="pick-list">
            {results.map((s) => (
              <div key={s.id} className="pick">
                <Cover song={s} size="sm" />
                <span className="grow ellipsis">
                  <strong>{s.title}</strong> <span className="muted">· {s.artist}</span>
                </span>
                <button className="btn" onClick={() => (cmd({ type: "open", song_id: s.id }), setQuery(""))}>
                  ▶ Agora
                </button>
                <button
                  className="btn ghost"
                  onClick={() =>
                    api.addToParty(s.id, localStorage.getItem("karaoke:singer") ?? "").then(
                      () => (toast(`"${s.title}" na fila da festa.`), setQuery("")),
                      (e: Error) => toast(e.message, "error"),
                    )
                  }
                >
                  + Festa
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <h2 className="section-title">
        Fila da festa <span className="count">{party.length}</span>
      </h2>
      <div className="panel table">
        {party.length === 0 && <p className="muted">Vazia.</p>}
        {party.map((e, i) => (
          <div key={e.id} className="table-row">
            <span className="party-pos">{i + 1}</span>
            <div className="grow">
              <strong>{e.title}</strong>
              <div className="muted small">🎤 {e.singer}</div>
            </div>
            <button className="btn ghost icon" title="Tocar agora na TV" onClick={() => cmd({ type: "open", song_id: e.song_id, entry_id: e.id })}>
              ▶
            </button>
            <button className="btn ghost danger icon" title="Tirar da fila" onClick={() => api.removeFromParty(e.id).then(setParty)}>
              ✕
            </button>
          </div>
        ))}
      </div>
      <p className="muted small">
        Sem TV? <a href={party[0] ? partyHref(party[0]) : "#/festa"}>Abra o palco neste aparelho</a>.
      </p>
    </section>
  );
}
