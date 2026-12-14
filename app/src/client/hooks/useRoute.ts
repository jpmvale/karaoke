import { useEffect, useState } from "react";

export type Route =
  | { name: "library" }
  | { name: "player"; id: string }
  | { name: "users" }
  | { name: "account" };

function parse(hash: string): Route {
  const m = hash.match(/^#\/musica\/([\w-]+)/);
  if (m) return { name: "player", id: m[1] };
  if (hash.startsWith("#/usuarios")) return { name: "users" };
  if (hash.startsWith("#/conta")) return { name: "account" };
  return { name: "library" };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const on = () => setRoute(parse(location.hash));
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}
