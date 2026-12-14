import type { Role, SeparationMode, Song, User, WorkerStatus } from "../../shared/types.ts";

async function json<T>(res: Response): Promise<T> {
  if (res.status === 401 && !res.url.endsWith("/api/login")) dispatchEvent(new Event("karaoke:unauthorized"));
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `erro ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export interface LyricsResult {
  status: "found" | "not_found" | "manual";
  synced: string | null;
  plain: string | null;
  source: { id: number; track: string; artist: string } | null;
  /** Ajuste de sincronia salvo no servidor, em segundos. */
  offset: number;
}

export interface LyricsCandidate {
  id: number;
  track: string;
  artist: string;
  album: string | null;
  duration: number;
  synced: boolean;
  preview: string;
}

const send = (method: string, url: string, body?: unknown) =>
  fetch(url, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const api = {
  me: () => fetch("/api/me").then((r) => json<{ user: User | null }>(r)),
  login: (username: string, password: string) => send("POST", "/api/login", { username, password }).then((r) => json<{ user: User }>(r)),
  logout: () => send("POST", "/api/logout").then((r) => json<{ ok: true }>(r)),
  changePassword: (current: string, next: string) => send("POST", "/api/me/password", { current, next }).then((r) => json<{ ok: true }>(r)),
  status: () => fetch("/api/status").then((r) => json<{ worker: WorkerStatus }>(r)),

  listSongs: () => fetch("/api/songs").then((r) => json<Song[]>(r)),
  getSong: (id: string) => fetch(`/api/songs/${id}`).then((r) => json<Song>(r)),
  lyrics: (id: string) => fetch(`/api/songs/${id}/lyrics`).then((r) => json<LyricsResult>(r)),
  searchLyrics: (id: string, q: string) =>
    fetch(`/api/songs/${id}/lyrics/search?${new URLSearchParams({ q })}`).then((r) => json<LyricsCandidate[]>(r)),
  setLyrics: (id: string, data: { lrclib_id: number } | { text: string }, offset = 0) =>
    send("PUT", `/api/songs/${id}/lyrics`, { ...data, offset }).then((r) => json<LyricsResult>(r)),
  setLyricsOffset: (id: string, offset: number) => send("PUT", `/api/songs/${id}/lyrics/offset`, { offset }).then((r) => json<LyricsResult>(r)),
  updateSong: (id: string, data: { title: string; artist: string }) => send("PATCH", `/api/songs/${id}`, data).then((r) => json<Song>(r)),
  reprocess: (id: string, mode: SeparationMode) => send("POST", `/api/songs/${id}/reprocess`, { mode }).then((r) => json<Song>(r)),
  remove: (id: string) => send("DELETE", `/api/songs/${id}`).then((r) => json<{ ok: true }>(r)),
  stemUrl: (id: string, stem: string) => `/api/songs/${id}/stems/${stem}`,
  refreshAlbum: (id: string) => send("POST", `/api/songs/${id}/album`).then((r) => json<Song>(r)),
  /** O parâmetro v muda quando o álbum muda, para o navegador não mostrar a capa antiga do cache. */
  coverUrl: (s: Song) => (s.has_cover ? `/api/songs/${s.id}/cover?v=${encodeURIComponent(`${s.album ?? ""}-${s.year ?? ""}`)}` : null),

  /** Upload com progresso (fetch ainda não reporta progresso de envio). */
  upload(
    data: { file: File; title: string; artist: string; mode: SeparationMode; duration: number | null },
    onProgress?: (fraction: number) => void,
  ): Promise<Song> {
    const form = new FormData();
    form.set("file", data.file);
    form.set("title", data.title);
    form.set("artist", data.artist);
    form.set("mode", data.mode);
    if (data.duration) form.set("duration", String(data.duration));
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/songs");
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        const body = JSON.parse(xhr.responseText || "{}") as Song & { error?: string };
        if (xhr.status === 401) dispatchEvent(new Event("karaoke:unauthorized"));
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new Error(body.error ?? `erro ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error("falha de rede no envio"));
      xhr.send(form);
    });
  },

  listUsers: () => fetch("/api/users").then((r) => json<User[]>(r)),
  createUser: (username: string, password: string, role: Role) => send("POST", "/api/users", { username, password, role }).then((r) => json<User>(r)),
  resetPassword: (id: string, password: string) => send("POST", `/api/users/${id}/password`, { password }).then((r) => json<{ ok: true }>(r)),
  deleteUser: (id: string) => send("DELETE", `/api/users/${id}`).then((r) => json<{ ok: true }>(r)),
};

/** Lê a duração do MP3 no navegador (ajuda o LRCLIB a achar a versão certa da letra). */
export function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    audio.preload = "metadata";
    audio.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(audio.duration) ? audio.duration : null);
    };
    audio.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    audio.src = url;
  });
}

/** Senha aleatória legível para novas contas. */
export function randomPassword(): string {
  const words = ["sol", "lua", "mar", "rio", "voz", "som", "tom", "dó", "ré", "mi", "fá", "lá", "si", "eco", "rap", "pop", "rock", "samba", "funk", "bossa", "jazz", "blues", "palco", "coro", "baile", "festa", "disco", "banda"];
  const pick = () => words[crypto.getRandomValues(new Uint32Array(1))[0] % words.length];
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 90 + 10;
  return `${pick()}-${pick()}-${pick()}-${n}`.normalize("NFD").replace(/[̀-ͯ]/g, "");
}
