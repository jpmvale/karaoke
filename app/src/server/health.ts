/**
 * Saúde do site e do worker, para as sondas de monitoramento. As rotas são públicas: só estados e horários,
 * nada de nomes de músicas ou de pessoas.
 */
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { diskInfo } from "./storage.ts";

/** Com menos que isso livre, um envio já pode falhar no meio. */
const MIN_FREE_BYTES = 500 * 1024 * 1024;

export interface AppHealth {
  status: "ok" | "error";
  problems: string[];
}

export async function appHealth(): Promise<AppHealth> {
  const problems: string[] = [];
  try {
    db.prepare(`SELECT COUNT(*) FROM users`).get();
  } catch {
    problems.push("banco");
  }
  await access(config.dataDir, constants.W_OK).catch(() => problems.push("pasta de dados"));
  const disk = await diskInfo();
  if (disk && disk.free < MIN_FREE_BYTES) problems.push("disco cheio");
  return { status: problems.length ? "error" : "ok", problems };
}

/** Ligado, sem nada na mão e com música esperando por este tempo = o loop do worker travou. */
const IDLE_STUCK_MINUTES = 10;
/** Uma separação leva uns 5 min na RTX; o sinal de vida vem de outra thread e continua mesmo se a GPU travar. */
const JOB_STUCK_MINUTES = 60;
/** Estas últimas tentativas seguidas com erro = o problema é o worker, não a música. */
const FAILURES_IN_A_ROW = 3;

export interface WorkerHealth {
  status: "ok" | "error";
  /** desligado é normal: o PC só fica ligado quando alguém usa. */
  worker: "desligado" | "livre" | "separando" | "parado" | "travado" | "falhando";
  pending: number;
  last_seen: string | null;
}

export function workerHealth(now = Date.now()): WorkerHealth {
  const ago = (iso: string | null | undefined) => (iso ? (now - Date.parse(iso)) / 60_000 : Infinity);
  const since = new Date(now - 30_000).toISOString();
  const w = db
    .prepare(`SELECT MAX(last_seen) AS last_seen, MIN(CASE WHEN last_seen > ? THEN online_since END) AS online_since, COALESCE(SUM(last_seen > ?), 0) AS online FROM workers`)
    .get(since, since) as { last_seen: string | null; online_since: string | null; online: number };
  const q = db
    .prepare(
      `SELECT COALESCE(SUM(status IN ('queued', 'processing')), 0) AS pending, COALESCE(SUM(status = 'queued'), 0) AS queued,
              MIN(CASE WHEN status = 'processing' THEN started_at END) AS processing_since,
              MIN(CASE WHEN status = 'queued' THEN MAX(created_at, COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', queue_order / 1000.0, 'unixepoch'), '')) END) AS queued_since,
              MAX(MAX(COALESCE(started_at, ''), COALESCE(finished_at, ''))) AS last_activity
       FROM songs`,
    )
    .get() as { pending: number; queued: number; processing_since: string | null; queued_since: string | null; last_activity: string | null };

  const out = (status: WorkerHealth["status"], worker: WorkerHealth["worker"]): WorkerHealth => ({ status, worker, pending: q.pending, last_seen: w.last_seen });
  if (!w.online) return out("ok", "desligado");

  const recent = db
    .prepare(`SELECT status FROM songs WHERE started_at > ? AND status IN ('done', 'error') ORDER BY started_at DESC LIMIT ?`)
    .all(new Date(now - 24 * 3600_000).toISOString(), FAILURES_IN_A_ROW) as { status: string }[];
  if (recent.length === FAILURES_IN_A_ROW && recent.every((r) => r.status === "error")) return out("error", "falhando");

  if (q.processing_since) return Math.min(ago(q.processing_since), ago(w.online_since)) > JOB_STUCK_MINUTES ? out("error", "travado") : out("ok", "separando");

  // Conta a partir do que aconteceu por último: a música entrou na fila, o PC ligou ou terminou a anterior.
  const idle = Math.min(ago(q.queued_since), ago(w.online_since), ago(q.last_activity));
  return q.queued > 0 && idle > IDLE_STUCK_MINUTES ? out("error", "parado") : out("ok", "livre");
}
