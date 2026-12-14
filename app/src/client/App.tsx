import { useEffect, useState } from "react";
import type { User } from "../shared/types.ts";
import { Account } from "./components/Account.tsx";
import { Header } from "./components/Header.tsx";
import { Library } from "./components/Library.tsx";
import { Login } from "./components/Login.tsx";
import { Player } from "./components/Player.tsx";
import { ToastProvider } from "./components/Toast.tsx";
import { Users } from "./components/Users.tsx";
import { useRoute } from "./hooks/useRoute.ts";
import { useWorkerStatus } from "./hooks/useWorkerStatus.ts";
import { api } from "./lib/api.ts";

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    api.me().then((r) => setUser(r.user), () => setUser(null));
    const onUnauthorized = () => setUser(null);
    addEventListener("karaoke:unauthorized", onUnauthorized);
    return () => removeEventListener("karaoke:unauthorized", onUnauthorized);
  }, []);

  if (user === undefined) return <div className="splash" />;

  return <ToastProvider>{user ? <Shell user={user} onLogout={() => setUser(null)} /> : <Login onLogin={setUser} />}</ToastProvider>;
}

function Shell({ user, onLogout }: { user: User; onLogout: () => void }) {
  const route = useRoute();
  const worker = useWorkerStatus();

  if (route.name === "player") return <Player key={route.id} songId={route.id} />;

  return (
    <div className="shell">
      <Header user={user} worker={worker} route={route} onLogout={onLogout} />
      <main className="page">
        {route.name === "users" && user.role === "admin" ? (
          <Users me={user} />
        ) : route.name === "account" ? (
          <Account user={user} />
        ) : (
          <Library user={user} worker={worker} />
        )}
      </main>
    </div>
  );
}
