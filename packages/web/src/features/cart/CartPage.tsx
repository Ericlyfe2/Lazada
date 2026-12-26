import { useEffect, useRef } from "react";
import { MoreProducts } from "../../components/ui/MoreProducts";
import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CartAvailability, CartLine, CartPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useCart } from "../../lib/hooks";
import { HeroFx } from "../../components/ui/HeroFx";
import { Icon } from "../../components/ui/Icon";
import { QuantityStepper } from "../../components/ui/QuantityStepper";
import { EmptyState, ErrorCard, Section } from "../../components/ui/States";
import { useToast } from "../../components/ui/Toast";

/** What the shopper is told about a line, and whether it stops checkout. The server decides which applies. */
const NOTICE: Record<CartAvailability, { text: (l: CartLine) => string | null; blocks: boolean }> = {
  OK: { text: () => null, blocks: false },
  LOW: { text: (l) => `Only ${l.stock} left`, blocks: false },
  INSUFFICIENT: { text: (l) => `Only ${l.stock} available. Lower the quantity to continue.`, blocks: true },
  OUT_OF_STOCK: { text: () => "Out of stock. Remove it or choose another option.", blocks: true },
  UNAVAILABLE: { text: () => "No longer on sale. Remove it to continue.", blocks: true },
};

export function CartPage() {
  const cart = useCart();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useRef<HTMLDialogElement>(null);
  const failed = (e: Error) => {
    toast(e.message, "error");
    void qc.invalidateQueries({ queryKey: ["cart"] });
  };
  const acceptPrices = useMutation({
    mutationFn: () => api("/cart/accept-prices", { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["cart"] }),
    onError: failed,
  });
  const patch = useMutation({
    mutationFn: (v: { id: string; qty?: number; variantId?: string }) => api<CartPayload>(`/cart/items/${v.id}`, { method: "PATCH", body: { qty: v.qty, variantId: v.variantId } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cart"] }),
    onError: failed,
  });
  const remove = useMutation({ mutationFn: (id: string) => api(`/cart/items/${id}`, { method: "DELETE" }), onSuccess: () => void qc.invalidateQueries({ queryKey: ["cart"] }), onError: failed });
  const clear = useMutation({
    mutationFn: () => api<CartPayload>("/cart", { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cart"] });
      confirm.current?.close();
      toast("Your cart is empty.", "info");
    },
    onError: failed,
  });
  const d = cart.data;
  const busy = patch.isPending || remove.isPending || clear.isPending;
  const blocked = d?.blockedCount ?? 0;
  const standard = d?.shippingOptions.find((o) => o.method === "standard");

  // Escape and the backdrop close the native dialog; nothing else to wire.
  useEffect(() => () => confirm.current?.close(), []);

  return (
    <div className="pb-32 lg:mx-auto lg:max-w-4xl">
      <header className="sticky top-[var(--page-top)] z-30 flex items-center justify-between overflow-hidden px-3 py-3" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        <h1 className="t-display relative">Cart {d ? `(${d.itemCount})` : ""}</h1>
        <Link to="/support" className="relative t-meta font-semibold underline" data-testid="help-link">Need help?</Link>
      </header>
      {cart.isError ? <ErrorCard onRetry={() => void cart.refetch()} message="Couldn't load your cart." /> : null}
      {cart.isPending ? (
        <div className="m-2 space-y-2" aria-hidden="true"><div className="skeleton h-28 rounded-card" /><div className="skeleton h-28 rounded-card" /></div>
      ) : null}
      {d && d.groups.length === 0 ? <EmptyState title="Your cart is waiting for something special." action={{ label: "Start shopping", to: "/" }} /> : null}

      {d && d.groups.length > 0 ? (
        <div className="flex items-center justify-between px-3 pt-2">
          <Link to="/" className="t-meta text-pink underline underline-offset-2">Continue shopping</Link>
          <button type="button" onClick={() => confirm.current?.showModal()} disabled={busy} className="t-meta text-ink-600 underline underline-offset-2 disabled:opacity-60">Remove all</button>
        </div>
      ) : null}

      {d?.groups.some((g) => g.items.some((i) => i.previousUnitPrice)) ? (
        <div role="alert" className="mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-card border border-hairline bg-surface p-3">
          <p className="t-body">Some prices changed since you added these items. The totals below use the new prices.</p>
          <button type="button" disabled={acceptPrices.isPending} onClick={() => acceptPrices.mutate()} className="rounded-pill bg-pink px-4 py-1.5 t-body font-semibold text-white">OK, keep them</button>
        </div>
      ) : null}

      {d?.groups.map((g) => (
        <Section key={g.seller.id} className="mt-2 p-3">
          <h2 className="t-body mb-2 font-semibold">
            {g.seller.isMall ? <span className="t-badge mr-1 rounded-badge bg-mall px-1 py-0.5 text-white">LazMall</span> : null}{g.seller.name}
          </h2>
          <ul className="space-y-4">
            {g.items.map((i) => {
              const notice = NOTICE[i.availability];
              const message = notice.text(i);
              return (
                <li key={i.id} className="flex gap-3" data-testid="cart-line" data-availability={i.availability}>
                  <img src={i.imageUrl ?? undefined} alt="" className={`h-20 w-20 rounded-card object-cover ${notice.blocks ? "opacity-50" : ""}`} />
                  <div className="min-w-0 flex-1">
                    <p className="t-body line-clamp-2">{i.title}</p>
                    {i.variants.length > 1 ? (
                      <label className="t-meta mt-0.5 flex items-center gap-1 text-ink-600">
                        <span className="sr-only">Option for {i.title}</span>
                        <select
                          value={i.variantId}
                          disabled={busy}
                          onChange={(e) => patch.mutate({ id: i.id, variantId: e.target.value })}
                          className="rounded-badge border border-hairline bg-surface px-2 py-1 t-meta"
                        >
                          {i.variants.map((v) => (
                            <option key={v.id} value={v.id} disabled={v.stock <= 0 && v.id !== i.variantId}>
                              {v.name}{v.stock <= 0 ? " (out of stock)" : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <p className="t-meta text-ink-600">{i.variantName}</p>
                    )}
                    <p className="t-meta text-ink-600">{i.unitPrice.formatted} each</p>
                    {i.previousUnitPrice ? <p role="status" className="t-meta text-accent-orange">Price changed from {i.previousUnitPrice.formatted}</p> : null}
                    {message ? <p role={notice.blocks ? "alert" : undefined} className={`t-meta mt-0.5 ${notice.blocks ? "font-semibold text-mall" : "text-accent-orange"}`}>{message}</p> : null}
                    <div className="mt-1 flex items-center justify-between">
                      <span className="t-price text-pink" data-testid="line-total">{i.lineTotal.formatted}</span>
                      <QuantityStepper qty={i.qty} max={Math.max(i.stock, 1)} busy={busy} onChange={(qty) => patch.mutate({ id: i.id, qty })} />
                    </div>
                  </div>
                  <button type="button" aria-label={`Remove ${i.title}`} disabled={busy} onClick={() => remove.mutate(i.id)} className="flex h-9 w-9 items-center justify-center self-start text-ink-400 disabled:opacity-60">
                    <Icon name="close" size={18} />
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      ))}

      {d && d.groups.length > 0 ? (
        <>
          <Section className="mt-2 p-3">
            <dl className="t-body space-y-1">
              <div className="flex justify-between"><dt className="text-ink-600">Items</dt><dd>{d.itemCount}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-600">Subtotal</dt><dd>{d.subtotal.formatted}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-600">Delivery</dt><dd>{standard ? (standard.shipping.baseMinor === 0 ? "Free" : `from ${standard.shipping.formatted}`) : "At checkout"}</dd></div>
              {standard ? <div className="flex justify-between"><dt className="text-ink-600">Service fee</dt><dd>{standard.tax.formatted}</dd></div> : null}
              {standard ? <div className="flex justify-between font-semibold"><dt>Estimated total</dt><dd data-testid="cart-estimate">{standard.total.formatted}</dd></div> : null}
            </dl>
            <p className="t-meta mt-2 text-ink-600">Delivery and a voucher are chosen at checkout. <Link to="/vouchers" className="underline underline-offset-2">See vouchers</Link></p>
          </Section>
          <div className="fixed bottom-14 left-1/2 z-30 w-full max-w-[430px] -translate-x-1/2 border-t border-hairline bg-surface p-3 md:bottom-0 lg:max-w-4xl lg:px-6">
            {blocked > 0 ? <p role="alert" className="t-meta mb-2 text-mall max-md:pr-14">{blocked === 1 ? "One item can't be bought as it is." : `${blocked} items can't be bought as they are.`} Fix {blocked === 1 ? "it" : "them"} to check out.</p> : null}
            <div className="flex items-center justify-between">
              <div><p className="t-meta text-ink-600">Subtotal</p><p className="t-price text-pink" data-testid="cart-subtotal">{d.subtotal.formatted}</p></div>
              {blocked > 0 || busy ? (
                <button type="button" disabled className="rounded-pill bg-hairline px-8 py-2.5 t-body font-semibold text-ink-400">Checkout</button>
              ) : (
                <Link to="/checkout" className="rounded-pill bg-pink px-8 py-2.5 t-body font-semibold text-white">Checkout</Link>
              )}
            </div>
          </div>
        </>
      ) : null}

      <dialog ref={confirm} aria-labelledby="clear-title" className="m-auto w-[min(90vw,22rem)] rounded-card p-4 backdrop:bg-black/40">
        <h2 id="clear-title" className="t-title">Remove everything from your cart?</h2>
        <p className="t-body mt-1 text-ink-600">All {d?.itemCount ?? 0} items will be taken out. This can't be undone.</p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={() => confirm.current?.close()} className="rounded-pill border border-hairline px-4 py-2 t-body">Keep my cart</button>
          <button type="button" disabled={clear.isPending} onClick={() => clear.mutate()} className="rounded-pill bg-pink px-4 py-2 t-body font-semibold text-white disabled:opacity-60">
            {clear.isPending ? "Removing…" : "Remove all"}
          </button>
        </div>
      </dialog>

      <MoreProducts exclude={d?.groups.flatMap((g) => g.items.map((i) => i.productId)) ?? []} />
    </div>
  );
}
