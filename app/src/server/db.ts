import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import type { Role, SeparationMode, Song, StemName, User, WorkerInfo } from "../shared/types.ts";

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
  `ALTER TABLE songs ADD COLUMN original_ext TEXT NOT NULL DEFAULT 'mp3';
   ALTER TABLE songs ADD COLUMN file_hash TEXT;
   ALTER TABLE songs ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE songs ADD COLUMN queue_order REAL;
   ALTER TABLE songs ADD COLUMN started_at TEXT;
   ALTER TABLE songs ADD COLUMN finished_at TEXT;
   ALTER TABLE songs ADD COLUMN stage TEXT;
   ALTER TABLE songs ADD COLUMN worker_id TEXT;
   ALTER TABLE songs ADD COLUMN source_url TEXT;
   UPDATE songs SET queue_order = (julianday(created_at) - 2440587.5) * 86400000.0;
   CREATE INDEX songs_hash ON songs (file_hash);
   ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE workers (
     id               TEXT PRIMARY KEY,
     last_seen        TEXT,
     gpu              TEXT,
     current_song_id  TEXT,
     version          TEXT
   );
   CREATE TABLE favorites (
     user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     song_id     TEXT NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
     created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
     PRIMARY KEY (user_id, song_id)
   );
   CREATE TABLE playlists (
     id          TEXT PRIMARY KEY,
     user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     name        TEXT NOT NULL,
     created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );
   CREATE TABLE playlist_songs (
     playlist_id  TEXT NOT NULL REFERENCES playlists (id) ON DELETE CASCADE,
     song_id      TEXT NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
     position     REAL NOT NULL,
     PRIMARY KEY (playlist_id, song_id)
   );
   CREATE TABLE plays (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     song_id    TEXT NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
     user_id    TEXT REFERENCES users (id) ON DELETE SET NULL,
     singer     TEXT,
     played_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );
   CREATE INDEX plays_song ON plays (song_id);
   CREATE TABLE wishes (
     id          TEXT PRIMARY KEY,
     title       TEXT NOT NULL,
     artist      TEXT NOT NULL DEFAULT '',
     note        TEXT,
     user_id     TEXT REFERENCES users (id) ON DELETE SET NULL,
     song_id     TEXT REFERENCES songs (id) ON DELETE SET NULL,
     created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );
   CREATE TABLE invites (
     token       TEXT PRIMARY KEY,
     role        TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
     created_by  TEXT REFERENCES users (id) ON DELETE SET NULL,
     expires_at  TEXT NOT NULL,
     used_by     TEXT REFERENCES users (id) ON DELETE SET NULL,
     used_at     TEXT,
     created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );
   CREATE TABLE party (
     id          TEXT PRIMARY KEY,
     song_id     TEXT NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
     singer      TEXT NOT NULL DEFAULT '',
     added_by    TEXT REFERENCES users (id) ON DELETE SET NULL,
     position    REAL NOT NULL,
     created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   );`,
  // Desde quando o PC está ligado sem interrupção (para o monitoramento saber há quanto tempo ele está parado).
  `ALTER TABLE workers ADD COLUMN online_since TEXT;`,
];

const { user_version: current } = db.prepare("PRAGMA user_version").get() as { user_version: number };
for (let v = current; v < MIGRATIONS.length; v++) {
  db.exec("BEGIN");
  db.exec(MIGRATIONS[v]);
  db.exec(`PRAGMA user_version = ${v + 1}`);
  db.exec("COMMIT");
}

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
const nowMs = () => Date.now();

// ---------------- Músicas ----------------

interface SongRow {
  id: string;
  title: string;
  artist: string;
  duration: number | null;
  mode: SeparationMode;
  status: Song["status"];
  error: string | null;
  stems: string;
  created_at: string;
  album: string | null;
  year: number | null;
  has_cover: number;
  album_status: Song["album_status"];
  requested_by: string | null;
  requested_by_id: string | null;
  queue_order: number | null;
  started_at: string | null;
  finished_at: string | null;
  stage: string | null;
  bytes: number;
  source_url: string | null;
  favorite: number;
  plays: number;
  last_played: string | null;
}

