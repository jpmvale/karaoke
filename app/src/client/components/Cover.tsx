import { api } from "../lib/api.ts";
import { hue } from "../lib/labels.ts";

type CoverSong = { id: string; title: string; artist: string; album?: string | null; year?: number | null; has_cover: boolean };

export function Cover({ song, size = "md" }: { song: CoverSong; size?: "sm" | "md" }) {
  const h = hue(song.title + song.artist);
  const url = api.coverUrl({ album: null, year: null, ...song });
  if (url) return <img className={`cover cover-${size} cover-img`} src={url} alt={song.album ?? song.title} loading="lazy" />;
  return (
    <div
      className={`cover cover-${size}`}
      style={{ background: `linear-gradient(135deg, hsl(${h} 80% 55%), hsl(${(h + 60) % 360} 70% 35%))` }}
    >
      <span>{(song.title[0] ?? "♪").toUpperCase()}</span>
    </div>
  );
}
