import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import type { SeparationMode, Song, SongStatus, StemName } from "../shared/types.ts";

mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, "karaoke.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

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
];

const { user_version: current } = db.prepare("PRAGMA user_version").get() as { user_version: number };
for (let v = current; v < MIGRATIONS.length; v++) {
  db.exec("BEGIN");
  db.exec(MIGRATIONS[v]);
  db.exec(`PRAGMA user_version = ${v + 1}`);
  db.exec("COMMIT");
}

interface SongRow {
  id: string;
  title: string;
  artist: string;
  duration: number | null;
  mode: SeparationMode;
  status: SongStatus;
  error: string | null;
  stems: string;
  created_at: string;
}
const toSong = (r: SongRow): Song => ({ ...r, stems: JSON.parse(r.stems) as StemName[] });
const COLS = "id, title, artist, duration, mode, status, error, stems, created_at";

/** Um job "processing" sem resposta por esse tempo volta para a fila (PC desligou no meio, etc.). */
const STALE_CLAIM_MINUTES = 30;

export const songs = {
  list(): Song[] {
    return (db.prepare(`SELECT ${COLS} FROM songs ORDER BY created_at DESC`).all() as unknown as SongRow[]).map(toSong);
  },
  get(id: string): Song | undefined {
    const r = db.prepare(`SELECT ${COLS} FROM songs WHERE id = ?`).get(id) as unknown as SongRow | undefined;
    return r && toSong(r);
  },
  create(s: { id: string; title: string; artist: string; duration: number | null; mode: SeparationMode }) {
    db.prepare(`INSERT INTO songs (id, title, artist, duration, mode) VALUES (?, ?, ?, ?, ?)`).run(
      s.id, s.title, s.artist, s.duration, s.mode,
    );
  },
  requeue(id: string, mode: SeparationMode) {
    db.prepare(`UPDATE songs SET status = 'queued', mode = ?, error = NULL WHERE id = ?`).run(mode, id);
  },
  remove(id: string) {
    db.prepare(`DELETE FROM songs WHERE id = ?`).run(id);
  },
  /** Pega o próximo job da fila de forma atômica. */
  claim(): { id: string; title: string; artist: string; mode: SeparationMode } | undefined {
    return db
      .prepare(
        `UPDATE songs SET status = 'processing', claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), error = NULL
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
  complete(id: string, stems: StemName[], duration: number | null) {
    db.prepare(
      `UPDATE songs SET status = 'done', stems = ?, duration = COALESCE(?, duration), claimed_at = NULL WHERE id = ?`,
    ).run(JSON.stringify(stems), duration, id);
  },
  fail(id: string, error: string) {
    db.prepare(`UPDATE songs SET status = 'error', error = ?, claimed_at = NULL WHERE id = ?`).run(error.slice(0, 2000), id);
  },
};
