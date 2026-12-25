import { useLocation, useNavigate } from "react-router";
import { useWishlist } from "../../lib/mine";
import { useAuth } from "../../providers/AuthProvider";
import { Icon } from "./Icon";
import { useToast } from "./Toast";

/** The heart on every product. Filled when this customer has saved it; signed out, it leads to sign-in and back to the same page. */
export function WishlistButton({ productId, title, size = "md", bare = false, testId = "card-heart", className = "" }: { productId: string; title: string; size?: "sm" | "md"; bare?: boolean; testId?: string; className?: string }) {
  const { user, ready } = useAuth();
  const wishlist = useWishlist();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const toast = useToast();
  const saved = wishlist.has(productId);
  const tap = () => {
    if (!user) return void navigate(`/login?next=${encodeURIComponent(pathname + search)}`);
    wishlist.change.mutate(
      { id: productId, save: !saved },
      { onSuccess: () => toast(saved ? "Removed from your wishlist." : "Saved to your wishlist.", "success"), onError: (e) => toast(e.message, "error") },
    );
  };
  return (
    <button
      type="button"
      aria-label={saved ? `Remove ${title} from wishlist` : `Save ${title} to wishlist`}
      aria-pressed={saved}
      data-testid={testId}
      disabled={!ready || !wishlist.ready || wishlist.change.isPending}
      onClick={tap}
      className={`flex items-center justify-center ${size === "sm" ? "h-8 w-8" : "h-9 w-9"} ${bare ? "" : "rounded-full bg-surface/90 shadow"} ${saved ? "text-pink" : "text-ink-600 hover:text-pink"} ${className}`}
    >
      <Icon name="heart" size={bare ? 24 : size === "sm" ? 16 : 18} filled={saved} />
    </button>
  );
}
