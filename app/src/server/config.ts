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
  sessionSecret: required("SESSION_SECRET"),
  workerToken: required("WORKER_TOKEN"),
  /** Criam a conta de admin na primeira vez que o servidor sobe (banco sem usuários). */
  adminUsername: process.env.ADMIN_USERNAME?.trim() || "admin",
  adminPassword: process.env.ADMIN_PASSWORD?.trim() || process.env.APP_PASSWORD?.trim() || "",
  /** Em produção (atrás de HTTPS) o cookie vira Secure. */
  secureCookies: process.env.NODE_ENV === "production",
  /** Site aberto: quantos visitantes novos cada IP pode criar por hora. */
  guestsPerIpPerHour: Number(process.env.GUESTS_PER_IP_PER_HOUR ?? 30),
  /** Quantas músicas visitantes (sem conta) de um mesmo IP podem pedir por hora; 0 = sem limite. */
  guestRequestsPerIpPerHour: Number(process.env.GUEST_REQUESTS_PER_IP_PER_HOUR ?? 6),
  /** Limites de upload. */
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB ?? 50),
};
