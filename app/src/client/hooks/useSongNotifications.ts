import { useEffect, useRef } from "react";
import type { Song, User } from "../../shared/types.ts";
import { api } from "../lib/api.ts";

/** Pede permissão de notificação do navegador (chamado ao enviar uma música). */
export function askNotificationPermission() {
  if ("Notification" in window && Notification.permission === "default") void Notification.requestPermission();
}

/**
 * Avisa quando uma música que a pessoa pediu fica pronta (ou dá erro): notificação do navegador
 * se a aba estiver em segundo plano, e um aviso na página. Funciona com qualquer aba do site aberta.
 */
export function useSongNotifications(user: User, toast: (text: string, tone?: "info" | "error") => void) {
  const known = useRef<Map<string, Song["status"]> | null>(null);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const check = async () => {
      try {
        const list = await api.listSongs();
        if (!alive) return;
        const mine = list.filter((s) => s.requested_by_id === user.id);
        const prev = known.current;
        known.current = new Map(mine.map((s) => [s.id, s.status]));
        if (prev) {
          for (const s of mine) {
            const before = prev.get(s.id);
            if (!before || before === s.status || (s.status !== "done" && s.status !== "error")) continue;
            const text = s.status === "done" ? `"${s.title}" está pronta para cantar! 🎤` : `"${s.title}" deu erro na separação.`;
            toast(text, s.status === "done" ? "info" : "error");
            if ("Notification" in window && Notification.permission === "granted" && document.hidden) {
              const n = new Notification("Karaokê", { body: text, tag: s.id, icon: "/icon-192.png" });
              n.onclick = () => {
                focus();
                if (s.status === "done") location.hash = `#/musica/${s.id}`;
                n.close();
              };
            }
          }
        }
        const pending = mine.some((s) => s.status === "queued" || s.status === "processing");
        timer = window.setTimeout(check, pending ? 8000 : 60000);
      } catch {
        timer = window.setTimeout(check, 30000);
      }
    };
    void check();
    // Depois de enviar uma música, confere logo.
    const kick = () => {
      clearTimeout(timer);
      timer = window.setTimeout(check, 2000);
    };
    addEventListener("karaoke:song-requested", kick);
    return () => {
      alive = false;
      clearTimeout(timer);
      removeEventListener("karaoke:song-requested", kick);
    };
  }, [user.id, toast]);
}
