import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MePayload } from "@lazaada/shared";
import { api, refreshSession, setAccessToken } from "../lib/api";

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
      if (await refreshSession()) {
        try {
          const me = await api<MePayload>("/me");
          if (alive) setUser(me);
        } catch {
          /* guest */
        }
      }
      if (alive) setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const start = useCallback(
    async (path: string, email: string, password: string) => {
      const r = await api<{ accessToken: string; user: MePayload }>(path, { method: "POST", body: { email, password } });
      setAccessToken(r.accessToken);
      localStorage.setItem("hasSession", "1");
      setUser(r.user);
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
      login: (e, p) => start("/auth/login", e, p),
      register: (e, p) => start("/auth/register", e, p),
      logout: async () => {
        await api("/auth/logout", { method: "POST" }).catch(() => undefined);
        setAccessToken(null);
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
