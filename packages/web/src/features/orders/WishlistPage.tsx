import { MoreProducts } from "../../components/ui/MoreProducts";
import { Navigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProductCard as Card } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAddToCart } from "../../lib/hooks";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { HeroFx } from "../../components/ui/HeroFx";
import { ProductCard } from "../../components/ui/ProductCard";
import { EmptyState, ErrorCard } from "../../components/ui/States";

export function WishlistPage() {
  const { user, ready } = useAuth();
  const { currency } = useCurrency();
  const qc = useQueryClient();
  const add = useAddToCart();
  const q = useQuery({ queryKey: ["wishlist", currency], queryFn: () => api<{ items: Card[] }>("/wishlist"), enabled: Boolean(user) });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/wishlist/${id}`, { method: "DELETE" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["wishlist"] }),
  });
  if (ready && !user) return <Navigate to="/login?next=/wishlist" replace />;
  return (
    <div>
      <header className="relative overflow-hidden px-3 py-3" style={{ background: "var(--brand-pink-grad)" }}><HeroFx /><h1 className="t-display relative">My Wishlist</h1></header>
      {q.isError ? <ErrorCard onRetry={() => void q.refetch()} /> : null}
      {q.data && q.data.items.length === 0 ? <EmptyState title="Your wishlist is empty." action={{ label: "Discover products", to: "/" }} /> : null}
      <div className="columns-2 gap-2 p-2 md:columns-4">
        {q.data?.items.map((p) => (
          <div key={p.id} className="mb-2 break-inside-avoid">
            <ProductCard product={p} />
            <div className="-mt-1 flex gap-1">
              <button type="button" onClick={() => remove.mutate(p.id)} className="t-meta flex-1 rounded-badge bg-surface py-1.5">Remove</button>
              <button
                type="button"
                onClick={() => add.mutate({ productId: p.id }, { onSuccess: () => remove.mutate(p.id) })}
                className="t-meta flex-1 rounded-badge bg-pink py-1.5 text-white"
              >
                Move to cart
              </button>
            </div>
          </div>
        ))}
      </div>
      <MoreProducts title="More to love" />
    </div>
  );
}
