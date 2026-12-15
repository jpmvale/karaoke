import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import {
  type AuthEnv,
  clearLoginFailures,
  currentUser,
  endSession,
  hashPassword,
  loginBlocked,
  registerLoginFailure,
  requireUser,
  startSession,
  verifyPassword,
} from "./auth.ts";
import { invites, users, workers } from "./db.ts";
import { appHealth, workerHealth } from "./health.ts";
import { adminRoutes, USERNAME_RE } from "./routes/admin.ts";
import { body, clean } from "./routes/common.ts";
import { libraryRoutes } from "./routes/library.ts";
import { remoteRoutes } from "./routes/remote.ts";
import { songsRoutes } from "./routes/songs.ts";
import { importRoutes } from "./routes/import.ts";
import { worker } from "./routes/worker.ts";
import type { WorkerStatus } from "../shared/types.ts";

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

// ---------- Saúde (sem login) ----------
// Lidas pelo healthcheck do Docker e pelas sondas da VPS; `version` é o commit publicado.
app.get("/api/health", async (c) => {
  const h = await appHealth();
  return c.json({ ...h, version: process.env.APP_VERSION ?? "dev" }, h.status === "ok" ? 200 : 503);
});
// PC desligado é normal (200). 503 só quando ele está ligado e as músicas não andam.
app.get("/api/health/worker", (c) => {
  const h = workerHealth();
  return c.json(h, h.status === "ok" ? 200 : 503);
});

// ---------- Sessão ----------
app.post("/api/login", async (c) => {
  const ip = clientIp(c);
  if (loginBlocked(ip)) return c.json({ error: "muitas tentativas; espere alguns minutos" }, 429);

  const b = await body<{ username: string; password: string }>(c);
  const user = users.findForLogin(clean(b.username, 64));
  const ok = !!user && (await verifyPassword(b.password ?? "", user.password_hash));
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

// ---------- Convites (sem login) ----------
app.get("/api/invites/:token", (c) => {
  const inv = invites.valid(c.req.param("token"));
  return inv ? c.json({ valid: true, role: inv.role }) : c.json({ valid: false, error: "convite inválido, já usado ou vencido" }, 404);
});

app.post("/api/invites/:token", async (c) => {
  const ip = clientIp(c);
  if (loginBlocked(ip)) return c.json({ error: "muitas tentativas; espere alguns minutos" }, 429);
  const token = c.req.param("token");
  const inv = invites.valid(token);
  if (!inv) {
    registerLoginFailure(ip);
    return c.json({ error: "convite inválido, já usado ou vencido" }, 404);
  }
  const b = await body<{ username: string; password: string }>(c);
  const name = clean(b.username, 32);
  if (!USERNAME_RE.test(name)) return c.json({ error: "usuário deve ter de 2 a 32 letras, números, ponto, hífen ou _" }, 400);
  if ((b.password ?? "").length < 8) return c.json({ error: "a senha precisa de pelo menos 8 caracteres" }, 400);
  if (users.findForLogin(name)) return c.json({ error: "esse nome de usuário já existe; escolha outro" }, 409);
  const id = randomUUID();
  users.create({ id, username: name, passwordHash: await hashPassword(b.password!), role: inv.role });
  if (!invites.use(token, id)) {
    users.remove(id);
    return c.json({ error: "convite já usado" }, 409);
  }
  await startSession(c, id);
  return c.json({ user: users.get(id) }, 201);
});

// ---------- Worker do PC (token próprio) ----------
app.route("/api/worker/import", importRoutes);
app.route("/api/worker", worker);

// ---------- Site (exige login) ----------
const site = new Hono<AuthEnv>();
site.use(requireUser);

site.get("/status", (c) => {
  const list = workers.list();
  const busy = list.find((w) => w.online && w.current_song_id);
  const latest = list[0];
  const status: WorkerStatus = {
    online: list.some((w) => w.online),
    last_seen: latest?.last_seen ?? null,
    gpu: (busy ?? list.find((w) => w.online) ?? latest)?.gpu ?? null,
    current_song_id: busy?.current_song_id ?? null,
    workers: list,
  };
  return c.json({ worker: status });
});

site.post("/me/password", async (c) => {
  const { current = "", next = "" } = await body<{ current: string; next: string }>(c);
  const me = users.findForLogin(c.get("user").username);
  if (!me || !(await verifyPassword(current, me.password_hash))) return c.json({ error: "senha atual incorreta" }, 400);
  if (next.length < 8) return c.json({ error: "a nova senha precisa de pelo menos 8 caracteres" }, 400);
  if (next === current) return c.json({ error: "escolha uma senha diferente da atual" }, 400);
  users.setPassword(me.id, await hashPassword(next));
  return c.json({ ok: true, user: users.get(me.id) });
});

site.route("/songs", songsRoutes);
site.route("/", libraryRoutes);
site.route("/remote", remoteRoutes);
site.route("/admin", adminRoutes);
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
