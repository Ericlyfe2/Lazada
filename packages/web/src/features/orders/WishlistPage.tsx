import { useState } from "react";
import { Link } from "react-router";
import type { WishlistItemDto } from "@lazaada/shared";
import { useAddToCart } from "../../lib/hooks";
import { noPhoto } from "../../lib/imageFallback";
import { useWishlist, useWishlistItems } from "../../lib/mine";
import { HeroFx } from "../../components/ui/HeroFx";
import { MoreProducts } from "../../components/ui/MoreProducts";
import { PriceTag } from "../../components/ui/PriceTag";
import { EmptyState, ErrorCard } from "../../components/ui/States";
import { useToast } from "../../components/ui/Toast";

/** What this customer saved, as a list of their own: the shop's suggestions below it are a grid, so the two never look alike. */
export function WishlistPage() {
  const q = useWishlistItems();
  const { ids } = useWishlist();
  // a product unsaved anywhere on this page leaves at once, before the list comes back from the server
  const items = (q.data?.items ?? []).filter((p) => !ids || ids.includes(p.id));
  return (
    <div>
      <header className="relative overflow-hidden px-3 py-3" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        <h1 className="t-display relative">My Wishlist {q.data ? <span className="t-body text-ink-600">{items.length} saved</span> : null}</h1>
      </header>
      {q.isError && !q.data ? <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load your wishlist." /> : null}
      {q.isPending ? <div className="space-y-2 p-2" aria-hidden="true"><div className="skeleton h-28 rounded-card" /><div className="skeleton h-28 rounded-card" /></div> : null}
      {q.data && items.length === 0 ? <EmptyState title="You haven't saved any products yet." body="Tap the heart on a product to keep it here." action={{ label: "Browse products", to: "/search" }} /> : null}
      {items.length > 0 ? <ul className="grid gap-2 p-2 lg:grid-cols-2" aria-label="Saved products">{items.map((p) => <Saved key={p.id} item={p} />)}</ul> : null}
      <MoreProducts exclude={ids ?? []} />
    </div>
  );
}

const STATE = { OK: null, OUT_OF_STOCK: "Out of stock right now", UNAVAILABLE: "No longer sold" } as const;

function Saved({ item }: { item: WishlistItemDto }) {
  const { change } = useWishlist();
  const add = useAddToCart();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      toast(done, "success");
    } catch (e) {
      toast(e instanceof Error ? e.message : "That did not work. Try again.", "error");
    } finally {
      setBusy(false);
    }
  };
  const remove = () => change.mutateAsync({ id: item.id, save: false });
  // it leaves the wishlist only once it is safely in the cart
  const move = async () => { await add.mutateAsync({ productId: item.id }); await remove(); };
  const gone = item.availability === "UNAVAILABLE";
  const photo = item.imageUrl ? <img src={item.imageUrl} alt="" loading="lazy" onError={noPhoto} className={`h-24 w-24 rounded-card bg-surface-alt object-cover ${item.availability === "OK" ? "" : "opacity-50"}`} /> : <span className="block h-24 w-24 rounded-card bg-surface-alt" />;
  return (
    <li className="flex gap-3 rounded-card bg-surface p-3" data-testid="wishlist-item" data-availability={item.availability}>
      {gone ? photo : <Link to={`/p/${item.slug}`} className="shrink-0" tabIndex={-1} aria-hidden="true">{photo}</Link>}
      <div className="flex min-w-0 flex-1 flex-col">
        {gone ? <p className="t-body line-clamp-2 text-ink-600">{item.title}</p> : <Link to={`/p/${item.slug}`} className="t-body line-clamp-2 hover:underline">{item.title}</Link>}
        {gone ? null : <PriceTag price={item.price} compareAt={item.compareAt} discountPct={item.discountPct} />}
        {STATE[item.availability] ? <p className="t-meta font-semibold text-mall">{STATE[item.availability]}</p> : <p className="t-meta text-ink-600">{item.seller.name}</p>}
        <div className="mt-auto flex gap-2 pt-2">
          {item.availability === "OK" ? <button type="button" disabled={busy} onClick={() => void run(move, "Moved to your cart.")} className="rounded-pill bg-pink px-4 py-1.5 t-meta font-semibold text-white disabled:opacity-60">Move to cart</button> : null}
          <button type="button" disabled={busy} onClick={() => void run(remove, "Removed from your wishlist.")} className="rounded-pill border border-hairline px-4 py-1.5 t-meta font-semibold text-ink-600 disabled:opacity-60" aria-label={`Remove ${item.title} from wishlist`}>Remove</button>
        </div>
      </div>
    </li>
  );
}
