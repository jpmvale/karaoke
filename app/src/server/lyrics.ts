/**
 * Letras do LRCLIB, guardadas no banco depois da primeira busca.
 * A pessoa pode trocar por outro resultado do LRCLIB, colar uma letra à mão ou sincronizar no ritmo.
 */
import { lyrics as lyricsDb, songs, type StoredLyrics } from "./db.ts";

const LRCLIB = process.env.LRCLIB_URL ?? "https://lrclib.net/api";
const UA = "karaoke-pessoal/0.2";
const TIMEOUT_MS = 15_000;
/** Letra não encontrada: tenta de novo depois desse tempo (alguém pode ter enviado ao LRCLIB). */
const RETRY_NOT_FOUND_MS = 7 * 24 * 3600 * 1000;

export interface LrclibTrack {
  id: number;
  trackName: string;
  artistName: string;
  albumName?: string | null;
  duration: number;
  instrumental?: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

/** Resultado de busca mostrado na troca de letra. */
export interface LyricsCandidate {
  id: number;
  track: string;
  artist: string;
  album: string | null;
  duration: number;
  synced: boolean;
  preview: string;
}

async function lrclib<T>(path: string): Promise<T | null> {
  const res = await fetch(`${LRCLIB}${path}`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`LRCLIB respondeu ${res.status}`);
  return (await res.json()) as T;
}

const hasText = (t: LrclibTrack) => !!(t.syncedLyrics || t.plainLyrics);

/** Busca automática: casamento exato (com duração) e, se falhar, a busca textual. */
export async function lookup(artist: string, title: string, duration: number | null): Promise<LrclibTrack | null> {
  if (artist && title) {
    const q = new URLSearchParams({ artist_name: artist, track_name: title });
    if (duration) q.set("duration", String(Math.round(duration)));
    const t = await lrclib<LrclibTrack>(`/get?${q}`);
    if (t && hasText(t)) return t;
  }
  const q = new URLSearchParams({ track_name: title });
  if (artist) q.set("artist_name", artist);
  const list = (await lrclib<LrclibTrack[]>(`/search?${q}`)) ?? [];
  return pickBest(list, duration);
}

/** Prefere letra sincronizada e a duração mais próxima da do arquivo. */
export function pickBest(list: LrclibTrack[], duration: number | null): LrclibTrack | null {
  const score = (t: LrclibTrack) => (t.syncedLyrics ? 0 : 1000) + (duration ? Math.abs(t.duration - duration) : 0);
  return list.filter(hasText).sort((a, b) => score(a) - score(b))[0] ?? null;
}

/** Busca livre para a pessoa escolher outra letra. */
export async function searchCandidates(query: string, duration: number | null): Promise<LyricsCandidate[]> {
  const list = (await lrclib<LrclibTrack[]>(`/search?${new URLSearchParams({ q: query })}`)) ?? [];
  const score = (t: LrclibTrack) => (t.syncedLyrics ? 0 : 60) + (duration ? Math.min(Math.abs(t.duration - duration), 60) : 0);
  return list
    .filter(hasText)
    .sort((a, b) => score(a) - score(b))
    .slice(0, 20)
    .map((t) => ({
      id: t.id,
      track: t.trackName,
      artist: t.artistName,
      album: t.albumName ?? null,
      duration: t.duration,
      synced: !!t.syncedLyrics,
      preview: firstLines(t.plainLyrics ?? stripTimes(t.syncedLyrics ?? ""), 2),
    }));
}

export async function getById(id: number): Promise<LrclibTrack | null> {
  return lrclib<LrclibTrack>(`/get/${id}`);
}

function stripTimes(lrc: string): string {
  return lrc
    .split(/\r?\n/)
    .map((l) => l.replace(/\[\d{1,3}:\d{1,2}(?:\.\d{1,3})?\]/g, "").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
function firstLines(text: string, n: number): string {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, n).join(" / ");
}

/** Letra guardada; busca no LRCLIB só na primeira vez (ou quando não achou há mais de uma semana). */
export async function lyricsFor(songId: string): Promise<StoredLyrics | null> {
  const song = songs.get(songId);
  if (!song) return null;
  const stored = lyricsDb.get(songId);
  const fresh = stored && (stored.status !== "not_found" || Date.now() - Date.parse(stored.updated_at) < RETRY_NOT_FOUND_MS);
  if (stored && fresh) return stored;

  const t = await lookup(song.artist, song.title, song.duration);
  lyricsDb.save(songId, t ? fromTrack(t) : { status: "not_found", synced: null, plain: null, source: null }, stored?.offset ?? 0);
  return lyricsDb.get(songId)!;
}

export function fromTrack(t: LrclibTrack) {
  return {
    status: "found" as const,
    synced: t.syncedLyrics,
    plain: t.plainLyrics ?? (t.syncedLyrics ? stripTimes(t.syncedLyrics) : null),
    source: { id: t.id, track: t.trackName, artist: t.artistName },
  };
}

/** Texto colado: se tiver marcações [mm:ss.xx] vira letra sincronizada; senão, só texto. */
export function fromPasted(text: string) {
  const clean = text.replace(/\r\n/g, "\n").trim().slice(0, 50_000);
  const synced = /^\s*\[\d{1,3}:\d{1,2}(?:\.\d{1,3})?\]/m.test(clean);
  return {
    status: "manual" as const,
    synced: synced ? clean : null,
    plain: synced ? stripTimes(clean) : clean,
    source: null,
  };
}
