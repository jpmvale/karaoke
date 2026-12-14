import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import type { Role, SeparationMode, Song, SongStatus, StemName, User } from "../shared/types.ts";

mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, "karaoke.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

/** Migrações em ordem; a posição no array é a versão. Só acrescente no fim. */
const MIGRATIONS = [
  `CREATE TABLE songs (
     id          TEXT PRIMARY KEY,
     title       TEXT NOT NULL,
     artist      TEXT NOT NULL DEFAULT '',
     duration    REAL,
     mode        TEXT NOT NULL CHECK (mode IN ('karaoke', 'full')),
     status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'error')),
     error       TEXT,
     stems       TEXT NOT NULL DEFAULT '[]',
     claimed_at  TEXT,
     created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );
   CREATE INDEX songs_status_created ON songs (status, created_at);`,
  `CREATE TABLE users (
     id             TEXT PRIMARY KEY,
     username       TEXT NOT NULL UNIQUE COLLATE NOCASE,
     password_hash  TEXT NOT NULL,
     role           TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
     created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );
   ALTER TABLE songs ADD COLUMN requested_by TEXT REFERENCES users (id) ON DELETE SET NULL;
   CREATE TABLE worker_state (
     id               INTEGER PRIMARY KEY CHECK (id = 1),
     last_seen        TEXT,
     gpu              TEXT,
     current_song_id  TEXT
   );
   INSERT INTO worker_state (id) VALUES (1);`,
  `ALTER TABLE songs ADD COLUMN album TEXT;
   ALTER TABLE songs ADD COLUMN year INTEGER;
   ALTER TABLE songs ADD COLUMN has_cover INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE songs ADD COLUMN album_status TEXT NOT NULL DEFAULT 'pending';
   ALTER TABLE songs ADD COLUMN album_source TEXT;`,
  `CREATE TABLE lyrics (
     song_id        TEXT PRIMARY KEY REFERENCES songs (id) ON DELETE CASCADE,
     status         TEXT NOT NULL CHECK (status IN ('found', 'not_found', 'manual')),
     synced         TEXT,
     plain          TEXT,
     source_id      INTEGER,
     source_track   TEXT,
     source_artist  TEXT,
     sync_offset    REAL NOT NULL DEFAULT 0,
     updated_by     TEXT REFERENCES users (id) ON DELETE SET NULL,
     updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );`,
];

const { user_version: current } = db.prepare("PRAGMA user_version").get() as { user_version: number };
for (let v = current; v < MIGRATIONS.length; v++) {
  db.exec("BEGIN");
  db.exec(MIGRATIONS[v]);
  db.exec(`PRAGMA user_version = ${v + 1}`);
  db.exec("COMMIT");
}

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

// ---------------- Músicas ----------------

interface SongRow extends Omit<Song, "stems" | "requested_by" | "queue_position" | "has_cover"> {
  stems: string;
  has_cover: number;
  requested_by: string | null;
  queue_position: number | null;
}
const toSong = (r: SongRow): Song => ({ ...r, stems: JSON.parse(r.stems) as StemName[], has_cover: r.has_cover === 1 });

const SELECT_SONGS = `
  SELECT s.id, s.title, s.artist, s.duration, s.mode, s.status, s.error, s.stems, s.created_at,
         s.album, s.year, s.has_cover, s.album_status,
         u.username AS requested_by,
         CASE WHEN s.status = 'queued'
              THEN (SELECT COUNT(*) FROM songs q WHERE q.status = 'queued' AND q.created_at <= s.created_at)
         END AS queue_position
  FROM songs s LEFT JOIN users u ON u.id = s.requested_by`;

/** Um job "processing" sem heartbeat por esse tempo volta para a fila (o worker renova a cada 10s). */
const STALE_CLAIM_MINUTES = 2;

