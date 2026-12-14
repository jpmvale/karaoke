/**
 * Importação de biblioteca: leva músicas de outra instalação (ex.: o servidor local do PC) para esta.
 * Usada pelo script worker/scripts/importar_biblioteca.py. Protegida pelo WORKER_TOKEN.
 *
 * Copia só a música em si (linha de songs, letra e arquivos). Dados por usuário (favoritos, playlists,
 * histórico) ficam de fora porque os usuários das duas instalações são diferentes; as músicas importadas
 * ficam como pedidas pelo primeiro admin.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireWorkerToken } from "../auth.ts";
import { db } from "../db.ts";
import { AUDIO_FORMATS, coverPath, originalPath, saveStream, songBytes, stemPath } from "../storage.ts";
import { STEM_NAMES, type StemName } from "../../shared/types.ts";

const MAX_FILE_BYTES = 300 * 1024 * 1024;
const ID_RE = /^[0-9a-f-]{36}$/;

const columns = (table: string) =>
  new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));

/** Valores aceitos pelo node:sqlite. */
function sqlValue(v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "string") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  return JSON.stringify(v);
}

function insertRow(table: string, row: Record<string, unknown>) {
  const allowed = columns(table);
  const keys = Object.keys(row).filter((k) => allowed.has(k));
  if (!keys.length) return false;
  const res = db
    .prepare(`INSERT OR IGNORE INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
    .run(...keys.map((k) => sqlValue(row[k])));
  return res.changes > 0;
}

export const importRoutes = new Hono();
importRoutes.use(requireWorkerToken);

/** Cria a música (mantendo o id). Idempotente: se já existir, não mexe. */
importRoutes.post("/songs", async (c) => {
  const { song, lyrics } = await c.req.json<{ song: Record<string, unknown>; lyrics?: Record<string, unknown> | null }>();
  const id = String(song?.id ?? "");
  if (!ID_RE.test(id) || !String(song.title ?? "").trim()) return c.json({ error: "música inválida" }, 400);

  const admin = db.prepare(`SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1`).get() as { id: string } | undefined;
  const row: Record<string, unknown> = { ...song, requested_by: admin?.id ?? null, claimed_at: null, worker_id: null, stage: null };
  // O que estava sendo separado lá volta para a fila aqui.
  if (row.status === "processing") {
    row.status = "queued";
    row.started_at = null;
  }
  const created = insertRow("songs", row);
  if (lyrics && created) insertRow("lyrics", { ...lyrics, song_id: id, updated_by: null });
  return c.json({ ok: true, created });
});

/** Envia um arquivo da música: original.<ext>, cover.jpg ou stems/<faixa>.mp3. */
importRoutes.put("/songs/:id/files/*", bodyLimit({ maxSize: MAX_FILE_BYTES }), async (c) => {
  const id = c.req.param("id");
  if (!ID_RE.test(id) || !db.prepare(`SELECT 1 FROM songs WHERE id = ?`).get(id)) return c.json({ error: "música não encontrada" }, 404);
  const name = decodeURIComponent(c.req.path.split("/files/")[1] ?? "");

  let target: string | null = null;
  const orig = name.match(/^original\.([a-z0-9]+)$/);
  const stem = name.match(/^stems\/([a-z]+)\.mp3$/);
  if (orig && (AUDIO_FORMATS as readonly string[]).includes(orig[1])) target = originalPath(id, orig[1]);
  else if (name === "cover.jpg") target = coverPath(id);
  else if (stem && STEM_NAMES.includes(stem[1] as StemName)) target = stemPath(id, stem[1]);
  if (!target) return c.json({ error: "arquivo não permitido" }, 400);
  if (!c.req.raw.body) return c.json({ error: "corpo vazio" }, 400);

  await saveStream(target, c.req.raw.body);
  return c.json({ ok: true });
});

/** Fecha a importação da música: recalcula o espaço ocupado. */
importRoutes.post("/songs/:id/done", async (c) => {
  const id = c.req.param("id");
  if (!ID_RE.test(id)) return c.json({ error: "id inválido" }, 400);
  db.prepare(`UPDATE songs SET bytes = ? WHERE id = ?`).run(await songBytes(id), id);
  return c.json({ ok: true });
});
