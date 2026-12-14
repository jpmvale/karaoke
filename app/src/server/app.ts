import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  type AuthEnv,
  clearLoginFailures,
  currentUser,
  endSession,
  hashPassword,
  loginBlocked,
  registerLoginFailure,
  requireAdmin,
  requireUser,
  requireWorkerToken,
  startSession,
  verifyPassword,
} from "./auth.ts";
import { config } from "./config.ts";
import { lyrics, songs, users, workerState } from "./db.ts";
import { enqueueAlbumLookup } from "./album.ts";
import { fromPasted, fromTrack, getById, lyricsFor, searchCandidates } from "./lyrics.ts";
import { coverPath, originalPath, removeSongFiles, saveStream, serveAudio, serveImage, stemPath } from "./storage.ts";
import { STEM_NAMES, type Job, type Role, type SeparationMode, type StemName, type User } from "../shared/types.ts";

const MAX_UPLOAD_BYTES = config.maxUploadMb * 1024 * 1024;
const MAX_STEM_BYTES = 200 * 1024 * 1024;
const USERNAME_RE = /^[\p{L}\p{N}._-]{2,32}$/u;

export const app = new Hono();

function clientIp(c: Context): string {
  // Atrás do proxy reverso (Caddy) o IP real vem no X-Forwarded-For.
  const fwd = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (fwd) return fwd;
  try {
    return getConnInfo(c).remote.address ?? "?";
  } catch {
    return "?";
  }
}

// ---------- Sessão ----------
app.post("/api/login", async (c) => {
  const ip = clientIp(c);
  if (loginBlocked(ip)) return c.json({ error: "muitas tentativas; espere alguns minutos" }, 429);

  const { username = "", password = "" } = await c.req
    .json<{ username?: string; password?: string }>()
    .catch(() => ({ username: "", password: "" }));
  const user = users.findForLogin(username.trim());
  const ok = !!user && (await verifyPassword(password, user.password_hash));
  if (!ok) {
    registerLoginFailure(ip);
    await new Promise((r) => setTimeout(r, 400));
    return c.json({ error: "usuário ou senha incorretos" }, 401);
  }
  clearLoginFailures(ip);
  await startSession(c, user.id);
  const { password_hash: _, ...publicUser } = user;
  return c.json({ user: publicUser });
});

app.post("/api/logout", (c) => {
  endSession(c);
  return c.json({ ok: true });
});

app.get("/api/me", async (c) => c.json({ user: (await currentUser(c)) ?? null }));

// ---------- Worker do PC (token próprio) ----------
const worker = new Hono();
worker.use(requireWorkerToken);

/** Sinal de vida: o PC manda a cada poucos segundos, inclusive durante uma separação. */
worker.post("/heartbeat", async (c) => {
  const { gpu = null, current_song_id = null } = await c.req
    .json<{ gpu?: string | null; current_song_id?: string | null }>()
    .catch(() => ({}) as { gpu?: string | null; current_song_id?: string | null });
  workerState.heartbeat(gpu, current_song_id);
  return c.json({ ok: true });
});

/** Pega o próximo job. 204 = fila vazia. */
worker.post("/claim", (c) => {
  const row = songs.claim();
  workerState.heartbeat(null, row?.id ?? null);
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
  songs.complete(c.req.param("id"), stems.filter((s) => STEM_NAMES.includes(s)), duration ?? null);
  workerState.heartbeat(null, null);
  return c.json({ ok: true });
});

worker.post("/jobs/:id/fail", async (c) => {
  const { error } = await c.req.json<{ error: string }>();
  songs.fail(c.req.param("id"), String(error));
  workerState.heartbeat(null, null);
  return c.json({ ok: true });
});

app.route("/api/worker", worker);

// ---------- Site (exige login) ----------
const site = new Hono<AuthEnv>();
site.use(requireUser);

const canManage = (user: User, songId: string) => user.role === "admin" || songs.ownerId(songId) === user.id;

site.get("/status", (c) => c.json({ worker: workerState.get() }));

site.post("/me/password", async (c) => {
  const { current = "", next = "" } = await c.req.json<{ current?: string; next?: string }>();
  const me = users.findForLogin(c.get("user").username);
  if (!me || !(await verifyPassword(current, me.password_hash))) return c.json({ error: "senha atual incorreta" }, 400);
  if (next.length < 8) return c.json({ error: "a nova senha precisa de pelo menos 8 caracteres" }, 400);
  users.setPassword(me.id, await hashPassword(next));
  return c.json({ ok: true });
});

