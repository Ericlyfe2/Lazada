export function BadgeRibbon({ freeShipping }: { freeShipping: boolean }) {
  if (!freeShipping) return null;
  return (
    <div className="absolute inset-x-0 bottom-0 flex h-4 overflow-hidden">
      <span className="t-badge flex flex-1 items-center bg-accent-green px-1.5 text-white">100% FREE SHIPPING</span>
    </div>
  );
}
