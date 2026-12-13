import type { SeparationMode, Song } from "../../shared/types.ts";

async function json<T>(res: Response): Promise<T> {
  if (res.status === 401 && !res.url.endsWith("/api/login")) dispatchEvent(new Event("karaoke:unauthorized"));
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `erro ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export interface LyricsResult {
  synced: string | null;
  plain: string | null;
  source: { id: number; track: string; artist: string } | null;
}

const post = (url: string, body?: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const api = {
  me: () => fetch("/api/me").then((r) => json<{ loggedIn: boolean }>(r)),
  login: (password: string) => post("/api/login", { password }).then((r) => json<{ ok: true }>(r)),
  logout: () => post("/api/logout").then((r) => json<{ ok: true }>(r)),
  listSongs: () => fetch("/api/songs").then((r) => json<Song[]>(r)),
  getSong: (id: string) => fetch(`/api/songs/${id}`).then((r) => json<Song>(r)),
  lyrics: (id: string) => fetch(`/api/songs/${id}/lyrics`).then((r) => json<LyricsResult>(r)),
  upload: (data: { file: File; title: string; artist: string; mode: SeparationMode; duration: number | null }) => {
    const form = new FormData();
    form.set("file", data.file);
    form.set("title", data.title);
    form.set("artist", data.artist);
    form.set("mode", data.mode);
    if (data.duration) form.set("duration", String(data.duration));
    return fetch("/api/songs", { method: "POST", body: form }).then((r) => json<{ id: string }>(r));
  },
  reprocess: (id: string, mode: SeparationMode) =>
    post(`/api/songs/${id}/reprocess`, { mode }).then((r) => json<{ ok: true }>(r)),
  remove: (id: string) => fetch(`/api/songs/${id}`, { method: "DELETE" }).then((r) => json<{ ok: true }>(r)),
  stemUrl: (id: string, stem: string) => `/api/songs/${id}/stems/${stem}`,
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
