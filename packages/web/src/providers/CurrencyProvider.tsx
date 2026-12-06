import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isCurrencyCode, type CurrencyCode, type MePayload } from "@lazaada/shared";
import { api, setApiCurrency } from "../lib/api";
import { useAuth } from "./AuthProvider";

const STORAGE_KEY = "currency";

/** Resolution: ?currency= -> (signed-in preference, applied in effect) -> localStorage -> geo guess -> GHS */
function initial(): CurrencyCode {
  const fromQuery = new URLSearchParams(window.location.search).get("currency")?.toUpperCase();
  if (isCurrencyCode(fromQuery)) return fromQuery;
  const stored = localStorage.getItem(STORAGE_KEY);
  if (isCurrencyCode(stored)) return stored;
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz === "Africa/Accra") return "GHS";
    if (tz === "Europe/London") return "GBP";
    return "USD";
  } catch {
    return "GHS";
  }
}

interface CurrencyState {
  currency: CurrencyCode;
  setCurrency: (c: CurrencyCode) => void;
}
const Ctx = createContext<CurrencyState | null>(null);

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { user, setUser } = useAuth();
  const [currency, setCurrencyState] = useState<CurrencyCode>(initial);
  // Must be set before any child query runs.
  setApiCurrency(currency);

  const setCurrency = useCallback(
    (c: CurrencyCode) => {
      if (c === currency) return;
      setApiCurrency(c);
      localStorage.setItem(STORAGE_KEY, c);
      setCurrencyState(c);
      if (user) void api<MePayload>("/me/preferences", { method: "PATCH", body: { displayCurrency: c } }).then(setUser).catch(() => undefined);
      void qc.invalidateQueries();
    },
    [currency, qc, user, setUser],
  );

  // A signed-in user's saved preference wins over localStorage, unless ?currency= is present.
  useEffect(() => {
    if (!user || new URLSearchParams(window.location.search).has("currency")) return;
    setCurrencyState((cur) => {
      if (cur === user.displayCurrency) return cur;
      localStorage.setItem(STORAGE_KEY, user.displayCurrency);
      setApiCurrency(user.displayCurrency);
      return user.displayCurrency;
    });
  }, [user?.id]);

  const value = useMemo(() => ({ currency, setCurrency }), [currency, setCurrency]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCurrency(): CurrencyState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCurrency outside CurrencyProvider");
  return v;
}
