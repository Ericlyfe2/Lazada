import { Icon } from "./Icon";

export function QuantityStepper({ qty, onChange, busy, max = 99 }: { qty: number; onChange: (q: number) => void; busy?: boolean; max?: number }) {
  return (
    <div className="inline-flex items-center rounded-badge border border-hairline" role="group" aria-label="Quantity">
      <button type="button" aria-label="Decrease quantity" disabled={qty <= 1 || busy} onClick={() => onChange(qty - 1)} className="flex h-9 w-9 items-center justify-center disabled:text-ink-400">
        <Icon name="minus" size={14} />
      </button>
      <span className="min-w-8 text-center t-body" aria-live="polite">{qty}</span>
      <button type="button" aria-label="Increase quantity" disabled={qty >= Math.min(99, max) || busy} onClick={() => onChange(qty + 1)} className="flex h-9 w-9 items-center justify-center disabled:text-ink-400">
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
}
