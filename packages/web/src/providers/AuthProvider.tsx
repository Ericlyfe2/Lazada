import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MePayload } from "@lazaada/shared";
import { api, setSignedIn } from "../lib/api";
import { authClient } from "../lib/auth";

interface AuthState {
  user: MePayload | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setUser: (u: MePayload) => void;
}
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [user, setUser] = useState<MePayload | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (localStorage.getItem("hasSession") !== "1") {
        if (alive) setReady(true);
        return;
      }
      setSignedIn(true);
      try {
        const me = await api<MePayload>("/me");
        if (alive) setUser(me);
      } catch {
        setSignedIn(false); // session ended: browse as a guest
      }
      if (alive) setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const start = useCallback(
    async (mode: "login" | "register", email: string, password: string) => {
      const auth = await authClient();
      const { error } =
        mode === "login"
          ? await auth.signIn.email({ email, password })
          : await auth.signUp.email({ email, password, name: email.split("@")[0] ?? email });
      if (error) throw new Error(error.message ?? "Sign-in failed.");
      setSignedIn(true);
      const me = await api<MePayload>("/auth/session", { method: "POST" }).catch((err: unknown) => {
        setSignedIn(false);
        throw err;
      });
      localStorage.setItem("hasSession", "1");
      setUser(me);
      window.dispatchEvent(new Event("lazaada:signin")); // CurrencyProvider switches the display to cedis
      await qc.invalidateQueries();
    },
    [qc],
  );

  const value = useMemo<AuthState>(
    () => ({
      user,
      ready,
      setUser,
      login: (e, p) => start("login", e, p),
      register: (e, p) => start("register", e, p),
      logout: async () => {
        await authClient().then((a) => a.signOut()).catch(() => undefined);
        setSignedIn(false);
        localStorage.removeItem("hasSession");
        setUser(null);
        await qc.invalidateQueries();
      },
    }),
    [user, ready, start, qc],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
