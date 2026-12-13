export type SongStatus = "queued" | "processing" | "done" | "error";
export type SeparationMode = "karaoke" | "full";

/** Stems possíveis. "instrumental" só existe no modo karaokê; no modo completo ele é dividido nos demais. */
export const STEM_NAMES = ["vocals", "instrumental", "drums", "bass", "guitar", "piano", "other"] as const;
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
  created_at: string;
}

export interface Job {
  id: string;
  title: string;
  artist: string;
  mode: SeparationMode;
  original_url: string;
}