export const songs = {
  list(): Song[] {
    return (db.prepare(`${SELECT_SONGS} ORDER BY s.created_at DESC`).all() as unknown as SongRow[]).map(toSong);
  },
  get(id: string): Song | undefined {
    const r = db.prepare(`${SELECT_SONGS} WHERE s.id = ?`).get(id) as unknown as SongRow | undefined;
    return r && toSong(r);
  },
  ownerId(id: string): string | null | undefined {
    const r = db.prepare(`SELECT requested_by FROM songs WHERE id = ?`).get(id) as { requested_by: string | null } | undefined;
    return r?.requested_by;
  },
  create(s: { id: string; title: string; artist: string; duration: number | null; mode: SeparationMode; userId: string }) {
    db.prepare(`INSERT INTO songs (id, title, artist, duration, mode, requested_by) VALUES (?, ?, ?, ?, ?, ?)`).run(
      s.id, s.title, s.artist, s.duration, s.mode, s.userId,
    );
  },
  update(id: string, data: { title: string; artist: string }) {
    db.prepare(`UPDATE songs SET title = ?, artist = ? WHERE id = ?`).run(data.title, data.artist, id);
  },
  setAlbum(id: string, info: { album: string | null; year: number | null; hasCover: boolean; source: string } | null) {
    db.prepare(
      `UPDATE songs SET album = ?, year = ?, has_cover = ?, album_source = ?, album_status = ? WHERE id = ?`,
    ).run(info?.album ?? null, info?.year ?? null, info?.hasCover ? 1 : 0, info?.source ?? null, info ? "found" : "not_found", id);
  },
  resetAlbum(id: string) {
    db.prepare(`UPDATE songs SET album_status = 'pending' WHERE id = ?`).run(id);
  },
  pendingAlbumLookups(): string[] {
    return (db.prepare(`SELECT id FROM songs WHERE album_status = 'pending' ORDER BY created_at`).all() as { id: string }[]).map((r) => r.id);
  },
  requeue(id: string, mode: SeparationMode) {
    // Volta para o fim da fila.
    db.prepare(`UPDATE songs SET status = 'queued', mode = ?, error = NULL, claimed_at = NULL, created_at = ${NOW} WHERE id = ?`).run(mode, id);
  },
  remove(id: string) {
    db.prepare(`DELETE FROM songs WHERE id = ?`).run(id);
  },
  /** Pega o próximo job da fila de forma atômica. */
  claim(): { id: string; title: string; artist: string; mode: SeparationMode } | undefined {
    return db
      .prepare(
        `UPDATE songs SET status = 'processing', claimed_at = ${NOW}, error = NULL
         WHERE id = (
           SELECT id FROM songs
           WHERE status = 'queued'
              OR (status = 'processing' AND claimed_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${STALE_CLAIM_MINUTES} minutes'))
           ORDER BY created_at LIMIT 1
         )
         RETURNING id, title, artist, mode`,
      )
      .get() as { id: string; title: string; artist: string; mode: SeparationMode } | undefined;
  },
  /** Mantém vivo o job que o worker está processando. */
  touchClaim(id: string) {
    db.prepare(`UPDATE songs SET claimed_at = ${NOW} WHERE id = ? AND status = 'processing'`).run(id);
  },
  complete(id: string, stems: StemName[], duration: number | null) {
    db.prepare(
      `UPDATE songs SET status = 'done', stems = ?, duration = COALESCE(?, duration), claimed_at = NULL WHERE id = ?`,
    ).run(JSON.stringify(stems), duration, id);
  },
  fail(id: string, error: string) {
    db.prepare(`UPDATE songs SET status = 'error', error = ?, claimed_at = NULL WHERE id = ?`).run(error.slice(0, 2000), id);
  },
};

// ---------------- Letras ----------------

export interface StoredLyrics {
  status: "found" | "not_found" | "manual";
  synced: string | null;
  plain: string | null;
  source: { id: number; track: string; artist: string } | null;
  /** Segundos somados ao tempo da música para casar com a letra (positivo = letra adiantada). */
  offset: number;
  updated_at: string;
}

interface LyricsRow {
  status: StoredLyrics["status"];
  synced: string | null;
  plain: string | null;
  source_id: number | null;
  source_track: string | null;
  source_artist: string | null;
  sync_offset: number;
  updated_at: string;
}

