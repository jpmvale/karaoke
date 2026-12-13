import path from "node:path";

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`Variável de ambiente ${name} não definida. Copie app/.env.example para app/.env e preencha.`);
    process.exit(1);
  }
  return v;
}

export const config = {
  port: Number(process.env.PORT ?? 8787),
  dataDir: path.resolve(process.env.DATA_DIR ?? "./data"),
  appPassword: required("APP_PASSWORD"),
  sessionSecret: required("SESSION_SECRET"),
  workerToken: required("WORKER_TOKEN"),
  /** Em produção (atrás de HTTPS na VPS) o cookie vira Secure. */
  secureCookies: process.env.NODE_ENV === "production",
};
