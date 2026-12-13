const LRCLIB = "https://lrclib.net/api";
const UA = "karaoke-pessoal/0.1";

interface LrclibTrack {
  id: number;
  trackName: string;
  artistName: string;
  duration: number;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

export interface LyricsResult {
  synced: string | null;
  plain: string | null;
  source: { id: number; track: string; artist: string } | null;
}

const EMPTY: LyricsResult = { synced: null, plain: null, source: null };
const cache = new Map<string, LyricsResult>();

/** Busca letra no LRCLIB: tenta o casamento exato (com duração) e cai para a busca textual. */
export async function findLyrics(artist: string, title: string, duration: number | null): Promise<LyricsResult> {
  const key = `${artist}\n${title}\n${duration ?? ""}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const result = await lookup(artist, title, duration);
  if (result.source) cache.set(key, result);
  return result;
}

async function lookup(artist: string, title: string, duration: number | null): Promise<LyricsResult> {
  const headers = { "User-Agent": UA };

  if (artist && title) {
    const q = new URLSearchParams({ artist_name: artist, track_name: title });
    if (duration) q.set("duration", String(Math.round(duration)));
    const res = await fetch(`${LRCLIB}/get?${q}`, { headers });
    if (res.ok) {
      const t = (await res.json()) as LrclibTrack;
      if (t.syncedLyrics || t.plainLyrics) return toResult(t);
    }
  }

  const q = new URLSearchParams({ track_name: title });
  if (artist) q.set("artist_name", artist);
  const res = await fetch(`${LRCLIB}/search?${q}`, { headers });
  if (!res.ok) return EMPTY;
  const list = (await res.json()) as LrclibTrack[];

  // Prefere letra sincronizada e a duração mais próxima da do arquivo.
  const score = (t: LrclibTrack) => (t.syncedLyrics ? 0 : 1000) + (duration ? Math.abs(t.duration - duration) : 0);
  const best = list.filter((t) => t.syncedLyrics || t.plainLyrics).sort((a, b) => score(a) - score(b))[0];
  return best ? toResult(best) : EMPTY;
}

function toResult(t: LrclibTrack): LyricsResult {
  return { synced: t.syncedLyrics, plain: t.plainLyrics, source: { id: t.id, track: t.trackName, artist: t.artistName } };
}
