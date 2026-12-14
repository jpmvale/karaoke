import { useEffect, useState } from "react";
import type { WorkerStatus } from "../../shared/types.ts";
import { api } from "../lib/api.ts";

/** Estado do PC (worker), atualizado a cada 10s. */
export function useWorkerStatus(): WorkerStatus | null {
  const [status, setStatus] = useState<WorkerStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => api.status().then((s) => alive && setStatus(s.worker), () => {});
    load();
    const t = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return status;
}
