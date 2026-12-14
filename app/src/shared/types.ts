export type SongStatus = "queued" | "processing" | "done" | "error";
export type SeparationMode = "karaoke" | "full";
export type Role = "admin" | "user";

/**
 * Stems possíveis. "instrumental" só existe no modo karaokê; no modo completo ele é dividido nos demais.
 * "backing" (coro) existe quando o worker separa a voz principal dos backing vocals.
 */
export const STEM_NAMES = ["vocals", "backing", "instrumental", "drums", "bass", "guitar", "piano", "other"] as const;
export type StemName = (typeof STEM_NAMES)[number];

export interface Song {
  id: string;
  title: string;
  artist: string;
  duration: number | null;
  mode: SeparationMode;
  status: SongStatus;
  error: string | null;
  stems: StemName[];
  requested_by: string | null;
  created_at: string;
  /** Dados do álbum (MusicBrainz / iTunes). */
  album: string | null;
  year: number | null;
  has_cover: boolean;
  /** pending = ainda não buscado; found / not_found = resultado da busca. */
  album_status: "pending" | "found" | "not_found";
  /** Posição na fila (1 = próxima), só para status "queued". */
  queue_position: number | null;
}

export interface User {
  id: string;
  username: string;
  role: Role;
  created_at: string;
}

/** Estado do worker do PC, calculado pelo último heartbeat. */
export interface WorkerStatus {
  online: boolean;
  last_seen: string | null;
  gpu: string | null;
  /** Música sendo separada agora. */
  current_song_id: string | null;
}

export interface Job {
  id: string;
  title: string;
  artist: string;
  mode: SeparationMode;
  original_url: string;
}
