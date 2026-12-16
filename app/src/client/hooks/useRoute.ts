import { useEffect, useState } from "react";

export type Route =
  | { name: "library" }
  | { name: "player"; id: string; party: string | null }
  | { name: "users" }
  | { name: "admin" }
  | { name: "account" }
  | { name: "party" }
  | { name: "wishes" }
  | { name: "tv" }
  | { name: "remote"; code: string | null }
  | { name: "invite"; token: string }
  | { name: "login" };

export function parseRoute(hash: string): Route {
  const [path, query = ""] = hash.replace(/^#/, "").split("?");
  const q = new URLSearchParams(query);
  let m = path.match(/^\/musica\/([\w-]+)/);
  if (m) return { name: "player", id: m[1], party: q.get("festa") };
  m = path.match(/^\/convite\/([\w-]+)/);
  if (m) return { name: "invite", token: m[1] };
  m = path.match(/^\/controle(?:\/(\d{4}))?/);
  if (m) return { name: "remote", code: m[1] ?? null };
  if (path.startsWith("/entrar")) return { name: "login" };
  if (path.startsWith("/usuarios")) return { name: "users" };
  if (path.startsWith("/painel")) return { name: "admin" };
  if (path.startsWith("/conta")) return { name: "account" };
  if (path.startsWith("/festa")) return { name: "party" };
  if (path.startsWith("/desejos")) return { name: "wishes" };
  if (path.startsWith("/tv")) return { name: "tv" };
  return { name: "library" };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash));
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}
