import type { Song, StemName, WorkerStatus } from "../../shared/types.ts";

export const STEM_LABEL: Record<StemName, string> = {
  vocals: "Voz",
  backing: "Coro",
  instrumental: "Instrumental",
  drums: "Bateria",
  bass: "Baixo",
  guitar: "Guitarra",
  piano: "Piano",
  other: "Outros",
};

export const STEM_ICON: Record<StemName, string> = {
  vocals: "🎤",
  backing: "👥",
  instrumental: "🎼",
  drums: "🥁",
  bass: "🎸",
  guitar: "🎸",
  piano: "🎹",
  other: "🎶",
};

export const STEM_COLOR: Record<StemName, string> = {
  vocals: "#ff4f8b",
  backing: "#e57bff",
  instrumental: "#8b7bff",
  drums: "#ffb347",
  bass: "#4fd1c5",
  guitar: "#ff7a59",
  piano: "#7cc6ff",
  other: "#b8e986",
};

export type DisplayStatus = { label: string; tone: "ok" | "wait" | "busy" | "off" | "error"; detail?: string };

export const STAGE_LABEL: Record<string, string> = {
  download: "Baixando o áudio",
  voice: "Separando a voz",
  instruments: "Separando os instrumentos",
  backing: "Separando o coro",
  encode: "Convertendo as faixas",
  upload: "Enviando as faixas",
};

/** "~3 min", "~40 s", "~1 h 10 min". */
export function fmtEta(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  if (seconds < 60) return `~${Math.max(5, Math.round(seconds / 5) * 5)} s`;
  const min = Math.round(seconds / 60);
  if (min < 60) return `~${min} min`;
  return `~${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ""}`.trim();
}

export function fmtBytes(b: number): string {
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(b / 1024 ** 3).toFixed(1)} GB`;
}

/** Status que a pessoa vê, levando em conta se o PC está ligado. */
export function displayStatus(song: Song, worker: WorkerStatus | null): DisplayStatus {
  const online = worker?.online ?? false;
  switch (song.status) {
    case "done":
      return { label: "Pronta", tone: "ok" };
    case "error":
      return { label: "Erro", tone: "error", detail: song.error ?? undefined };
    case "processing": {
      if (!online) return { label: "PC desligado", tone: "off", detail: "Estava sendo separada; recomeça quando o PC ligar." };
      const stage = song.stage ? STAGE_LABEL[song.stage] ?? "Separando" : "Separando na GPU";
      const eta = fmtEta(song.eta_seconds);
      return { label: `${song.progress != null ? `${Math.round(song.progress * 100)}%` : "Separando…"}`, tone: "busy", detail: `${stage}…${eta ? ` falta ${eta}` : ""}` };
    }
    case "queued": {
      const eta = fmtEta(song.eta_seconds);
      return online
        ? {
            label: song.queue_position === 1 ? "Próxima da fila" : `Na fila · ${song.queue_position}º`,
            tone: "wait",
            detail: eta ? `Fica pronta em ${eta}` : undefined,
          }
        : {
            label: "PC desligado",
            tone: "off",
            detail: `Pedido guardado (${song.queue_position}º na fila). A separação começa quando o PC ligar.`,
          };
    }
  }
}

export function fmtTime(t: number | null | undefined): string {
  if (t == null || !Number.isFinite(t)) return "–:––";
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function timeAgo(iso: string | null): string {
  if (!iso) return "nunca";
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "agora";
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  return `há ${Math.floor(s / 86400)} dias`;
}

/** Cor estável a partir do texto, para as capas geradas. */
export function hue(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return h;
}
