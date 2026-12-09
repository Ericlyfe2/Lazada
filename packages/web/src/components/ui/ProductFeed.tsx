import { useCallback } from "react";
import { useFeed, useInfiniteSentinel } from "../../lib/hooks";
import { ProductCard } from "./ProductCard";
import { EmptyState, ErrorCard, SkeletonCard } from "./States";

export function ProductFeed({
  params,
  variant = "feed",
  empty,
}: {
  params: Record<string, string | undefined>;
  variant?: "feed" | "mall";
  empty?: { title: string; action?: { label: string; to: string } };
}) {
  const q = useFeed(params);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const more = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const sentinel = useInfiniteSentinel(more, Boolean(hasNextPage));

  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load products." />;
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  if (q.isPending) {
    return (
      <div className="columns-2 gap-2 px-2 md:columns-4 lg:columns-5 lg:gap-3 lg:px-4">
        {Array.from({ length: 6 }, (_, i) => <SkeletonCard key={i} />)}
      </div>
    );
  }
  if (items.length === 0) return <EmptyState title={empty?.title ?? "No products found."} {...(empty?.action ? { action: empty.action } : {})} />;
  return (
    <>
      <div className="columns-2 gap-2 px-2 md:columns-4 lg:columns-5 lg:gap-3 lg:px-4" data-testid="feed">
        {items.map((p, i) => <ProductCard key={p.id} product={p} variant={variant} priority={i === 0 ? "high" : i < 4 ? "eager" : "none"} />)}
        {isFetchingNextPage ? Array.from({ length: 2 }, (_, i) => <SkeletonCard key={`s${i}`} />) : null}
      </div>
      <div ref={sentinel} className="h-8" />
    </>
  );
}
