/** Links do YouTube: normaliza o endereço e busca título e canal pelo oEmbed (sem chave de API). */

const ID_RE = /^[\w-]{11}$/;

/** Aceita youtube.com/watch?v=, youtu.be/, music.youtube.com, /shorts/ e /live/. Devolve o link canônico. */
export function normalizeYoutubeUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www|m)\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
  else if (host === "youtube.com" || host === "music.youtube.com") {
    id = u.searchParams.get("v");
    const m = u.pathname.match(/^\/(shorts|live|embed)\/([\w-]{11})/);
    if (!id && m) id = m[2];
  }
  return id && ID_RE.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
}

/** "Artista - Música (Official Video)" -> { artist, title }; senão usa o nome do canal. */
export function guessFromTitle(title: string, channel: string): { title: string; artist: string } {
  const cleanTitle = title
    .replace(/\s*[([](official|oficial|lyric|lyrics|letra|audio|áudio|video|vídeo|clipe|hd|4k|remaster(ed)?)[^)\]]*[)\]]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const parts = cleanTitle.split(/\s+[-–—|]\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(" - ").trim() };
  const artist = channel.replace(/\s*-\s*Topic$/i, "").replace(/VEVO$/i, "").trim();
  return { artist, title: cleanTitle };
}

export async function youtubeInfo(url: string): Promise<{ title: string; artist: string; thumbnail: string | null } | null> {
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const d = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
  if (!d.title) return null;
  return { ...guessFromTitle(d.title, d.author_name ?? ""), thumbnail: d.thumbnail_url ?? null };
}
