import { useEffect, useState } from "react";
import { Library } from "./components/Library";
import { Login } from "./components/Login";
import { Player } from "./components/Player";
import { api } from "./lib/api";

function useHashRoute() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash;
}

export function App() {
  const hash = useHashRoute();
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const songId = hash.match(/^#\/musica\/([\w-]+)/)?.[1];

  useEffect(() => {
    api.me().then((r) => setLoggedIn(r.loggedIn), () => setLoggedIn(false));
    const onUnauthorized = () => setLoggedIn(false);
    addEventListener("karaoke:unauthorized", onUnauthorized);
    return () => removeEventListener("karaoke:unauthorized", onUnauthorized);
  }, []);

  if (loggedIn === null) return null;

  return (
    <div className="app">
      <header>
        <a href="#/" className="logo">🎤 Karaokê</a>
        {loggedIn && (
          <button className="link" onClick={() => api.logout().then(() => setLoggedIn(false))}>
            Sair
          </button>
        )}
      </header>
      <main>
        {!loggedIn ? (
          <Login onLogin={() => setLoggedIn(true)} />
        ) : songId ? (
          <Player key={songId} songId={songId} />
        ) : (
          <Library />
        )}
      </main>
    </div>
  );
}
