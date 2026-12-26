import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
  /** What the server offers (its SUPPORTED_CURRENCIES); one entry means there is nothing to switch. */
  available: readonly CurrencyCode[];
  setCurrency: (c: CurrencyCode) => void;
}
const Ctx = createContext<CurrencyState | null>(null);

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [chosen, setState] = useState<CurrencyCode>(initial);
  const list = useQuery({
    queryKey: ["currencies"],
    queryFn: () => api<{ currencies: { code: string }[] }>("/currencies"),
    staleTime: Infinity,
  });
  // Until the server answers, keep the tab's choice and offer no switch (the server shows dollars for a
  // currency it does not offer anyway); once it answers, a choice it does not offer falls back to dollars.
  const available = useMemo(
    () => (list.data ? DISPLAY_CURRENCIES.filter((c) => list.data.currencies.some((x) => x.code === c)) : [chosen]),
    [list.data, chosen],
  );
  const currency = available.includes(chosen) ? chosen : DEFAULT_DISPLAY_CURRENCY;
  // Must be set before any child query runs.
  setApiCurrency(currency);
  useEffect(() => {
    if (currency === chosen) return;
    // the tab asked for a currency the server stopped offering: forget it, the prices are fetched again in dollars below
    try { sessionStorage.setItem(STORAGE_KEY, currency); } catch { /* storage can be blocked */ }
    setState(currency);
  }, [currency, chosen]);

  // Every price on screen was converted by the server, so ask again. Only once the page has moved to the new currency: any
  // sooner, a list still filed under the old one is fetched in the new one, and switching back shows those prices as its own.
  const shown = useRef(currency);
  useEffect(() => {
    if (shown.current === currency) return;
    shown.current = currency;
    void qc.invalidateQueries();
  }, [currency, qc]);

  const setCurrency = useCallback(
    (c: CurrencyCode) => {
      if (c === currency || !available.includes(c)) return;
      try { sessionStorage.setItem(STORAGE_KEY, c); } catch { /* the choice then lasts until the page is reloaded */ }
      setState(c);
      if (user) void api<MePayload>("/me/preferences", { method: "PATCH", body: { displayCurrency: c } }).catch(() => undefined);
    },
    [currency, available, user],
  );

  const value = useMemo(() => ({ currency, available, setCurrency }), [currency, available, setCurrency]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCurrency(): CurrencyState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCurrency outside CurrencyProvider");
  return v;
}