site.get("/songs", (c) => c.json(songs.list()));

site.post("/songs", bodyLimit({ maxSize: MAX_UPLOAD_BYTES + 1024 * 1024 }), async (c) => {
  const form = await c.req.formData();
  const file = form.get("file");
  const title = String(form.get("title") ?? "").trim().slice(0, 200);
  const artist = String(form.get("artist") ?? "").trim().slice(0, 200);
  const mode: SeparationMode = form.get("mode") === "full" ? "full" : "karaoke";
  const durationRaw = Number(form.get("duration"));
  const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null;

  if (!(file instanceof File)) return c.json({ error: "envie um arquivo MP3" }, 400);
  if (file.size > MAX_UPLOAD_BYTES) return c.json({ error: `arquivo maior que ${config.maxUploadMb} MB` }, 413);
  if (!title) return c.json({ error: "informe o título" }, 400);

  const id = randomUUID();
  await saveStream(originalPath(id), file.stream());
  songs.create({ id, title, artist, duration, mode, userId: c.get("user").id });
  enqueueAlbumLookup(id);
  return c.json(songs.get(id), 201);
});

site.get("/songs/:id", (c) => {
  const song = songs.get(c.req.param("id"));
  return song ? c.json(song) : c.json({ error: "música não encontrada" }, 404);
});

site.patch("/songs/:id", async (c) => {
  const id = c.req.param("id");
  if (!songs.get(id)) return c.json({ error: "música não encontrada" }, 404);
  if (!canManage(c.get("user"), id)) return c.json({ error: "só quem pediu ou o admin pode editar" }, 403);
  const { title = "", artist = "" } = await c.req.json<{ title?: string; artist?: string }>();
  if (!title.trim()) return c.json({ error: "informe o título" }, 400);
  const before = songs.get(id)!;
  songs.update(id, { title: title.trim().slice(0, 200), artist: artist.trim().slice(0, 200) });
  // Mudou título/artista: o álbum pode ser outro.
  if (before.title !== title.trim() || before.artist !== artist.trim()) {
    lyrics.forget(id);
    songs.resetAlbum(id);
    enqueueAlbumLookup(id);
  }
  return c.json(songs.get(id));
});

/** Busca de novo os dados do álbum (ex.: capa errada). */
site.post("/songs/:id/album", (c) => {
  const id = c.req.param("id");
  if (!songs.get(id)) return c.json({ error: "música não encontrada" }, 404);
  if (!canManage(c.get("user"), id)) return c.json({ error: "só quem pediu ou o admin pode fazer isso" }, 403);
  songs.resetAlbum(id);
  enqueueAlbumLookup(id);
  return c.json(songs.get(id));
});

/** Reprocessa: pedir o demux completo de uma música que só tinha o modo sem voz, ou tentar de novo após erro. */
site.post("/songs/:id/reprocess", async (c) => {
  const id = c.req.param("id");
  const song = songs.get(id);
  if (!song) return c.json({ error: "música não encontrada" }, 404);
  if (song.status === "queued" || song.status === "processing") return c.json({ error: "a música já está na fila" }, 409);
  const { mode } = await c.req.json<{ mode: SeparationMode }>();
  songs.requeue(id, mode === "full" ? "full" : "karaoke");
  return c.json(songs.get(id));
});

site.delete("/songs/:id", async (c) => {
  const id = c.req.param("id");
  if (!songs.get(id)) return c.json({ error: "música não encontrada" }, 404);
  if (!canManage(c.get("user"), id)) return c.json({ error: "só quem pediu ou o admin pode apagar" }, 403);
  songs.remove(id);
  await removeSongFiles(id);
  return c.json({ ok: true });
});

site.get("/songs/:id/cover", (c) => serveImage(c, coverPath(c.req.param("id"))));
site.get("/songs/:id/stems/:stem", (c) => serveAudio(c, stemPath(c.req.param("id"), c.req.param("stem"))));

site.get("/songs/:id/lyrics", async (c) => {
  try {
    const l = await lyricsFor(c.req.param("id"));
    return l ? c.json(l) : c.json({ error: "música não encontrada" }, 404);
  } catch {
    return c.json({ error: "LRCLIB indisponível" }, 502);
  }
});