export const lyrics = {
  get(songId: string): StoredLyrics | undefined {
    const r = db.prepare(`SELECT * FROM lyrics WHERE song_id = ?`).get(songId) as unknown as LyricsRow | undefined;
    if (!r) return undefined;
    return {
      status: r.status,
      synced: r.synced,
      plain: r.plain,
      source: r.source_id != null ? { id: r.source_id, track: r.source_track ?? "", artist: r.source_artist ?? "" } : null,
      offset: r.sync_offset,
      updated_at: r.updated_at,
    };
  },
  save(
    songId: string,
    l: Pick<StoredLyrics, "status" | "synced" | "plain" | "source">,
    offset: number,
    userId: string | null = null,
  ) {
    db.prepare(
      `INSERT INTO lyrics (song_id, status, synced, plain, source_id, source_track, source_artist, sync_offset, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${NOW})
       ON CONFLICT (song_id) DO UPDATE SET status = excluded.status, synced = excluded.synced, plain = excluded.plain,
         source_id = excluded.source_id, source_track = excluded.source_track, source_artist = excluded.source_artist,
         sync_offset = excluded.sync_offset, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).run(songId, l.status, l.synced, l.plain, l.source?.id ?? null, l.source?.track ?? null, l.source?.artist ?? null, offset, userId);
  },
  setOffset(songId: string, offset: number) {
    db.prepare(`UPDATE lyrics SET sync_offset = ? WHERE song_id = ?`).run(offset, songId);
  },
  /** Título/artista mudou: a letra guardada pode ser de outra música (mas a manual fica). */
  forget(songId: string) {
    db.prepare(`DELETE FROM lyrics WHERE song_id = ? AND status != 'manual'`).run(songId);
  },
};

// ---------------- Usuários ----------------

interface UserRow extends User {
  password_hash: string;
}

export const users = {
  count(): number {
    return (db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as { n: number }).n;
  },
  list(): User[] {
    return db.prepare(`SELECT id, username, role, created_at FROM users ORDER BY created_at`).all() as unknown as User[];
  },
  get(id: string): User | undefined {
    return db.prepare(`SELECT id, username, role, created_at FROM users WHERE id = ?`).get(id) as unknown as User | undefined;
  },
  findForLogin(username: string): UserRow | undefined {
    return db.prepare(`SELECT * FROM users WHERE username = ?`).get(username) as unknown as UserRow | undefined;
  },
  create(u: { id: string; username: string; passwordHash: string; role: Role }) {
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)`).run(u.id, u.username, u.passwordHash, u.role);
  },
  setPassword(id: string, passwordHash: string) {
    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(passwordHash, id);
  },
  remove(id: string) {
    db.prepare(`DELETE FROM users WHERE id = ?`).run(id);
  },
};

// ---------------- Worker do PC ----------------

/** Sem heartbeat por esse tempo, o PC é considerado desligado. */
export const WORKER_OFFLINE_AFTER_SECONDS = 30;

export const workerState = {
  heartbeat(gpu: string | null, currentSongId: string | null) {
    db.prepare(`UPDATE worker_state SET last_seen = ${NOW}, gpu = COALESCE(?, gpu), current_song_id = ? WHERE id = 1`).run(
      gpu, currentSongId,
    );
    if (currentSongId) songs.touchClaim(currentSongId);
  },
  get(): { online: boolean; last_seen: string | null; gpu: string | null; current_song_id: string | null } {
    const r = db
      .prepare(
        `SELECT last_seen, gpu, current_song_id,
                last_seen IS NOT NULL AND last_seen > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${WORKER_OFFLINE_AFTER_SECONDS} seconds') AS online
         FROM worker_state WHERE id = 1`,
      )
      .get() as { last_seen: string | null; gpu: string | null; current_song_id: string | null; online: number };
    return { ...r, online: r.online === 1, current_song_id: r.online === 1 ? r.current_song_id : null };
  },
};
