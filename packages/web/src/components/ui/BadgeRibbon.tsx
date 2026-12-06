export function BadgeRibbon({ freeShipping, coin }: { freeShipping: boolean; coin: boolean }) {
  if (!freeShipping && !coin) return null;
  return (
    <div className="absolute inset-x-0 bottom-0 flex h-4 overflow-hidden">
      {freeShipping ? (
        <span className="t-badge flex flex-1 items-center bg-accent-green px-1.5 text-white">100% FREE SHIPPING</span>
      ) : null}
      {coin ? <span className="t-badge flex items-center bg-accent-yellow px-1.5 text-ink-900">COINS</span> : null}
    </div>
  );
}
