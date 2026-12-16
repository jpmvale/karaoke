import { useEffect, useState } from "react";
import type { User } from "../shared/types.ts";
import { Account } from "./components/Account.tsx";
import { AdminPanel } from "./components/AdminPanel.tsx";
import { Header } from "./components/Header.tsx";
import { Invite } from "./components/Invite.tsx";
import { Library } from "./components/Library.tsx";
import { Login } from "./components/Login.tsx";
import { Party } from "./components/Party.tsx";
import { Player } from "./components/Player.tsx";
import { RemoteControl } from "./components/RemoteControl.tsx";
import { ToastProvider, useToast } from "./components/Toast.tsx";
import { TvMode } from "./components/TvMode.tsx";
import { Users } from "./components/Users.tsx";
import { Wishes } from "./components/Wishes.tsx";
import { useRoute } from "./hooks/useRoute.ts";
import { useSongNotifications } from "./hooks/useSongNotifications.ts";
import { useWorkerStatus } from "./hooks/useWorkerStatus.ts";
import { api } from "./lib/api.ts";

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const route = useRoute();

  // O site é aberto: sem conta, /api/me devolve um visitante.
  const reload = () => void api.me().then((r) => setUser(r.user), () => setUser(null));

  useEffect(() => {
    const load = reload;
    load();
    const onUnauthorized = load;
    addEventListener("karaoke:unauthorized", onUnauthorized);
    addEventListener("karaoke:must-change-password", load);
    return () => {
      removeEventListener("karaoke:unauthorized", onUnauthorized);
      removeEventListener("karaoke:must-change-password", load);
    };
  }, []);

  if (user === undefined) return <div className="splash" />;

  const signedIn = !!user && !user.guest;
  const loggedIn = (u: User) => {
    setUser(u);
    location.hash = "#/";
  };

  let content;
  if (route.name === "invite" && !signedIn) content = <Invite token={route.token} onJoined={loggedIn} />;
  else if (route.name === "login" && !signedIn) content = <Login onLogin={loggedIn} />;
  else if (!user) content = <Login onLogin={loggedIn} />;
  else if (user.must_change_password) content = <Account user={user} forced onChanged={setUser} onLogout={reload} />;
  else content = <Shell user={user} onLogout={reload} />;
  return <ToastProvider>{content}</ToastProvider>;
}

function Shell({ user, onLogout }: { user: User; onLogout: () => void }) {
  const route = useRoute();
  const worker = useWorkerStatus();
  const toast = useToast();
  useSongNotifications(user, toast);

  if (route.name === "player") return <Player key={`${route.id}-${route.party ?? ""}`} songId={route.id} partyEntryId={route.party} user={user} />;
  if (route.name === "tv") return <TvMode user={user} />;

  const isAdmin = user.role === "admin";
  return (
    <div className="shell">
      <Header user={user} worker={worker} route={route} onLogout={onLogout} />
      <main className="page">
        {route.name === "users" && isAdmin ? (
          <Users me={user} />
        ) : route.name === "admin" && isAdmin ? (
          <AdminPanel />
        ) : route.name === "account" && !user.guest ? (
          <Account user={user} />
        ) : route.name === "party" ? (
          <Party user={user} />
        ) : route.name === "wishes" ? (
          <Wishes user={user} />
        ) : route.name === "remote" ? (
          <RemoteControl code={route.code} />
        ) : (
          <Library user={user} worker={worker} />
        )}
      </main>
    </div>
  );
}
