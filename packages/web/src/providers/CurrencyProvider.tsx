import { createContext, useContext, useMemo, type ReactNode } from "react";
import { DEFAULT_DISPLAY_CURRENCY, type CurrencyCode } from "@lazaada/shared";
import { setApiCurrency } from "../lib/api";

/**
 * Every price on Lazaada is shown and charged in US dollars. The context stays so cache keys and the
 * API header keep one place to read the currency from, but there is nothing for a shopper to switch.
 * An old tab that still holds GHS or GBP in session storage is simply ignored.
 */
interface CurrencyState {
  currency: CurrencyCode;
}
const Ctx = createContext<CurrencyState | null>(null);

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const currency = DEFAULT_DISPLAY_CURRENCY;
  // Must be set before any child query runs.
  setApiCurrency(currency);
  try {
    sessionStorage.removeItem("currency");
  } catch {
    /* storage can be blocked; nothing to clean up then */
  }
  const value = useMemo(() => ({ currency }), [currency]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCurrency(): CurrencyState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCurrency outside CurrencyProvider");
  return v;
}
