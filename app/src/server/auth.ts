import { randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { config } from "./config.ts";
import { users } from "./db.ts";
import type { User } from "../shared/types.ts";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

const COOKIE = "karaoke_session";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 dias

export type AuthEnv = { Variables: { user: User } };

// ---------- Senhas ----------

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, saltB64, hashB64] = stored.split("$");
  if (algo !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const got = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length);
  return timingSafeEqual(got, expected);
}

/** Na primeira execução (sem usuários), cria o admin a partir do .env. */
export async function ensureAdmin() {
  if (users.count() > 0) return;
  if (!config.adminPassword) {
    console.error("Nenhum usuário cadastrado: defina ADMIN_PASSWORD no .env para criar a conta de admin.");
    process.exit(1);
  }
  users.create({
    id: randomUUID(),
    username: config.adminUsername,
    passwordHash: await hashPassword(config.adminPassword),
    role: "admin",
  });
  console.log(`Conta de admin "${config.adminUsername}" criada.`);
}

// ---------- Sessão ----------

export async function startSession(c: Context, userId: string) {
  const expires = Date.now() + MAX_AGE * 1000;
  await setSignedCookie(c, COOKIE, `${userId}.${expires}`, config.sessionSecret, {
    httpOnly: true,
    sameSite: "Lax",
    secure: config.secureCookies,
    path: "/",
    maxAge: MAX_AGE,
  });
}

export function endSession(c: Context) {
  deleteCookie(c, COOKIE, { path: "/" });
}

export async function currentUser(c: Context): Promise<User | undefined> {
  const value = await getSignedCookie(c, config.sessionSecret, COOKIE);
  if (typeof value !== "string") return undefined;
  const [userId, expires] = value.split(".");
  if (!userId || !(Number(expires) > Date.now())) return undefined;
  // Consulta o banco a cada requisição: apagar a conta derruba a sessão na hora.
  return users.get(userId);
}

const ALLOWED_WITH_TEMP_PASSWORD = ["/api/me/password", "/api/status"];

/** Rotas do site: exige usuário logado. */
export const requireUser: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const user = await currentUser(c);
  if (!user) return c.json({ error: "não autenticado" }, 401);
  // Senha temporária: só deixa trocar a senha (e sair) até a pessoa escolher a dela.
  if (user.must_change_password && !ALLOWED_WITH_TEMP_PASSWORD.some((p) => c.req.path.endsWith(p))) {
    return c.json({ error: "troque a senha temporária antes de continuar", code: "must_change_password" }, 403);
  }
  c.set("user", user);
  return next();
};

export const requireAdmin: MiddlewareHandler<AuthEnv> = async (c, next) => {
  if (c.get("user")?.role !== "admin") return c.json({ error: "só o admin pode fazer isso" }, 403);
  return next();
};

// ---------- Worker do PC ----------

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Authorization: Bearer <WORKER_TOKEN>. */
export const requireWorkerToken: MiddlewareHandler = async (c, next) => {
  const got = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!safeEqual(got, config.workerToken)) return c.json({ error: "token do worker inválido" }, 401);
  return next();
};

// ---------- Limite de tentativas de login ----------

const attempts = new Map<string, { count: number; until: number }>();

/** Até 10 erros por IP a cada 15 minutos. */
export function loginBlocked(ip: string): boolean {
  const a = attempts.get(ip);
  return !!a && a.count >= 10 && a.until > Date.now();
}
export function registerLoginFailure(ip: string) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.until < now) attempts.set(ip, { count: 1, until: now + 15 * 60 * 1000 });
  else a.count++;
}
export function clearLoginFailures(ip: string) {
  attempts.delete(ip);
}
