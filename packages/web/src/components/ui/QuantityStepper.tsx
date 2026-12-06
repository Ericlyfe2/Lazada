import { Icon } from "./Icon";

export function QuantityStepper({ qty, onChange, busy }: { qty: number; onChange: (q: number) => void; busy?: boolean }) {
  return (
    <div className="inline-flex items-center rounded-badge border border-hairline" role="group" aria-label="Quantity">
      <button type="button" aria-label="Decrease quantity" disabled={qty <= 1 || busy} onClick={() => onChange(qty - 1)} className="flex h-7 w-7 items-center justify-center disabled:text-ink-400">
        <Icon name="minus" size={14} />
      </button>
      <span className="min-w-8 text-center t-body" aria-live="polite">{qty}</span>
      <button type="button" aria-label="Increase quantity" disabled={qty >= 99 || busy} onClick={() => onChange(qty + 1)} className="flex h-7 w-7 items-center justify-center disabled:text-ink-400">
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
}
