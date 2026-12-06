import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isCurrencyCode, type CurrencyCode, type MePayload } from "@lazaada/shared";
import { api, setApiCurrency } from "../lib/api";
import { useAuth } from "./AuthProvider";

const STORAGE_KEY = "currency";

/** Every new visit opens in Ghana cedis. A `?currency=` link or a switch lasts only for this browser tab session. */
function initial(): CurrencyCode {
  const fromQuery = new URLSearchParams(window.location.search).get("currency")?.toUpperCase();
  if (isCurrencyCode(fromQuery)) {
    sessionStorage.setItem(STORAGE_KEY, fromQuery);
    return fromQuery;
  }
  const stored = sessionStorage.getItem(STORAGE_KEY);
  return isCurrencyCode(stored) ? stored : "GHS";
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
      sessionStorage.setItem(STORAGE_KEY, c);
      setCurrencyState(c);
      if (user) void api<MePayload>("/me/preferences", { method: "PATCH", body: { displayCurrency: c } }).then(setUser).catch(() => undefined);
      void qc.invalidateQueries();
    },
    [currency, qc, user, setUser],
  );

  // Every sign-in or registration puts the display back on cedis (the server also resets the saved preference).
  useEffect(() => {
    const onSignIn = () => setCurrency("GHS");
    window.addEventListener("lazaada:signin", onSignIn);
    return () => window.removeEventListener("lazaada:signin", onSignIn);
  }, [setCurrency]);

  const value = useMemo(() => ({ currency, setCurrency }), [currency, setCurrency]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCurrency(): CurrencyState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCurrency outside CurrencyProvider");
  return v;
}
