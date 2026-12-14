import { useCallback, useEffect, useState } from "react";
import type { User } from "../../shared/types.ts";
import { api, type PartyEntry } from "../lib/api.ts";
import { Cover } from "./Cover.tsx";
import { Player, type RemoteCommand } from "./Player.tsx";

const ROOM_KEY = "karaoke:tv-room";

type Now = { songId: string; entryId: string | null; key: number };

/**
 * Modo TV: tela cheia com o palco; o celular controla pelo código da sala.
 * Sem música tocando, mostra o código e a fila da festa.
 */
export function TvMode({ user }: { user: User }) {
  const [code, setCode] = useState<string | null>(null);
  const [party, setParty] = useState<PartyEntry[]>([]);
  const [now, setNow] = useState<Now | null>(null);
  const [armed, setArmed] = useState(false);
  const [lost, setLost] = useState(false);

  const open = useCallback((songId: string, entryId: string | null) => setNow({ songId, entryId, key: Date.now() }), []);

  // Abre (ou reaproveita) a sala e escuta os comandos.
  useEffect(() => {
    let es: EventSource | null = null;
    let retry = 0;
    let closed = false;
    const connect = async () => {
      try {
        const { code } = await api.openRoom(localStorage.getItem(ROOM_KEY) ?? undefined);
        if (closed) return;
        localStorage.setItem(ROOM_KEY, code);
        setCode(code);
        es = new EventSource(api.roomEventsUrl(code, "tv"));
        es.addEventListener("hello", (e) => {
          setLost(false);
          setParty(JSON.parse((e as MessageEvent).data).party);
        });
        es.addEventListener("party", (e) => setParty(JSON.parse((e as MessageEvent).data)));
        es.addEventListener("command", (e) => {
          const cmd = JSON.parse((e as MessageEvent).data) as RemoteCommand & { song_id?: string; entry_id?: string };
          if (cmd.type === "open" && cmd.song_id) open(cmd.song_id, cmd.entry_id ?? null);
          else if (cmd.type === "close") setNow(null);
          else dispatchEvent(new CustomEvent("karaoke:remote", { detail: cmd }));
        });
        es.onerror = () => {
          // O servidor reiniciou (a sala some): abre de novo.
          setLost(true);
          es?.close();
          if (!closed) retry = window.setTimeout(connect, 3000);
        };
      } catch {
        if (!closed) retry = window.setTimeout(connect, 5000);
      }
    };
    void connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      es?.close();
    };
  }, [open]);

  useEffect(() => {
    if (!code || now) return;
    const t = setInterval(() => api.sendState(code, { idle: true }).catch(() => {}), 3000);
    void api.sendState(code, { idle: true }).catch(() => {});
    return () => clearInterval(t);
  }, [code, now]);

  const controlUrl = code ? `${location.origin}/#/controle/${code}` : "";

  if (!armed) {
    // O navegador só deixa tocar som depois de um toque na página.
    return (
      <div className="tv-idle" onClick={() => setArmed(true)}>
        <div className="tv-card">
          <div className="brand big">
            <span className="brand-mark">♪</span> Karaokê na TV
          </div>
          <button className="btn primary big" onClick={() => setArmed(true)}>
            Toque para ativar o som
          </button>
          <p className="muted">Depois disso, controle tudo pelo celular.</p>
        </div>
      </div>
    );
  }

  if (now && code) {
    return (
      <Player
        key={now.key}
        songId={now.songId}
        partyEntryId={now.entryId}
        user={user}
        remote={code}
        onExit={() => setNow(null)}
        onOpenEntry={(e) => open(e.song_id, e.id)}
      />
    );
  }

  return (
    <div className="tv-idle">
      <div className="tv-card">
        <div className="muted">Controle pelo celular: abra</div>
        <div className="tv-url">{controlUrl.replace(/^https?:\/\//, "")}</div>
        <div className="muted">ou entre em Controle remoto e digite</div>
        <div className="tv-code">{code ?? "····"}</div>
        {lost && <div className="muted small">Reconectando…</div>}
      </div>
      <div className="tv-party">
        <h2>Fila da festa</h2>
        {party.length === 0 ? (
          <p className="muted">Vazia. Adicione músicas pelo celular.</p>
        ) : (
          <>
            {party.slice(0, 6).map((e, i) => (
              <div key={e.id} className="tv-party-row">
                <span className="party-pos">{i + 1}</span>
                <Cover song={{ id: e.song_id, title: e.title, artist: e.artist, has_cover: e.has_cover }} size="sm" />
                <div className="grow">
                  <strong>{e.title}</strong>
                  <div className="muted small">🎤 {e.singer}</div>
                </div>
              </div>
            ))}
            <button className="btn primary big" onClick={() => open(party[0].song_id, party[0].id)}>
              ▶ Começar a festa
            </button>
          </>
        )}
        <a className="btn ghost" href="#/">
          Sair do modo TV
        </a>
      </div>
    </div>
  );
}
