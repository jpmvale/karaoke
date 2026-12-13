import { timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { config } from "./config.ts";

const COOKIE = "karaoke_session";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 dias

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const checkPassword = (password: string) => safeEqual(password, config.appPassword);

export async function startSession(c: Parameters<MiddlewareHandler>[0]) {
  const expires = Date.now() + MAX_AGE * 1000;
  await setSignedCookie(c, COOKIE, String(expires), config.sessionSecret, {
    httpOnly: true,
    sameSite: "Lax",
    secure: config.secureCookies,
    path: "/",
    maxAge: MAX_AGE,
  });
}

export function endSession(c: Parameters<MiddlewareHandler>[0]) {
  deleteCookie(c, COOKIE, { path: "/" });
}

export async function isLoggedIn(c: Parameters<MiddlewareHandler>[0]): Promise<boolean> {
  const value = await getSignedCookie(c, config.sessionSecret, COOKIE);
  return typeof value === "string" && Number(value) > Date.now();
}

/** Rotas do site: exige cookie de sessão válido. */
export const requireSession: MiddlewareHandler = async (c, next) => {
  if (!(await isLoggedIn(c))) return c.json({ error: "não autenticado" }, 401);
  return next();
};

/** Rotas do worker do PC: Authorization: Bearer <WORKER_TOKEN>. */
export const requireWorkerToken: MiddlewareHandler = async (c, next) => {
  const got = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!safeEqual(got, config.workerToken)) return c.json({ error: "token do worker inválido" }, 401);
  return next();
};
