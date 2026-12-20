import { useQuery } from "@tanstack/react-query";
import { DISPLAY_CURRENCIES, SYMBOL } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useCurrency } from "../../providers/CurrencyProvider";

export function CurrencySwitcher() {
  const { currency, setCurrency } = useCurrency();
  return (
    <div role="group" aria-label="Currency" className="inline-flex shrink-0 overflow-hidden rounded-pill border border-hairline bg-surface">
      {DISPLAY_CURRENCIES.map((c) => (
        <button
          key={c}
          type="button"
          aria-pressed={currency === c}
          title={`Show prices in ${SYMBOL[c]}`}
          onClick={() => setCurrency(c)}
          className={`px-2 py-1 t-meta font-semibold ${currency === c ? "bg-pink text-white" : "text-ink-600"}`}
        >
          {c}
        </button>
      ))}
    </div>
  );
}

/** Says plainly what a converted price is: shown in cedis, charged in dollars. */
export function CurrencyNote() {
  const { currency } = useCurrency();
  const fx = useQuery({ queryKey: ["fx", currency], queryFn: () => api<{ fetchedAt: string | null; stale: boolean }>("/fx/rates"), enabled: currency !== "USD" });
  if (currency === "USD") return null;
  return (
    <p role="note" className="bg-surface px-3 py-1 text-center t-meta text-ink-600">
      Cedi prices are converted from US dollars. You are charged in US dollars.
      {fx.data?.stale ? ` Rate last updated ${fx.data.fetchedAt ? new Date(fx.data.fetchedAt).toLocaleDateString() : "some time ago"}.` : ""}
    </p>
  );
}