const SELECT_SONGS = `
  SELECT s.id, s.title, s.artist, s.duration, s.mode, s.status, s.error, s.stems, s.created_at,
         s.album, s.year, s.has_cover, s.album_status, s.queue_order, s.started_at, s.finished_at, s.stage, s.bytes,
         s.source_url, u.username AS requested_by, s.requested_by AS requested_by_id,
         EXISTS (SELECT 1 FROM favorites f WHERE f.song_id = s.id AND f.user_id = :uid) AS favorite,
         (SELECT COUNT(*) FROM plays p WHERE p.song_id = s.id) AS plays,
         (SELECT MAX(played_at) FROM plays p WHERE p.song_id = s.id) AS last_played
  FROM songs s LEFT JOIN users u ON u.id = s.requested_by`;

/** Um job "processing" sem heartbeat por esse tempo volta para a fila (o worker renova a cada 10s). */
const STALE_CLAIM_MINUTES = 2;

/** Segundos de GPU por segundo de música, quando ainda não há histórico; e o tempo fixo de cada job. */
const DEFAULT_RATIO: Record<SeparationMode, number> = { karaoke: 0.2, full: 0.4 };
const JOB_OVERHEAD_S = 15;

const secondsBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 1000;

/** Quanto tempo cada modo leva, pela média das últimas separações. */
function separationRatios(): Record<SeparationMode, number> {
  const rows = db
    .prepare(
      `SELECT mode, started_at, finished_at, duration FROM songs
       WHERE status = 'done' AND started_at IS NOT NULL AND finished_at IS NOT NULL AND duration > 0
       ORDER BY finished_at DESC LIMIT 40`,
    )
    .all() as { mode: SeparationMode; started_at: string; finished_at: string; duration: number }[];
  const out = { ...DEFAULT_RATIO };
  for (const mode of ["karaoke", "full"] as const) {
    const r = rows.filter((x) => x.mode === mode).slice(0, 15);
    if (r.length) {
      const ratios = r.map((x) => Math.max(0, secondsBetween(x.started_at, x.finished_at) - JOB_OVERHEAD_S) / x.duration);
      out[mode] = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    }
  }
  return out;
}

const expectedSeconds = (s: { mode: SeparationMode; duration: number | null }, ratios: Record<SeparationMode, number>) =>
  JOB_OVERHEAD_S + ratios[s.mode] * (s.duration ?? 240);

/** Posição na fila, progresso e tempo estimado (precisa da lista inteira de pendentes). */
function withQueueInfo(rows: SongRow[], onlineWorkers: number): Song[] {
  const ratios = separationRatios();
  const now = Date.now();
  const pending = db
    .prepare(`SELECT id, mode, duration, status, started_at FROM songs WHERE status IN ('queued', 'processing') ORDER BY queue_order`)
    .all() as { id: string; mode: SeparationMode; duration: number | null; status: string; started_at: string | null }[];

  const info = new Map<string, { position: number | null; progress: number | null; eta: number | null }>();
  let busy = 0; // segundos de trabalho à frente
  let position = 0;
  for (const p of pending) {
    const expected = expectedSeconds(p, ratios);
    if (p.status === "processing") {
      const elapsed = p.started_at ? (now - Date.parse(p.started_at)) / 1000 : 0;
      const remaining = Math.max(expected - elapsed, 5);
      busy += remaining;
      info.set(p.id, { position: null, progress: Math.min(0.97, Math.max(0.02, elapsed / expected)), eta: remaining });
    } else {
      position++;
      const workers = Math.max(onlineWorkers, 1);
      info.set(p.id, { position, progress: null, eta: onlineWorkers ? busy / workers + expected : null });
      busy += expected;
    }
  }

  return rows.map((r) => {
    const q = info.get(r.id);
    return {
      id: r.id,
      title: r.title,
      artist: r.artist,
      duration: r.duration,
      mode: r.mode,
      status: r.status,
      error: r.error,
      stems: JSON.parse(r.stems) as StemName[],
      requested_by: r.requested_by,
      requested_by_id: r.requested_by_id,
      created_at: r.created_at,
      album: r.album,
      year: r.year,
      has_cover: r.has_cover === 1,
      album_status: r.album_status,
      queue_position: q?.position ?? null,
      progress: q?.progress ?? null,
      eta_seconds: q?.eta != null ? Math.round(q.eta) : null,
      stage: r.status === "processing" ? r.stage : null,
      bytes: r.bytes,
      source_url: r.source_url,
      favorite: r.favorite === 1,
      plays: r.plays,
      last_played: r.last_played,
    };
  });
}

