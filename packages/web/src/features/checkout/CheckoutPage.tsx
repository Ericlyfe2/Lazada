import { useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { OrderPayload, ShippingMethod } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useCart } from "../../lib/hooks";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { HeroFx } from "../../components/ui/HeroFx";
import { CurrencySwitcher } from "../../components/ui/CurrencySwitcher";
import { EmptyState, ErrorCard, Section } from "../../components/ui/States";

const field = "t-body w-full rounded-badge border border-hairline px-3 py-2";
const FIELDS = [
  ["name", "Full name"], ["phone", "Phone number"], ["line1", "Street address"], ["city", "City"], ["region", "Region"],
] as const;

export function CheckoutPage() {
  const { user, ready } = useAuth();
  const { currency } = useCurrency();
  const cart = useCart();
  const qc = useQueryClient();
  const [method, setMethod] = useState<ShippingMethod>("standard");
  const [payment, setPayment] = useState("momo");
  const [addr, setAddr] = useState({ name: "", phone: "", line1: "", city: "", region: "" });
  const place = useMutation({
    mutationFn: () => api<OrderPayload>("/orders", { method: "POST", body: { address: addr, shippingMethod: method, paymentMethod: payment } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cart"] }),
    onError: () => void qc.invalidateQueries({ queryKey: ["cart"] }),
  });

  if (ready && !user) return <Navigate to="/login?next=/checkout" replace />;
  if (place.data) {
    return (
      <div className="p-4 text-center">
        <h1 className="t-display text-accent-green">Order placed!</h1>
        <p className="t-body mt-2" data-testid="settlement-note">{place.data.settlementNote}</p>
        <Link to="/orders" className="mt-4 inline-block rounded-pill bg-pink px-6 py-2.5 font-semibold text-white">View my orders</Link>
      </div>
    );
  }
  const d = cart.data;
  const opt = d?.shippingOptions.find((o) => o.method === method);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    place.mutate();
  };

  return (
    <form onSubmit={submit} className="pb-24">
      <header className="sticky top-0 z-30 flex items-center justify-between overflow-hidden px-3 py-3 md:top-14" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        <h1 className="t-display relative">Checkout</h1><span className="relative"><CurrencySwitcher compact /></span>
      </header>
      {cart.isError ? <ErrorCard onRetry={() => void cart.refetch()} /> : null}
      {d && d.groups.length === 0 ? <EmptyState title="Your cart is empty." action={{ label: "Start shopping", to: "/" }} /> : null}
      {d && d.groups.length > 0 && opt ? (
        <>
          <Section className="mt-2 space-y-2 p-3">
            <h2 className="t-title">Delivery address</h2>
            {FIELDS.map(([k, label]) => (
              <input key={k} required value={addr[k]} onChange={(e) => setAddr({ ...addr, [k]: e.target.value })} aria-label={label} placeholder={label} className={field} />
            ))}
          </Section>
          <Section className="p-3">
            <h2 className="t-title mb-2">Shipping</h2>
            <div role="radiogroup" aria-label="Shipping method" className="space-y-2">
              {d.shippingOptions.map((o) => (
                <label key={o.method} className="t-body flex items-center justify-between rounded-card border border-hairline p-2">
                  <span className="flex items-center gap-2">
                    <input type="radio" name="ship" checked={method === o.method} onChange={() => setMethod(o.method)} />{o.label}
                  </span>
                  <span className="font-semibold">{o.shipping.baseMinor === 0 ? "Free" : o.shipping.formatted}</span>
                </label>
              ))}
            </div>
          </Section>
          <Section className="p-3">
            <h2 className="t-title mb-2">Payment</h2>
            <div role="radiogroup" aria-label="Payment method" className="space-y-2">
              {[["momo", "Mobile Money (pay on delivery)"], ["cod", "Cash on delivery"]].map(([v, l]) => (
                <label key={v} className="t-body flex items-center gap-2 rounded-card border border-hairline p-2">
                  <input type="radio" name="pay" checked={payment === v} onChange={() => setPayment(v ?? "")} />{l}
                </label>
              ))}
            </div>
            <p className="t-meta mt-1 text-ink-400">Online payment capture is not live yet.</p>
          </Section>
          <Section className="space-y-1 p-3">
            <h2 className="t-title mb-1">Order summary</h2>
            <div className="t-body flex justify-between"><span>Items ({d.itemCount})</span><span>{d.subtotal.formatted}</span></div>
            <div className="t-body flex justify-between"><span>Shipping</span><span>{opt.shipping.baseMinor === 0 ? "Free" : opt.shipping.formatted}</span></div>
            <div className="t-price flex justify-between border-t border-hairline pt-2">
              <span>Total</span><span className="text-pink" data-testid="checkout-total">{opt.total.formatted}</span>
            </div>
            <p className="t-meta text-ink-600" data-testid="settlement-line">
              {currency === "GHS" ? "You will be charged in GH₵." : `Charged as ${opt.chargedGhs.formatted} at today's rate.`}
            </p>
          </Section>
          {place.isError ? <p role="alert" className="t-body m-3 text-mall">{place.error.message}</p> : null}
          <div className="fixed bottom-14 left-1/2 z-30 flex w-full max-w-[430px] -translate-x-1/2 items-center justify-between border-t border-hairline bg-surface p-3 md:bottom-0">
            <span className="t-price text-pink">{opt.total.formatted}</span>
            <button type="submit" disabled={place.isPending} className="rounded-pill bg-pink px-8 py-2.5 t-body font-semibold text-white disabled:opacity-60">
              {place.isPending ? "Placing…" : "Place Order"}
            </button>
          </div>
        </>
      ) : null}
    </form>
  );
}
