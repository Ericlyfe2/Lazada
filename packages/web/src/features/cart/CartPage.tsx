import { MoreProducts } from "../../components/ui/MoreProducts";
import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useCart } from "../../lib/hooks";
import { CurrencySwitcher } from "../../components/ui/CurrencySwitcher";
import { HeroFx } from "../../components/ui/HeroFx";
import { Icon } from "../../components/ui/Icon";
import { QuantityStepper } from "../../components/ui/QuantityStepper";
import { EmptyState, ErrorCard, Section } from "../../components/ui/States";

export function CartPage() {
  const cart = useCart();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["cart"] });
  const setQty = useMutation({
    mutationFn: (v: { id: string; qty: number }) => api(`/cart/items/${v.id}`, { method: "PATCH", body: { qty: v.qty } }),
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: (id: string) => api(`/cart/items/${id}`, { method: "DELETE" }), onSuccess: refresh });
  const d = cart.data;

  return (
    <div className="pb-16">
      <header className="sticky top-0 z-30 flex items-center justify-between overflow-hidden px-3 py-3 md:top-14" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        <h1 className="t-display relative">Cart {d ? `(${d.itemCount})` : ""}</h1>
        <span className="relative"><CurrencySwitcher compact /></span>
      </header>
      {cart.isError ? <ErrorCard onRetry={() => void cart.refetch()} message="Couldn't load your cart." /> : null}
      {setQty.isError ? <p role="alert" className="t-body m-3 text-mall">{setQty.error.message}</p> : null}
      {cart.isPending ? (
        <div className="m-2 space-y-2" aria-hidden="true"><div className="skeleton h-28 rounded-card" /><div className="skeleton h-28 rounded-card" /></div>
      ) : null}
      {d && d.groups.length === 0 ? <EmptyState title="Your cart is empty." action={{ label: "Start shopping", to: "/" }} /> : null}
      {d?.groups.map((g) => (
        <Section key={g.seller.id} className="mt-2 p-3">
          <h2 className="t-body mb-2 font-semibold">
            {g.seller.isMall ? <span className="t-badge mr-1 rounded-badge bg-mall px-1 py-0.5 text-white">LazMall</span> : null}{g.seller.name}
          </h2>
          <ul className="space-y-3">
            {g.items.map((i) => (
              <li key={i.id} className="flex gap-3">
                <img src={i.imageUrl ?? ""} alt="" className="h-20 w-20 rounded-card object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="t-body line-clamp-2">{i.title}</p>
                  <p className="t-meta text-ink-600">{i.variantName}</p>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="t-price text-pink" data-testid="line-total">{i.lineTotal.formatted}</span>
                    <QuantityStepper qty={i.qty} busy={setQty.isPending} onChange={(qty) => setQty.mutate({ id: i.id, qty })} />
                  </div>
                </div>
                <button type="button" aria-label={`Remove ${i.title}`} onClick={() => remove.mutate(i.id)} className="self-start text-ink-400">
                  <Icon name="close" size={18} />
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ))}
      {d && d.groups.length > 0 ? (
        <>
          <Section className="mt-2 flex gap-2 p-3">
            <input disabled aria-label="Voucher code" placeholder="Voucher codes coming soon" className="t-body flex-1 rounded-pill border border-hairline bg-surface-alt px-3 py-2" />
            <button type="button" disabled className="rounded-pill bg-hairline px-4 text-ink-400">Apply</button>
          </Section>
          <div className="fixed bottom-14 left-1/2 z-30 flex w-full max-w-[430px] -translate-x-1/2 items-center justify-between border-t border-hairline bg-surface p-3 md:bottom-0">
            <div><p className="t-meta text-ink-600">Subtotal</p><p className="t-price text-pink" data-testid="cart-subtotal">{d.subtotal.formatted}</p></div>
            <Link to="/checkout" className="rounded-pill bg-pink px-8 py-2.5 t-body font-semibold text-white">Checkout</Link>
          </div>
        </>
      ) : null}
      <MoreProducts title="Add more to your cart" />
    </div>
  );
}
