import { Link } from "react-router";
import type { Money } from "@lazaada/shared";
import { useVouchers } from "../../lib/vouchers";
import { Section } from "../../components/ui/States";

/**
 * The shopper's own vouchers, one of which can go on this order. None is chosen for them: each works once, and they may
 * want to keep it for a bigger order. Whether it can really be used is the server's answer, shown as `problem`.
 */
export function VoucherPicker({ value, onChange, subtotal, problem }: { value: string; onChange: (id: string) => void; subtotal: Money; problem: string | null }) {
  const q = useVouchers();
  const mine = q.data?.items.filter((v) => v.state === "READY" || v.state === "HELD" || v.id === value) ?? [];
  const open = q.data?.items.filter((v) => v.state === "OPEN").length ?? 0;
  if (q.isError) return <Section className="p-3"><p className="t-body text-ink-600">Your vouchers could not be loaded. <button type="button" onClick={() => void q.refetch()} className="underline underline-offset-2">Try again</button></p></Section>;
  if (mine.length === 0 && open === 0) return null;
  const row = "flex items-start gap-2 rounded-card border p-3";
  return (
    <Section className="p-3" data-testid="voucher-picker">
      <h2 className="t-title mb-2">Voucher</h2>
      {mine.length > 0 ? (
        <div role="radiogroup" aria-label="Voucher" className="space-y-2">
          <label className={`${row} cursor-pointer ${value === "" ? "border-pink bg-pink-soft" : "border-hairline"}`}>
            <input type="radio" name="voucher" checked={value === ""} onChange={() => onChange("")} className="mt-1" />
            <span className="t-body">No voucher</span>
          </label>
          {mine.map((v) => {
            const small = subtotal.baseMinor < v.minOrder.baseMinor;
            return (
              <label key={v.id} className={`${row} ${value === v.id ? "border-pink bg-pink-soft" : "border-hairline"} ${small && value !== v.id ? "" : "cursor-pointer"}`}>
                <input type="radio" name="voucher" checked={value === v.id} disabled={small && value !== v.id} onChange={() => onChange(v.id)} className="mt-1" />
                <span className="t-body min-w-0">
                  <span className={`block font-semibold [overflow-wrap:anywhere] ${small ? "text-ink-600" : ""}`}>{v.discount.formatted} off · {v.name}</span>
                  <span className="t-meta block text-ink-600">{small ? `For ${v.minOrder.formatted} or more of items. Yours come to ${subtotal.formatted}.` : `On ${v.minOrder.formatted} or more of items. Works once.`}</span>
                </span>
              </label>
            );
          })}
        </div>
      ) : null}
      {problem ? <p role="alert" className="t-body mt-2 text-mall">{problem}</p> : null}
      {open > 0 ? <Link to="/vouchers" className="t-body mt-2 inline-block text-pink underline underline-offset-2">{open === 1 ? "1 voucher can be claimed" : `${open} vouchers can be claimed`}</Link> : null}
    </Section>
  );
}
