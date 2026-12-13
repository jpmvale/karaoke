import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { checkPassword, endSession, isLoggedIn, requireSession, requireWorkerToken, startSession } from "./auth.ts";
import { config } from "./config.ts";
import { songs } from "./db.ts";
import { findLyrics } from "./lyrics.ts";
import { originalPath, removeSongFiles, saveStream, serveAudio, stemPath } from "./storage.ts";
import { STEM_NAMES, type Job, type SeparationMode, type StemName } from "../shared/types.ts";

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_STEM_BYTES = 100 * 1024 * 1024;

const app = new Hono();

// ---------- Sessão ----------
app.post("/api/login", async (c) => {
  const { password } = await c.req.json<{ password?: string }>().catch(() => ({ password: "" }));
  if (!password || !checkPassword(password)) {
    await new Promise((r) => setTimeout(r, 500)); // atrasa tentativas de força bruta
    return c.json({ error: "senha incorreta" }, 401);
  }
  await startSession(c);
  return c.json({ ok: true });
});
app.post("/api/logout", (c) => {
  endSession(c);
  return c.json({ ok: true });
});
app.get("/api/me", async (c) => c.json({ loggedIn: await isLoggedIn(c) }));

// ---------- Worker do PC (token próprio) ----------
const worker = new Hono();
worker.use(requireWorkerToken);

/** Pega o próximo job. 204 = fila vazia. */
worker.post("/claim", (c) => {
  const row = songs.claim();
  if (!row) return c.body(null, 204);
  const job: Job = { ...row, original_url: `/api/worker/jobs/${row.id}/original` };
  return c.json(job);
});

worker.get("/jobs/:id/original", (c) => serveAudio(c, originalPath(c.req.param("id"))));

worker.put("/jobs/:id/stems/:stem", bodyLimit({ maxSize: MAX_STEM_BYTES }), async (c) => {
  const { id, stem } = c.req.param();
  if (!STEM_NAMES.includes(stem as StemName)) return c.json({ error: "stem desconhecido" }, 400);
  if (!songs.get(id)) return c.json({ error: "música não encontrada" }, 404);
  if (!c.req.raw.body) return c.json({ error: "corpo vazio" }, 400);
  await saveStream(stemPath(id, stem), c.req.raw.body);
  return c.json({ ok: true });
});

worker.post("/jobs/:id/complete", async (c) => {
  const { stems, duration } = await c.req.json<{ stems: StemName[]; duration?: number }>();
  const valid = stems.filter((s) => STEM_NAMES.includes(s));
  songs.complete(c.req.param("id"), valid, duration ?? null);
  return c.json({ ok: true });
});

worker.post("/jobs/:id/fail", async (c) => {
  const { error } = await c.req.json<{ error: string }>();
  songs.fail(c.req.param("id"), String(error));
  return c.json({ ok: true });
});

app.route("/api/worker", worker);

// ---------- Site (exige login) ----------
const site = new Hono();
site.use(requireSession);

site.get("/", (c) => c.json(songs.list()));

site.post("/", bodyLimit({ maxSize: MAX_UPLOAD_BYTES + 1024 * 1024 }), async (c) => {
  const form = await c.req.formData();
  const file = form.get("file");
  const title = String(form.get("title") ?? "").trim();
  const artist = String(form.get("artist") ?? "").trim();
  const mode: SeparationMode = form.get("mode") === "full" ? "full" : "karaoke";
  const durationRaw = Number(form.get("duration"));
  const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null;

  if (!(file instanceof File)) return c.json({ error: "envie um arquivo MP3" }, 400);
  if (file.size > MAX_UPLOAD_BYTES) return c.json({ error: "arquivo maior que 50 MB" }, 413);
  if (!title) return c.json({ error: "informe o título" }, 400);

  const id = randomUUID();
  await saveStream(originalPath(id), file.stream());
  songs.create({ id, title, artist, duration, mode });
  return c.json({ id }, 201);
});

site.get("/:id", (c) => {
  const song = songs.get(c.req.param("id"));
  return song ? c.json(song) : c.json({ error: "música não encontrada" }, 404);
});

/** Reprocessa (ex.: pedir o demux completo de uma música que só tinha o modo sem voz). */
site.post("/:id/reprocess", async (c) => {
  const { mode } = await c.req.json<{ mode: SeparationMode }>();
  songs.requeue(c.req.param("id"), mode === "full" ? "full" : "karaoke");
  return c.json({ ok: true });
});

site.delete("/:id", async (c) => {
  const id = c.req.param("id");
  songs.remove(id);
  await removeSongFiles(id);
  return c.json({ ok: true });
});

site.get("/:id/original", (c) => serveAudio(c, originalPath(c.req.param("id"))));
site.get("/:id/stems/:stem", (c) => serveAudio(c, stemPath(c.req.param("id"), c.req.param("stem"))));

site.get("/:id/lyrics", async (c) => {
  const song = songs.get(c.req.param("id"));
  if (!song) return c.json({ error: "música não encontrada" }, 404);
  try {
    return c.json(await findLyrics(song.artist, song.title, song.duration));
  } catch {
    return c.json({ error: "LRCLIB indisponível" }, 502);
  }
});

app.route("/api/songs", site);

app.all("/api/*", (c) => c.json({ error: "rota não encontrada" }, 404));

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "erro interno" }, 500);
});

// ---------- Interface (build de produção) ----------
// Em dev a interface é servida pelo Vite (npm run dev); aqui só servimos o build.
if (existsSync("dist/index.html")) {
  app.use("/*", serveStatic({ root: "./dist" }));
  app.get("*", serveStatic({ path: "./dist/index.html" }));
}

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Servidor do karaokê em http://localhost:${info.port} (dados em ${config.dataDir})`);
});
