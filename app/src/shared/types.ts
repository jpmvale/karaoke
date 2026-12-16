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
  /** Nome de quem pediu. */
  requested_by: string | null;
  requested_by_id: string | null;
  created_at: string;
  /** Dados do álbum (MusicBrainz / iTunes). */
  album: string | null;
  year: number | null;
  has_cover: boolean;
  /** pending = ainda não buscado; found / not_found = resultado da busca. */
  album_status: "pending" | "found" | "not_found";
  /** Posição na fila (1 = próxima), só para status "queued". */
  queue_position: number | null;
  /** Separando: fração estimada (0 a 1), pelo tempo médio das separações anteriores. */
  progress: number | null;
  /** Segundos estimados até ficar pronta (fila ou separação); null com o PC desligado. */
  eta_seconds: number | null;
  /** Etapa que o PC está fazendo agora (download, voice, backing, instruments, encode, upload). */
  stage: string | null;
  /** Espaço ocupado no servidor (original + faixas). */
  bytes: number;
  /** Link do YouTube, quando a música veio de lá. */
  source_url: string | null;
  /** Favorita de quem está vendo. */
  favorite: boolean;
  /** Quantas vezes foi cantada. */
  plays: number;
  last_played: string | null;
}

export interface User {
  id: string;
  username: string;
  role: Role;
  created_at: string;
  /** Senha temporária (criada pelo admin): precisa trocar antes de usar o site. */
  must_change_password: boolean;
  /** Visitante sem conta (o site é aberto); pode pedir músicas, mas não tem senha nem painel. */
  guest: boolean;
}

/** Um PC com GPU que separa as músicas. */
export interface WorkerInfo {
  id: string;
  online: boolean;
  last_seen: string | null;
  gpu: string | null;
  current_song_id: string | null;
  version: string | null;
}

/** Estado dos PCs, calculado pelo último heartbeat de cada um. */
export interface WorkerStatus {
  /** Algum PC ligado. */
  online: boolean;
  last_seen: string | null;
  gpu: string | null;
  /** Música sendo separada agora (no primeiro PC ocupado). */
  current_song_id: string | null;
  workers: WorkerInfo[];
}

export interface Job {
  id: string;
  title: string;
  artist: string;
  mode: SeparationMode;
  /** Extensão do arquivo original (mp3, flac, wav, m4a, ogg...). */
  original_ext: string;
  original_url: string;
  /** Música do YouTube: o worker baixa o áudio deste link em vez do original. */
  source_url: string | null;
  /** Modelos escolhidos no site ("" = padrão do PC; backing "off" = não separar o coro). */
  models: { vocal: string; multi: string; backing: string };
}

export interface Settings {
  max_pending_per_user: number;
  quota_mb_per_user: number;
  vocal_model: string;
  multi_model: string;
  backing_model: string;
}
