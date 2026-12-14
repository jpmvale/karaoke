/** Rotas do worker do PC (token próprio, Authorization: Bearer WORKER_TOKEN). */
import { existsSync } from "node:fs";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireWorkerToken } from "../auth.ts";
import { settings, songs, workers } from "../db.ts";
import { enqueueAlbumLookup } from "../album.ts";
import { AUDIO_FORMATS, originalPath, saveStream, serveAudio, songBytes, stemPath } from "../storage.ts";
import { STEM_NAMES, type Job, type StemName } from "../../shared/types.ts";

const MAX_STEM_BYTES = 200 * 1024 * 1024;
const MAX_ORIGINAL_BYTES = 300 * 1024 * 1024;

type Beat = { worker_id?: string; gpu?: string | null; current_song_id?: string | null; stage?: string | null; version?: string | null };

/** PCs antigos não mandam o próprio nome: ficam como "pc". */
const workerId = (raw: unknown) => (typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 64) : "pc");

export const worker = new Hono();
worker.use(requireWorkerToken);

/** Sinal de vida: o PC manda a cada poucos segundos, inclusive durante uma separação. */
worker.post("/heartbeat", async (c) => {
  const b = await c.req.json<Beat>().catch(() => ({}) as Beat);
  workers.heartbeat(workerId(b.worker_id), { gpu: b.gpu ?? null, currentSongId: b.current_song_id ?? null, stage: b.stage ?? null, version: b.version ?? null });
  // Avisa se a música atual foi cancelada (apagada) para o PC não perder tempo enviando as faixas.
  const cancelled = !!b.current_song_id && !songs.exists(b.current_song_id);
  return c.json({ ok: true, cancelled });
});

/** Pega o próximo job. 204 = fila vazia. */
worker.post("/claim", async (c) => {
  const b = await c.req.json<Beat>().catch(() => ({}) as Beat);
  const id = workerId(b.worker_id);
  const row = songs.claim(id);
  workers.heartbeat(id, { gpu: b.gpu ?? null, currentSongId: row?.id ?? null, version: b.version ?? null });
  if (!row) return c.body(null, 204);
  const s = settings.get();
  const hasOriginal = existsSync(originalPath(row.id, row.original_ext));
  const job: Job = {
    id: row.id,
    title: row.title,
    artist: row.artist,
    mode: row.mode,
    original_ext: row.original_ext,
    original_url: hasOriginal ? `/api/worker/jobs/${row.id}/original` : "",
    source_url: row.source_url,
    models: { vocal: s.vocal_model, multi: s.multi_model, backing: s.backing_model },
  };
  return c.json(job);
});

worker.get("/jobs/:id/original", (c) => {
  const id = c.req.param("id");
  return serveAudio(c, originalPath(id, songs.originalExt(id)));
});

/** YouTube: o PC baixou o áudio e envia o original (para reprocessar depois sem baixar de novo). */
worker.put("/jobs/:id/original", bodyLimit({ maxSize: MAX_ORIGINAL_BYTES }), async (c) => {
  const id = c.req.param("id");
  const ext = c.req.query("ext") ?? "m4a";
  if (!songs.exists(id)) return c.json({ error: "música não encontrada" }, 404);
  if (!(AUDIO_FORMATS as readonly string[]).includes(ext) && ext !== "webm" && ext !== "opus") return c.json({ error: "formato inválido" }, 400);
  if (!c.req.raw.body) return c.json({ error: "corpo vazio" }, 400);
  await saveStream(originalPath(id, ext), c.req.raw.body);
  const duration = Number(c.req.query("duration"));
  songs.setDownloaded(id, { duration: Number.isFinite(duration) && duration > 0 ? duration : null, bytes: await songBytes(id), ext });
  enqueueAlbumLookup(id);
  return c.json({ ok: true });
});

worker.put("/jobs/:id/stems/:stem", bodyLimit({ maxSize: MAX_STEM_BYTES }), async (c) => {
  const { id, stem } = c.req.param();
  if (!STEM_NAMES.includes(stem as StemName)) return c.json({ error: "stem desconhecido" }, 400);
  if (!songs.exists(id)) return c.json({ error: "música não encontrada (cancelada?)" }, 404);
  if (!c.req.raw.body) return c.json({ error: "corpo vazio" }, 400);
  await saveStream(stemPath(id, stem), c.req.raw.body);
  return c.json({ ok: true });
});

worker.post("/jobs/:id/complete", async (c) => {
  const id = c.req.param("id");
  const { stems, duration, worker_id } = await c.req.json<{ stems: StemName[]; duration?: number; worker_id?: string }>();
  if (!songs.exists(id)) return c.json({ error: "música não encontrada (cancelada?)" }, 404);
  songs.complete(id, stems.filter((s) => STEM_NAMES.includes(s)), duration ?? null, await songBytes(id));
  workers.heartbeat(workerId(worker_id), { gpu: null, currentSongId: null });
  return c.json({ ok: true });
});

worker.post("/jobs/:id/fail", async (c) => {
  const { error, worker_id } = await c.req.json<{ error: string; worker_id?: string }>();
  songs.fail(c.req.param("id"), String(error));
  workers.heartbeat(workerId(worker_id), { gpu: null, currentSongId: null });
  return c.json({ ok: true });
});
