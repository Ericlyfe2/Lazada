/** Everything the Account page and its lists ask for about the signed-in customer. Each cache key carries whose answer it is. */
import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AccountSummary, MyReturnsPayload, MyReviewsPayload, ProductCard, WishlistPayload } from "@lazaada/shared";
import { api } from "./api";
import { addGuestView, clearGuestViews, guestViews } from "./guestViews";
import { useAuth } from "../providers/AuthProvider";
import { useCurrency } from "../providers/CurrencyProvider";

type Cards = { items: ProductCard[] };

export function useAccountSummary() {
  const { user } = useAuth();
  // counts change from many places (checkout, staff, a courier), so every visit to the page asks again
  return useQuery({ queryKey: ["account-summary", user?.id], queryFn: () => api<AccountSummary>("/me/account-summary"), enabled: Boolean(user), staleTime: 0 });
}

/** What this customer has saved. Every heart and count reads this one list of ids, so they always agree. */
export function useWishlist() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const key = ["wishlist", user?.id, "ids"];
  const ids = useQuery({ queryKey: key, queryFn: () => api<{ ids: string[] }>("/wishlist/ids"), enabled: Boolean(user) });
  const change = useMutation({
    mutationKey: ["wishlist"],
    mutationFn: ({ id, save }: { id: string; save: boolean }) => api(`/wishlist/${id}`, { method: save ? "POST" : "DELETE" }),
    // the heart answers at once; if the server refuses, the list is put back as it was
    onMutate: async ({ id, save }) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<{ ids: string[] }>(key);
      if (before) qc.setQueryData(key, { ids: save ? [id, ...before.ids.filter((x) => x !== id)] : before.ids.filter((x) => x !== id) });
      return { before };
    },
    onError: (_e, _v, ctx) => { if (ctx?.before) qc.setQueryData(key, ctx.before); },
    // the last change still running fetches the truth; an earlier one would undo a tap the shopper has just made
    onSettled: () => { if (qc.isMutating({ mutationKey: ["wishlist"] }) === 1) void qc.invalidateQueries({ queryKey: ["wishlist"] }); },
  });
  return { ids: ids.data?.ids, count: ids.data?.ids.length ?? 0, ready: !user || !ids.isPending, has: (id: string) => ids.data?.ids.includes(id) ?? false, change };
}

export function useWishlistItems() {
  const { user } = useAuth();
  const { currency } = useCurrency();
  return useQuery({ queryKey: ["wishlist", user?.id, currency], queryFn: () => api<WishlistPayload>("/wishlist"), enabled: Boolean(user) });
}

/** Products this person has opened: the account's own list, or this tab's list for a visitor who is not signed in. */
export function useRecentlyViewed() {
  const { user, ready } = useAuth();
  const { currency } = useCurrency();
  return useQuery({
    queryKey: ["recent", user?.id ?? "guest", currency],
    enabled: ready,
    queryFn: async (): Promise<Cards> => {
      if (user) return api<Cards>("/me/recently-viewed");
      const slugs = guestViews();
      if (slugs.length === 0) return { items: [] };
      const { items } = await api<Cards>(`/products?${new URLSearchParams({ slugs: slugs.join(","), limit: String(slugs.length) }).toString()}`);
      return { items: items.sort((a, b) => slugs.indexOf(a.slug) - slugs.indexOf(b.slug)) };
    },
  });
}

/** Remembers that this person opened a product. Waits until it is known whether they are signed in, so nothing is filed under the wrong list. */
export function useRecordView(product: { id: string; slug: string } | undefined): void {
  const { user, ready } = useAuth();
  const qc = useQueryClient();
  const uid = user?.id;
  const { id, slug } = product ?? {};
  useEffect(() => {
    if (!ready || !id || !slug) return;
    if (!uid) {
      addGuestView(slug);
      void qc.invalidateQueries({ queryKey: ["recent", "guest"] });
      return;
    }
    api("/me/recently-viewed", { method: "POST", body: { productId: id } })
      .then(() => qc.invalidateQueries({ queryKey: ["recent", uid] }))
      // Reading the product matters more than remembering it was read, so a failure here is not put in the shopper's way.
      .catch((e: unknown) => console.warn("This view was not saved to Recently Viewed.", e));
  }, [ready, uid, id, slug, qc]);
}

export function useClearRecentlyViewed() {
  const { user } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => { if (user) await api("/me/recently-viewed", { method: "DELETE" }); else clearGuestViews(); },
    onSettled: () => qc.invalidateQueries({ queryKey: ["recent"] }),
  });
}

export function useMyReviews() {
  const { user } = useAuth();
  return useQuery({ queryKey: ["reviews", user?.id], queryFn: () => api<MyReviewsPayload>("/me/reviews"), enabled: Boolean(user), staleTime: 0 });
}

export function useMyReturns() {
  const { user } = useAuth();
  return useQuery({ queryKey: ["returns", user?.id], queryFn: () => api<MyReturnsPayload>("/me/returns"), enabled: Boolean(user), staleTime: 0 });
}