export interface ClaimedJob {
  id: string;
  title: string;
  artist: string;
  mode: SeparationMode;
  original_ext: string;
  source_url: string | null;
}

export const songs = {
  list(userId: string | null = null): Song[] {
    const rows = db.prepare(`${SELECT_SONGS} ORDER BY s.created_at DESC`).all({ uid: userId }) as unknown as SongRow[];
    return withQueueInfo(rows, workers.onlineCount());
  },
  get(id: string, userId: string | null = null): Song | undefined {
    const r = db.prepare(`${SELECT_SONGS} WHERE s.id = :id`).get({ id, uid: userId }) as unknown as SongRow | undefined;
    return r && withQueueInfo([r], workers.onlineCount())[0];
  },
  exists(id: string): boolean {
    return !!db.prepare(`SELECT 1 FROM songs WHERE id = ?`).get(id);
  },
  ownerId(id: string): string | null | undefined {
    const r = db.prepare(`SELECT requested_by FROM songs WHERE id = ?`).get(id) as { requested_by: string | null } | undefined;
    return r?.requested_by;
  },
  originalExt(id: string): string {
    const r = db.prepare(`SELECT original_ext FROM songs WHERE id = ?`).get(id) as { original_ext: string } | undefined;
    return r?.original_ext ?? "mp3";
  },
  byHash(hash: string): { id: string; title: string; artist: string } | undefined {
    return db.prepare(`SELECT id, title, artist FROM songs WHERE file_hash = ?`).get(hash) as { id: string; title: string; artist: string } | undefined;
  },
  bySourceUrl(url: string): { id: string; title: string; artist: string } | undefined {
    return db.prepare(`SELECT id, title, artist FROM songs WHERE source_url = ?`).get(url) as { id: string; title: string; artist: string } | undefined;
  },
  create(s: {
    id: string;
    title: string;
    artist: string;
    duration: number | null;
    mode: SeparationMode;
    userId: string;
    ext?: string;
    hash?: string | null;
    bytes?: number;
    sourceUrl?: string | null;
  }) {
    db.prepare(
      `INSERT INTO songs (id, title, artist, duration, mode, requested_by, original_ext, file_hash, bytes, source_url, queue_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(s.id, s.title, s.artist, s.duration, s.mode, s.userId, s.ext ?? "mp3", s.hash ?? null, s.bytes ?? 0, s.sourceUrl ?? null, nowMs());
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
    db.prepare(
      `UPDATE songs SET status = 'queued', mode = ?, error = NULL, claimed_at = NULL, started_at = NULL, finished_at = NULL, stage = NULL, queue_order = ? WHERE id = ?`,
    ).run(mode, nowMs(), id);
  },
  /** Admin muda a ordem da fila: para o topo, uma posição acima ou abaixo. */
  move(id: string, action: "top" | "up" | "down"): boolean {
    const queued = db.prepare(`SELECT id, queue_order FROM songs WHERE status = 'queued' ORDER BY queue_order`).all() as { id: string; queue_order: number }[];
    const i = queued.findIndex((q) => q.id === id);
    if (i < 0) return false;
    const set = db.prepare(`UPDATE songs SET queue_order = ? WHERE id = ?`);
    if (action === "top") {
      if (i > 0) set.run(queued[0].queue_order - 1, id);
    } else {
      const j = action === "up" ? i - 1 : i + 1;
      if (j < 0 || j >= queued.length) return true;
      set.run(queued[j].queue_order, id);
      set.run(queued[i].queue_order, queued[j].id);
    }
    return true;
  },
  remove(id: string) {
    db.prepare(`DELETE FROM songs WHERE id = ?`).run(id);
  },
  /** Pega o próximo job da fila de forma atômica. */
  claim(workerId: string): ClaimedJob | undefined {
    return db
      .prepare(
        `UPDATE songs SET status = 'processing', claimed_at = ${NOW}, started_at = ${NOW}, error = NULL, stage = NULL, worker_id = ?
         WHERE id = (
           SELECT id FROM songs
           WHERE status = 'queued'
              OR (status = 'processing' AND claimed_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${STALE_CLAIM_MINUTES} minutes'))
           ORDER BY queue_order LIMIT 1
         )
         RETURNING id, title, artist, mode, original_ext, source_url`,
      )
      .get(workerId) as ClaimedJob | undefined;
  },
  /** Mantém vivo o job que o worker está processando (e guarda a etapa atual). */
  touchClaim(id: string, stage: string | null) {
    db.prepare(`UPDATE songs SET claimed_at = ${NOW}, stage = COALESCE(?, stage) WHERE id = ? AND status = 'processing'`).run(stage, id);
  },
  complete(id: string, stems: StemName[], duration: number | null, bytes: number) {
    db.prepare(
      `UPDATE songs SET status = 'done', stems = ?, duration = COALESCE(?, duration), claimed_at = NULL, finished_at = ${NOW}, stage = NULL, bytes = ? WHERE id = ?`,
    ).run(JSON.stringify(stems), duration, bytes, id);
  },
  /** YouTube: o worker baixou o áudio e descobriu título/duração. */
  setDownloaded(id: string, data: { duration: number | null; bytes: number; ext: string }) {
    db.prepare(`UPDATE songs SET duration = COALESCE(?, duration), bytes = ?, original_ext = ? WHERE id = ?`).run(data.duration, data.bytes, data.ext, id);
  },
  fail(id: string, error: string) {
    db.prepare(`UPDATE songs SET status = 'error', error = ?, claimed_at = NULL, stage = NULL WHERE id = ?`).run(error.slice(0, 2000), id);
  },
  /** Músicas antigas (de antes da detecção de repetidas): sem hash ou sem tamanho calculado. */
  missingFileInfo(): { id: string; original_ext: string; file_hash: string | null }[] {
    return db.prepare(`SELECT id, original_ext, file_hash FROM songs WHERE file_hash IS NULL OR bytes = 0`).all() as {
      id: string;
      original_ext: string;
      file_hash: string | null;
    }[];
  },
  setFileInfo(id: string, hash: string | null, bytes: number) {
    db.prepare(`UPDATE songs SET file_hash = COALESCE(file_hash, ?), bytes = ? WHERE id = ?`).run(hash, bytes, id);
  },
  /** Pedidos ainda não prontos e espaço usado por uma pessoa (para os limites). */
  usage(userId: string): { pending: number; bytes: number } {
    return db
      .prepare(
        `SELECT COALESCE(SUM(status IN ('queued', 'processing')), 0) AS pending, COALESCE(SUM(bytes), 0) AS bytes FROM songs WHERE requested_by = ?`,
      )
      .get(userId) as { pending: number; bytes: number };
  },
  stats() {
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS songs, COALESCE(SUM(bytes), 0) AS bytes, COALESCE(SUM(status = 'done'), 0) AS done,
                COALESCE(SUM(status = 'error'), 0) AS errors, COALESCE(SUM(status IN ('queued', 'processing')), 0) AS pending
         FROM songs`,
      )
      .get() as { songs: number; bytes: number; done: number; errors: number; pending: number };
    const perMode = db
      .prepare(
        `SELECT mode, COUNT(*) AS n,
                AVG((julianday(finished_at) - julianday(started_at)) * 86400) AS avg_seconds,
                AVG(duration) AS avg_duration
         FROM (SELECT * FROM songs WHERE status = 'done' AND started_at IS NOT NULL AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 100)
         GROUP BY mode`,
      )
      .all() as { mode: SeparationMode; n: number; avg_seconds: number; avg_duration: number }[];
    const errors = db
      .prepare(`SELECT id, title, artist, error, created_at FROM songs WHERE status = 'error' ORDER BY created_at DESC LIMIT 10`)
      .all() as { id: string; title: string; artist: string; error: string; created_at: string }[];
    const perUser = db
      .prepare(
        `SELECT u.username, COUNT(s.id) AS songs, COALESCE(SUM(s.bytes), 0) AS bytes
         FROM users u LEFT JOIN songs s ON s.requested_by = u.id GROUP BY u.id ORDER BY bytes DESC`,
      )
      .all() as { username: string; songs: number; bytes: number }[];
    return { totals, perMode, errors, perUser };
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

interface UserRow {
  id: string;
  username: string;
  role: Role;
  created_at: string;
  password_hash: string;
  must_change_password: number;
  guest: number;
}

/** Visitantes (site aberto, sem senha) são contas com este marcador no lugar da senha: nunca entram pelo login. */
export const GUEST_HASH = "guest";
const USER_COLS = `id, username, role, created_at, must_change_password, (password_hash = '${GUEST_HASH}') AS guest`;
const toUser = ({ password_hash: _, ...r }: UserRow): User => ({ ...r, must_change_password: r.must_change_password === 1, guest: r.guest === 1 });

export const users = {
  count(): number {
    return (db.prepare(`SELECT COUNT(*) AS n FROM users WHERE password_hash <> '${GUEST_HASH}'`).get() as { n: number }).n;
  },
  /** Contas com senha (os visitantes ficam de fora). */
  list(): User[] {
    return (db.prepare(`SELECT ${USER_COLS} FROM users WHERE password_hash <> '${GUEST_HASH}' ORDER BY created_at`).all() as unknown as UserRow[]).map(toUser);
  },
  get(id: string): User | undefined {
    const r = db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(id) as unknown as UserRow | undefined;
    return r && toUser(r);
  },
  findForLogin(username: string): (User & { password_hash: string }) | undefined {
    const r = db.prepare(`SELECT *, (password_hash = '${GUEST_HASH}') AS guest FROM users WHERE username = ?`).get(username) as unknown as UserRow | undefined;
    return r && { ...toUser(r), password_hash: r.password_hash };
  },
  create(u: { id: string; username: string; passwordHash: string; role: Role; mustChange?: boolean }) {
    db.prepare(`INSERT INTO users (id, username, password_hash, role, must_change_password) VALUES (?, ?, ?, ?, ?)`).run(
      u.id, u.username, u.passwordHash, u.role, u.mustChange ? 1 : 0,
    );
  },
  /** temporary = senha gerada pelo admin: a pessoa precisa trocar no primeiro login. */
  setPassword(id: string, passwordHash: string, temporary = false) {
    db.prepare(`UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?`).run(passwordHash, temporary ? 1 : 0, id);
  },
  remove(id: string) {
    db.prepare(`DELETE FROM users WHERE id = ?`).run(id);
  },
  /** Visitante anônimo: um por navegador, para favoritos, playlists e "meus pedidos". */
  createGuest(id: string, username: string) {
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, '${GUEST_HASH}', 'user')`).run(id, username);
  },
  /** Apaga visitantes antigos que nunca pediram música (o cookie dura 30 dias). */
  pruneGuests(days = 45): number {
    return Number(
      db
        .prepare(
          `DELETE FROM users WHERE password_hash = '${GUEST_HASH}' AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
             AND NOT EXISTS (SELECT 1 FROM songs WHERE requested_by = users.id)`,
        )
        .run(`-${days} days`).changes,
    );
  },
};

// ---------------- Ajustes (admin) ----------------

export interface Settings {
  /** Pedidos ainda não prontos por pessoa (0 = sem limite). Admin não tem limite. */
  max_pending_per_user: number;
  /** Espaço por pessoa, em MB (0 = sem limite). */
  quota_mb_per_user: number;
  /** Modelos usados pelo worker ("" = o padrão do .env do PC). */
  vocal_model: string;
  multi_model: string;
  /** Modelo que separa a voz principal do coro; "off" desliga. */
  backing_model: string;
}

export const DEFAULT_SETTINGS: Settings = {
  max_pending_per_user: 5,
  quota_mb_per_user: 3000,
  vocal_model: "",
  multi_model: "",
  backing_model: "",
};

export const settings = {
  get(): Settings {
    const rows = db.prepare(`SELECT key, value FROM settings`).all() as { key: string; value: string }[];
    const out: Settings = { ...DEFAULT_SETTINGS };
    for (const { key, value } of rows) {
      if (!(key in out)) continue;
      const k = key as keyof Settings;
      (out as unknown as Record<string, unknown>)[k] = typeof DEFAULT_SETTINGS[k] === "number" ? Number(value) : value;
    }
    return out;
  },
  set(patch: Partial<Settings>) {
    const stmt = db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
    for (const [k, v] of Object.entries(patch)) if (k in DEFAULT_SETTINGS && v !== undefined) stmt.run(k, String(v));
  },
};

// ---------------- PCs (workers) ----------------

/** Sem heartbeat por esse tempo, o PC é considerado desligado. */
export const WORKER_OFFLINE_AFTER_SECONDS = 30;
const ONLINE = `last_seen IS NOT NULL AND last_seen > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${WORKER_OFFLINE_AFTER_SECONDS} seconds')`;

export const workers = {
  heartbeat(id: string, data: { gpu: string | null; currentSongId: string | null; stage?: string | null; version?: string | null }) {
    db.prepare(
      `INSERT INTO workers (id, last_seen, online_since, gpu, current_song_id, version) VALUES (?, ${NOW}, ${NOW}, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET online_since = CASE WHEN ${ONLINE} AND online_since IS NOT NULL THEN online_since ELSE excluded.online_since END,
         last_seen = excluded.last_seen, gpu = COALESCE(excluded.gpu, gpu),
         current_song_id = excluded.current_song_id, version = COALESCE(excluded.version, version)`,
    ).run(id, data.gpu, data.currentSongId, data.version ?? null);
    if (data.currentSongId) songs.touchClaim(data.currentSongId, data.stage ?? null);
  },
  list(): WorkerInfo[] {
    const rows = db.prepare(`SELECT *, ${ONLINE} AS online FROM workers ORDER BY last_seen DESC`).all() as unknown as (Omit<WorkerInfo, "online"> & {
      online: number;
    })[];
    return rows.map((r) => ({ ...r, online: r.online === 1, current_song_id: r.online === 1 ? r.current_song_id : null }));
  },
  onlineCount(): number {
    return (db.prepare(`SELECT COUNT(*) AS n FROM workers WHERE ${ONLINE}`).get() as { n: number }).n;
  },
  remove(id: string) {
    db.prepare(`DELETE FROM workers WHERE id = ?`).run(id);
  },
};

// ---------------- Favoritos, playlists e histórico ----------------

export const favorites = {
  set(userId: string, songId: string, on: boolean) {
    if (on) db.prepare(`INSERT OR IGNORE INTO favorites (user_id, song_id) VALUES (?, ?)`).run(userId, songId);
    else db.prepare(`DELETE FROM favorites WHERE user_id = ? AND song_id = ?`).run(userId, songId);
  },
};

export interface Playlist {
  id: string;
  name: string;
  owner: string | null;
  owner_id: string;
  song_ids: string[];
  created_at: string;
}

export const playlists = {
  list(): Playlist[] {
    const rows = db
      .prepare(
        `SELECT p.id, p.name, p.user_id AS owner_id, u.username AS owner, p.created_at,
                (SELECT json_group_array(song_id) FROM (SELECT song_id FROM playlist_songs WHERE playlist_id = p.id ORDER BY position)) AS song_ids
         FROM playlists p LEFT JOIN users u ON u.id = p.user_id ORDER BY p.created_at`,
      )
      .all() as unknown as (Omit<Playlist, "song_ids"> & { song_ids: string })[];
    return rows.map((r) => ({ ...r, song_ids: JSON.parse(r.song_ids) as string[] }));
  },
  get(id: string): Playlist | undefined {
    return this.list().find((p) => p.id === id);
  },
  create(id: string, userId: string, name: string) {
    db.prepare(`INSERT INTO playlists (id, user_id, name) VALUES (?, ?, ?)`).run(id, userId, name);
  },
  rename(id: string, name: string) {
    db.prepare(`UPDATE playlists SET name = ? WHERE id = ?`).run(name, id);
  },
  remove(id: string) {
    db.prepare(`DELETE FROM playlists WHERE id = ?`).run(id);
  },
  add(id: string, songId: string) {
    db.prepare(
      `INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id, position)
       VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM playlist_songs WHERE playlist_id = ?))`,
    ).run(id, songId, id);
  },
  removeSong(id: string, songId: string) {
    db.prepare(`DELETE FROM playlist_songs WHERE playlist_id = ? AND song_id = ?`).run(id, songId);
  },
  /** Reordena com a lista completa de ids. */
  reorder(id: string, songIds: string[]) {
    const stmt = db.prepare(`UPDATE playlist_songs SET position = ? WHERE playlist_id = ? AND song_id = ?`);
    songIds.forEach((sid, i) => stmt.run(i + 1, id, sid));
  },
};

export const plays = {
  add(songId: string, userId: string, singer: string | null) {
    db.prepare(`INSERT INTO plays (song_id, user_id, singer) VALUES (?, ?, ?)`).run(songId, userId, singer);
  },
  recent(limit = 30) {
    return db
      .prepare(
        `SELECT p.song_id, s.title, s.artist, COALESCE(NULLIF(p.singer, ''), u.username) AS singer, p.played_at
         FROM plays p JOIN songs s ON s.id = p.song_id LEFT JOIN users u ON u.id = p.user_id
         ORDER BY p.played_at DESC LIMIT ?`,
      )
      .all(limit) as { song_id: string; title: string; artist: string; singer: string | null; played_at: string }[];
  },
};

// ---------------- Lista de desejos ----------------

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

export const wishes = {
  list(): Wish[] {
    return db
      .prepare(
        `SELECT w.id, w.title, w.artist, w.note, u.username AS requested_by, w.user_id AS requested_by_id, w.song_id, w.created_at
         FROM wishes w LEFT JOIN users u ON u.id = w.user_id ORDER BY w.song_id IS NOT NULL, w.created_at DESC`,
      )
      .all() as unknown as Wish[];
  },
  get(id: string): Wish | undefined {
    return this.list().find((w) => w.id === id);
  },
  create(w: { id: string; title: string; artist: string; note: string | null; userId: string }) {
    db.prepare(`INSERT INTO wishes (id, title, artist, note, user_id) VALUES (?, ?, ?, ?, ?)`).run(w.id, w.title, w.artist, w.note, w.userId);
  },
  fulfill(id: string, songId: string) {
    db.prepare(`UPDATE wishes SET song_id = ? WHERE id = ?`).run(songId, id);
  },
  remove(id: string) {
    db.prepare(`DELETE FROM wishes WHERE id = ?`).run(id);
  },
};

// ---------------- Convites ----------------

export interface Invite {
  token: string;
  role: Role;
  created_by: string | null;
  expires_at: string;
  used_by: string | null;
  used_at: string | null;
  created_at: string;
}

export const invites = {
  list(): Invite[] {
    return db
      .prepare(
        `SELECT i.token, i.role, c.username AS created_by, i.expires_at, u.username AS used_by, i.used_at, i.created_at
         FROM invites i LEFT JOIN users c ON c.id = i.created_by LEFT JOIN users u ON u.id = i.used_by
         ORDER BY i.created_at DESC LIMIT 50`,
      )
      .all() as unknown as Invite[];
  },
  create(token: string, role: Role, createdBy: string, days: number) {
    db.prepare(`INSERT INTO invites (token, role, created_by, expires_at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?))`).run(
      token, role, createdBy, `+${days} days`,
    );
  },
  /** Convite ainda válido (não usado e não vencido). */
  valid(token: string): { role: Role } | undefined {
    return db
      .prepare(`SELECT role FROM invites WHERE token = ? AND used_by IS NULL AND expires_at > ${NOW}`)
      .get(token) as { role: Role } | undefined;
  },
  use(token: string, userId: string): boolean {
    const r = db.prepare(`UPDATE invites SET used_by = ?, used_at = ${NOW} WHERE token = ? AND used_by IS NULL AND expires_at > ${NOW}`).run(userId, token);
    return r.changes === 1;
  },
  remove(token: string) {
    db.prepare(`DELETE FROM invites WHERE token = ?`).run(token);
  },
};

// ---------------- Fila da festa ----------------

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

export const party = {
  list(): PartyEntry[] {
    const rows = db
      .prepare(
        `SELECT p.id, p.song_id, s.title, s.artist, s.has_cover, p.singer, u.username AS added_by, p.added_by AS added_by_id
         FROM party p JOIN songs s ON s.id = p.song_id LEFT JOIN users u ON u.id = p.added_by ORDER BY p.position`,
      )
      .all() as unknown as (Omit<PartyEntry, "has_cover"> & { has_cover: number })[];
    return rows.map((r) => ({ ...r, has_cover: r.has_cover === 1 }));
  },
  add(id: string, songId: string, singer: string, userId: string) {
    db.prepare(`INSERT INTO party (id, song_id, singer, added_by, position) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM party))`).run(
      id, songId, singer, userId,
    );
  },
  get(id: string): PartyEntry | undefined {
    return this.list().find((e) => e.id === id);
  },
  remove(id: string) {
    db.prepare(`DELETE FROM party WHERE id = ?`).run(id);
  },
  reorder(ids: string[]) {
    const stmt = db.prepare(`UPDATE party SET position = ? WHERE id = ?`);
    ids.forEach((id, i) => stmt.run(i + 1, id));
  },
  clear() {
    db.prepare(`DELETE FROM party`).run();
  },
};