/** Resultados do LRCLIB para trocar a letra. */
site.get("/songs/:id/lyrics/search", async (c) => {
  const song = songs.get(c.req.param("id"));
  if (!song) return c.json({ error: "música não encontrada" }, 404);
  const q = (c.req.query("q") ?? `${song.artist} ${song.title}`).trim().slice(0, 200);
  if (!q) return c.json([]);
  try {
    return c.json(await searchCandidates(q, song.duration));
  } catch {
    return c.json({ error: "LRCLIB indisponível" }, 502);
  }
});

/** Troca a letra: { lrclib_id } escolhe um resultado do LRCLIB; { text } guarda uma letra colada ou sincronizada à mão. */
site.put("/songs/:id/lyrics", async (c) => {
  const id = c.req.param("id");
  if (!songs.get(id)) return c.json({ error: "música não encontrada" }, 404);
  const body = await c.req.json<{ lrclib_id?: number; text?: string; offset?: number }>().catch(() => ({}) as { lrclib_id?: number; text?: string; offset?: number });
  const offset = Number.isFinite(body.offset) ? Number(body.offset) : 0;
  if (typeof body.lrclib_id === "number") {
    try {
      const t = await getById(body.lrclib_id);
      if (!t) return c.json({ error: "letra não encontrada no LRCLIB" }, 404);
      lyrics.save(id, fromTrack(t), offset, c.get("user").id);
    } catch {
      return c.json({ error: "LRCLIB indisponível" }, 502);
    }
  } else if (typeof body.text === "string" && body.text.trim()) {
    lyrics.save(id, fromPasted(body.text), offset, c.get("user").id);
  } else {
    return c.json({ error: "escolha uma letra ou cole o texto" }, 400);
  }
  return c.json(lyrics.get(id));
});

/** Sincronia da letra: vale para todo mundo que cantar essa música. */
site.put("/songs/:id/lyrics/offset", async (c) => {
  const id = c.req.param("id");
  const { offset } = await c.req.json<{ offset?: number }>().catch(() => ({ offset: undefined }));
  if (typeof offset !== "number" || !Number.isFinite(offset) || Math.abs(offset) > 60) return c.json({ error: "ajuste inválido" }, 400);
  if (!lyrics.get(id)) return c.json({ error: "essa música ainda não tem letra" }, 404);
  lyrics.setOffset(id, Math.round(offset * 100) / 100);
  return c.json(lyrics.get(id));
});

// ---------- Usuários (admin) ----------
const admin = new Hono<AuthEnv>();
admin.use(requireAdmin);

admin.get("/", (c) => c.json(users.list()));

admin.post("/", async (c) => {
  const { username = "", password = "", role = "user" } = await c.req.json<{ username?: string; password?: string; role?: Role }>();
  const name = username.trim();
  if (!USERNAME_RE.test(name)) return c.json({ error: "usuário deve ter de 2 a 32 letras, números, ponto, hífen ou _" }, 400);
  if (password.length < 8) return c.json({ error: "a senha precisa de pelo menos 8 caracteres" }, 400);
  if (users.findForLogin(name)) return c.json({ error: "esse usuário já existe" }, 409);
  const id = randomUUID();
  users.create({ id, username: name, passwordHash: await hashPassword(password), role: role === "admin" ? "admin" : "user" });
  return c.json(users.get(id), 201);
});

admin.post("/:id/password", async (c) => {
  const { password = "" } = await c.req.json<{ password?: string }>();
  if (password.length < 8) return c.json({ error: "a senha precisa de pelo menos 8 caracteres" }, 400);
  if (!users.get(c.req.param("id"))) return c.json({ error: "usuário não encontrado" }, 404);
  users.setPassword(c.req.param("id"), await hashPassword(password));
  return c.json({ ok: true });
});

admin.delete("/:id", (c) => {
  const id = c.req.param("id");
  if (id === c.get("user").id) return c.json({ error: "você não pode apagar a própria conta" }, 400);
  users.remove(id);
  return c.json({ ok: true });
});

site.route("/users", admin);
app.route("/api", site);

app.all("/api/*", (c) => c.json({ error: "rota não encontrada" }, 404));

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "erro interno" }, 500);
});

// ---------- Interface (build de produção) ----------
// Em dev a interface é servida pelo Vite (npm run dev); aqui só servimos o build.
if (existsSync("dist/index.html")) {
  app.use("/assets/*", serveStatic({ root: "./dist", onFound: (_p, c) => c.header("cache-control", "public, max-age=31536000, immutable") }));
  app.use("/*", serveStatic({ root: "./dist" }));
  app.get("*", serveStatic({ path: "./dist/index.html" }));
}

