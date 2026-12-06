import { useQuery } from "@tanstack/react-query";
import { CURRENCY_CODES, SYMBOL } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useCurrency } from "../../providers/CurrencyProvider";

interface FxRates {
  fetchedAt: string | null;
  stale: boolean;
}

export function CurrencySwitcher({ compact = false }: { compact?: boolean }) {
  const { currency, setCurrency } = useCurrency();
  const fx = useQuery({ queryKey: ["fx", currency], queryFn: () => api<FxRates>("/fx/rates") });
  return (
    <div className="flex flex-col items-end gap-0.5">
      <div role="group" aria-label="Currency" className="inline-flex overflow-hidden rounded-pill border border-hairline bg-surface">
        {CURRENCY_CODES.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={currency === c}
            title={SYMBOL[c]}
            onClick={() => setCurrency(c)}
            className={`${compact ? "px-2 py-0.5" : "px-3 py-1"} t-meta font-semibold ${currency === c ? "bg-pink text-white" : "text-ink-600"}`}
          >
            {c}
          </button>
        ))}
      </div>
      {fx.data?.stale ? (
        <span className="t-meta text-ink-400" role="status">Rates last updated {fx.data.fetchedAt ? new Date(fx.data.fetchedAt).toLocaleDateString() : "a while ago"}</span>
      ) : null}
    </div>
  );
}
