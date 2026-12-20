import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { DEFAULT_DISPLAY_CURRENCY, DISPLAY_CURRENCIES, type CurrencyCode, type MePayload } from "@lazaada/shared";
import { api, setApiCurrency } from "../lib/api";
import { useAuth } from "./AuthProvider";

const STORAGE_KEY = "currency";
const offered = (v: string | null | undefined): CurrencyCode | null => DISPLAY_CURRENCIES.find((c) => c === v?.toUpperCase()) ?? null;

/** Every new visit opens in US dollars. A `?currency=` link or a switch lasts for this browser tab, signing in included. */
function initial(): CurrencyCode {
  const fromQuery = offered(new URLSearchParams(window.location.search).get("currency"));
  try {
    if (fromQuery) sessionStorage.setItem(STORAGE_KEY, fromQuery);
    return fromQuery ?? offered(sessionStorage.getItem(STORAGE_KEY)) ?? DEFAULT_DISPLAY_CURRENCY;
  } catch {
    return fromQuery ?? DEFAULT_DISPLAY_CURRENCY; // storage can be blocked
  }
}

interface CurrencyState {
  currency: CurrencyCode;
  setCurrency: (c: CurrencyCode) => void;
}
const Ctx = createContext<CurrencyState | null>(null);

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [currency, setState] = useState<CurrencyCode>(initial);
  // Must be set before any child query runs.
  setApiCurrency(currency);

  const setCurrency = useCallback(
    (c: CurrencyCode) => {
      if (c === currency) return;
      setApiCurrency(c);
      try { sessionStorage.setItem(STORAGE_KEY, c); } catch { /* the choice then lasts until the page is reloaded */ }
      setState(c);
      if (user) void api<MePayload>("/me/preferences", { method: "PATCH", body: { displayCurrency: c } }).catch(() => undefined);
      // every price on screen was converted by the server, so ask again
      void qc.invalidateQueries();
    },
    [currency, qc, user],
  );

  const value = useMemo(() => ({ currency, setCurrency }), [currency, setCurrency]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCurrency(): CurrencyState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCurrency outside CurrencyProvider");
  return v;
}
