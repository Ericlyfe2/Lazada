import { useEffect, useRef } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CartPayload, CurrencyCode, Page, ProductCard } from "@lazaada/shared";
import { api } from "./api";
import { takeEarly } from "./early";
import { useAuth } from "../providers/AuthProvider";
import { useCurrency } from "../providers/CurrencyProvider";

export function useFeed(params: Record<string, string | undefined>) {
  const { currency } = useCurrency();
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== "")) as Record<string, string>;
  return useInfiniteQuery({
    queryKey: ["feed", currency, clean],
    initialPageParam: "",
    queryFn: ({ pageParam }) => fetchFeedPage(clean, pageParam, currency),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

function fetchFeedPage(clean: Record<string, string>, pageParam: string, currency: CurrencyCode): Promise<Page<ProductCard>> {
  const real = (): Promise<Page<ProductCard>> => {
      const isHomeFeed = !pageParam && JSON.stringify(clean) === JSON.stringify({ sort: "sold" });
      const early = isHomeFeed ? takeEarly<Page<ProductCard>>("feed", currency) : null;
      if (early) return early.catch(() => api<Page<ProductCard>>("/products?sort=sold&limit=20"));
      const qs = new URLSearchParams({ limit: "20", ...clean, ...(pageParam ? { cursor: pageParam } : {}) });
      return api<Page<ProductCard>>(`/products?${qs.toString()}`);
  };
  return real();
}

/** `voucherId`: the one picked at checkout; the totals then have it taken off. The page keeps the last answer while it asks. */
export function useCart(voucherId = "") {
  const { currency } = useCurrency();
  const { user, ready } = useAuth();
  // asked only once it is known who is here, so an account's cart is never kept as the guest's
  const key = ["cart", user?.id ?? "guest", currency];
  return useQuery({
    queryKey: voucherId ? [...key, voucherId] : key,
    queryFn: () => api<CartPayload>(voucherId ? `/cart?voucherId=${encodeURIComponent(voucherId)}` : "/cart"),
    enabled: ready,
    // only another answer about this same cart: the same person, in the same currency
    placeholderData: (before, q) => (q && q.queryKey[1] === key[1] && q.queryKey[2] === currency ? before : undefined),
  });
}

export function useAddToCart() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { productId?: string; variantId?: string; qty?: number }) =>
      api<CartPayload>("/cart/items", { method: "POST", body: { qty: 1, ...input } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cart"] }),
  });
}

export function useInfiniteSentinel(onVisible: () => void, enabled: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && onVisible(), { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [onVisible, enabled]);
  return ref;
}

/** Splits dollar input like "45.50" into cents as a digit string, without floats. Returns undefined if invalid. */
export function dollarsToCents(input: string): string | undefined {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!m) return undefined;
  return String(BigInt(m[1] ?? "0") * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0"));
}
