import type { AuthEnv } from "../auth.ts";
import { songs } from "../db.ts";
import type { User } from "../../shared/types.ts";

export type Env = AuthEnv;

/** Quem pediu a música ou o admin. */
export const canManage = (user: User, songId: string) => user.role === "admin" || songs.ownerId(songId) === user.id;

export async function body<T>(c: { req: { json: <U>() => Promise<U> } }): Promise<Partial<T>> {
  return c.req.json<Partial<T>>().catch(() => ({}) as Partial<T>);
}

export const clean = (s: unknown, max = 200) => (typeof s === "string" ? s.trim().slice(0, max) : "");
