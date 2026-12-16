/** Área do admin: contas, convites, ajustes, saúde do sistema e PCs. */
import { randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { hashPassword, requireAdmin } from "../auth.ts";
import { DEFAULT_SETTINGS, invites, settings, songs, users, workers, type Settings } from "../db.ts";
import { diskInfo } from "../storage.ts";
import type { Role } from "../../shared/types.ts";
import { body, clean, type Env } from "./common.ts";

// "visitante-" fica reservado para as contas automáticas do site aberto.
export const USERNAME_RE = /^(?!visitante-)[\p{L}\p{N}._-]{2,32}$/iu;

export const adminRoutes = new Hono<Env>();
adminRoutes.use(requireAdmin);

// ---------- Usuários ----------

adminRoutes.get("/users", (c) => c.json(users.list()));

/** Cria a conta com senha temporária: a pessoa troca no primeiro login. */
adminRoutes.post("/users", async (c) => {
  const b = await body<{ username: string; password: string; role: Role }>(c);
  const name = clean(b.username, 32);
  const password = b.password ?? "";
  if (!USERNAME_RE.test(name)) return c.json({ error: "usuário deve ter de 2 a 32 letras, números, ponto, hífen ou _" }, 400);
  if (password.length < 8) return c.json({ error: "a senha precisa de pelo menos 8 caracteres" }, 400);
  if (users.findForLogin(name)) return c.json({ error: "esse usuário já existe" }, 409);
  const id = randomUUID();
  users.create({ id, username: name, passwordHash: await hashPassword(password), role: b.role === "admin" ? "admin" : "user", mustChange: true });
  return c.json(users.get(id), 201);
});

adminRoutes.post("/users/:id/password", async (c) => {
  const { password = "" } = await body<{ password: string }>(c);
  if (password.length < 8) return c.json({ error: "a senha precisa de pelo menos 8 caracteres" }, 400);
  if (!users.get(c.req.param("id"))) return c.json({ error: "usuário não encontrado" }, 404);
  users.setPassword(c.req.param("id"), await hashPassword(password), c.req.param("id") !== c.get("user").id);
  return c.json({ ok: true });
});

adminRoutes.delete("/users/:id", (c) => {
  const id = c.req.param("id");
  if (id === c.get("user").id) return c.json({ error: "você não pode apagar a própria conta" }, 400);
  users.remove(id);
  return c.json({ ok: true });
});

// ---------- Convites ----------

adminRoutes.get("/invites", (c) => c.json(invites.list()));

adminRoutes.post("/invites", async (c) => {
  const b = await body<{ role: Role; days: number }>(c);
  const token = randomBytes(18).toString("base64url");
  const days = Math.min(Math.max(Math.round(Number(b.days) || 7), 1), 60);
  invites.create(token, b.role === "admin" ? "admin" : "user", c.get("user").id, days);
  return c.json(invites.list().find((i) => i.token === token), 201);
});

adminRoutes.delete("/invites/:token", (c) => {
  invites.remove(c.req.param("token"));
  return c.json({ ok: true });
});

// ---------- Ajustes ----------

adminRoutes.get("/settings", (c) => c.json(settings.get()));

adminRoutes.put("/settings", async (c) => {
  const b = await body<Settings>(c);
  const patch: Partial<Settings> = {};
  for (const k of ["max_pending_per_user", "quota_mb_per_user"] as const) {
    if (b[k] !== undefined) {
      const n = Math.round(Number(b[k]));
      if (!Number.isFinite(n) || n < 0) return c.json({ error: "use números a partir de 0 (0 = sem limite)" }, 400);
      patch[k] = n;
    }
  }
  for (const k of ["vocal_model", "multi_model", "backing_model"] as const) {
    if (b[k] !== undefined) {
      const v = clean(b[k], 200);
      if (v && !/^[\w.\-]+$/.test(v)) return c.json({ error: `nome de modelo inválido: ${v}` }, 400);
      patch[k] = v;
    }
  }
  settings.set(patch);
  return c.json(settings.get());
});

adminRoutes.get("/settings/defaults", (c) => c.json(DEFAULT_SETTINGS));

// ---------- Saúde do sistema ----------

adminRoutes.get("/stats", async (c) => c.json({ ...songs.stats(), disk: await diskInfo(), workers: workers.list() }));

adminRoutes.delete("/workers/:id", (c) => {
  workers.remove(c.req.param("id"));
  return c.json({ ok: true });
});
