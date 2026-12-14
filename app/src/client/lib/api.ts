import type { Role, SeparationMode, Settings, Song, User, WorkerInfo, WorkerStatus } from "../../shared/types.ts";

/** Erro da API com o corpo da resposta (ex.: song_id da música repetida). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function json<T>(res: Response): Promise<T> {
  if (res.status === 401 && !res.url.endsWith("/api/login")) dispatchEvent(new Event("karaoke:unauthorized"));
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (body.code === "must_change_password") dispatchEvent(new Event("karaoke:must-change-password"));
    throw new ApiError(body.error ?? `erro ${res.status}`, res.status, body);
  }
  return res.json() as Promise<T>;
}

export interface Playlist {
  id: string;
  name: string;
  owner: string | null;
  owner_id: string;
  song_ids: string[];
  created_at: string;
}

export interface Wish {
  id: string;
  title: string;
  artist: string;
  note: string | null;
  requested_by: string | null;
  requested_by_id: string | null;
  song_id: string | null;
  created_at: string;
}

export interface PartyEntry {
  id: string;
  song_id: string;
  title: string;
  artist: string;
  has_cover: boolean;
  singer: string;
  added_by: string | null;
  added_by_id: string | null;
}

export interface Play {
  song_id: string;
  title: string;
  artist: string;
  singer: string | null;
  played_at: string;
}

export interface Invite {
  token: string;
  role: Role;
  created_by: string | null;
  expires_at: string;
  used_by: string | null;
  used_at: string | null;
  created_at: string;
}

export interface Usage {
  pending: number;
  bytes: number;
  max_pending: number;
  quota_mb: number;
}

export interface Stats {
  totals: { songs: number; bytes: number; done: number; errors: number; pending: number };
  perMode: { mode: SeparationMode; n: number; avg_seconds: number; avg_duration: number }[];
  errors: { id: string; title: string; artist: string; error: string; created_at: string }[];
  perUser: { username: string; songs: number; bytes: number }[];
  disk: { free: number; total: number } | null;
  workers: WorkerInfo[];
}

export interface YoutubeInfo {
  url: string;
  title: string;
  artist: string;
  thumbnail: string | null;
  existing: { id: string; title: string; artist: string } | null;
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
  changePassword: (current: string, next: string) => send("POST", "/api/me/password", { current, next }).then((r) => json<{ ok: true; user: User }>(r)),
  status: () => fetch("/api/status").then((r) => json<{ worker: WorkerStatus }>(r)),
  usage: () => fetch("/api/songs/usage").then((r) => json<Usage>(r)),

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
  moveInQueue: (id: string, action: "top" | "up" | "down") => send("POST", `/api/songs/${id}/queue`, { action }).then((r) => json<{ ok: true }>(r)),
  setFavorite: (id: string, on: boolean) => send("PUT", `/api/songs/${id}/favorite`, { on }).then((r) => json<{ ok: true }>(r)),
  registerPlay: (id: string, singer?: string) => send("POST", `/api/songs/${id}/play`, { singer }).then((r) => json<{ ok: true }>(r)),
  stemUrl: (id: string, stem: string) => `/api/songs/${id}/stems/${stem}`,
  stemDownloadUrl: (id: string, stem: string) => `/api/songs/${id}/stems/${stem}?download=1`,
  youtubeInfo: (url: string) => fetch(`/api/songs/youtube-info?${new URLSearchParams({ url })}`).then((r) => json<YoutubeInfo>(r)),
  requestYoutube: (data: { url: string; title: string; artist: string; mode: SeparationMode; wish_id?: string }) =>
    send("POST", "/api/songs/youtube", data).then((r) => json<Song>(r)),
  refreshAlbum: (id: string) => send("POST", `/api/songs/${id}/album`).then((r) => json<Song>(r)),
  /** O parâmetro v muda quando o álbum muda, para o navegador não mostrar a capa antiga do cache. */
  coverUrl: (s: Pick<Song, "id" | "has_cover" | "album" | "year">) => (s.has_cover ? `/api/songs/${s.id}/cover?v=${encodeURIComponent(`${s.album ?? ""}-${s.year ?? ""}`)}` : null),

  /** Upload com progresso (fetch ainda não reporta progresso de envio). */
  upload(
    data: { file: File; title: string; artist: string; mode: SeparationMode; duration: number | null; wish_id?: string },
    onProgress?: (fraction: number) => void,
  ): Promise<Song> {
    const form = new FormData();
    form.set("file", data.file);
    form.set("title", data.title);
    form.set("artist", data.artist);
    form.set("mode", data.mode);
    if (data.duration) form.set("duration", String(data.duration));
    if (data.wish_id) form.set("wish_id", data.wish_id);
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/songs");
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        const body = JSON.parse(xhr.responseText || "{}") as Song & { error?: string };
        if (xhr.status === 401) dispatchEvent(new Event("karaoke:unauthorized"));
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new ApiError(body.error ?? `erro ${xhr.status}`, xhr.status, body as unknown as Record<string, unknown>));
      };
      xhr.onerror = () => reject(new Error("falha de rede no envio"));
      xhr.send(form);
    });
  },

  // Biblioteca
  playlists: () => fetch("/api/playlists").then((r) => json<Playlist[]>(r)),
  createPlaylist: (name: string, song_id?: string) => send("POST", "/api/playlists", { name, song_id }).then((r) => json<Playlist>(r)),
  updatePlaylist: (id: string, data: { name?: string; song_ids?: string[] }) => send("PATCH", `/api/playlists/${id}`, data).then((r) => json<Playlist>(r)),
  deletePlaylist: (id: string) => send("DELETE", `/api/playlists/${id}`).then((r) => json<{ ok: true }>(r)),
  addToPlaylist: (id: string, songId: string) => send("PUT", `/api/playlists/${id}/songs/${songId}`).then((r) => json<Playlist>(r)),
  removeFromPlaylist: (id: string, songId: string) => send("DELETE", `/api/playlists/${id}/songs/${songId}`).then((r) => json<Playlist>(r)),
  wishes: () => fetch("/api/wishes").then((r) => json<Wish[]>(r)),
  addWish: (data: { title: string; artist: string; note: string }) => send("POST", "/api/wishes", data).then((r) => json<Wish>(r)),
  deleteWish: (id: string) => send("DELETE", `/api/wishes/${id}`).then((r) => json<{ ok: true }>(r)),
  history: (limit = 30) => fetch(`/api/history?limit=${limit}`).then((r) => json<Play[]>(r)),

  // Fila da festa
  party: () => fetch("/api/party").then((r) => json<PartyEntry[]>(r)),
  addToParty: (song_id: string, singer: string) => send("POST", "/api/party", { song_id, singer }).then((r) => json<PartyEntry[]>(r)),
  removeFromParty: (id: string) => send("DELETE", `/api/party/${id}`).then((r) => json<PartyEntry[]>(r)),
  reorderParty: (ids: string[]) => send("PUT", "/api/party/order", { ids }).then((r) => json<PartyEntry[]>(r)),
  clearParty: () => send("DELETE", "/api/party").then((r) => json<PartyEntry[]>(r)),

  // Modo TV
  openRoom: (code?: string) => send("POST", "/api/remote/rooms", { code }).then((r) => json<{ code: string }>(r)),
  room: (code: string) => fetch(`/api/remote/rooms/${code}`).then((r) => json<{ code: string; state: unknown; tv_online: boolean }>(r)),
  sendCommand: (code: string, cmd: Record<string, unknown>) =>
    send("POST", `/api/remote/rooms/${code}/command`, cmd).then((r) => json<{ ok: true; tv_online: boolean }>(r)),
  sendState: (code: string, state: Record<string, unknown>) => send("POST", `/api/remote/rooms/${code}/state`, state).then((r) => json<{ ok: true }>(r)),
  roomEventsUrl: (code: string, role: "tv" | "ctrl") => `/api/remote/rooms/${code}/events?role=${role}`,

  // Convites (sem login)
  invite: (token: string) => fetch(`/api/invites/${token}`).then((r) => json<{ valid: boolean; role: Role }>(r)),
  acceptInvite: (token: string, username: string, password: string) =>
    send("POST", `/api/invites/${token}`, { username, password }).then((r) => json<{ user: User }>(r)),

  // Admin
  listUsers: () => fetch("/api/admin/users").then((r) => json<User[]>(r)),
  createUser: (username: string, password: string, role: Role) => send("POST", "/api/admin/users", { username, password, role }).then((r) => json<User>(r)),
  resetPassword: (id: string, password: string) => send("POST", `/api/admin/users/${id}/password`, { password }).then((r) => json<{ ok: true }>(r)),
  deleteUser: (id: string) => send("DELETE", `/api/admin/users/${id}`).then((r) => json<{ ok: true }>(r)),
  invites: () => fetch("/api/admin/invites").then((r) => json<Invite[]>(r)),
  createInvite: (role: Role, days: number) => send("POST", "/api/admin/invites", { role, days }).then((r) => json<Invite>(r)),
  deleteInvite: (token: string) => send("DELETE", `/api/admin/invites/${token}`).then((r) => json<{ ok: true }>(r)),
  settings: () => fetch("/api/admin/settings").then((r) => json<Settings>(r)),
  saveSettings: (s: Partial<Settings>) => send("PUT", "/api/admin/settings", s).then((r) => json<Settings>(r)),
  stats: () => fetch("/api/admin/stats").then((r) => json<Stats>(r)),
  forgetWorker: (id: string) => send("DELETE", `/api/admin/workers/${id}`).then((r) => json<{ ok: true }>(r)),
};

/** Lê a duração do áudio no navegador (ajuda o LRCLIB a achar a versão certa da letra). */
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
