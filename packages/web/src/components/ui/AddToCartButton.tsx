import { useAddToCart } from "../../lib/hooks";
import { Icon } from "./Icon";
import { useToast } from "./Toast";

/**
 * One add-to-cart action for every product listing. The server decides whether the product, the
 * variant and the quantity are allowed; this only shows the result. While a request is in flight
 * the button is disabled, so a double click cannot add twice.
 */
export function AddToCartButton({
  productId,
  title,
  tone = "pink",
  size = "md",
  className = "",
}: {
  productId: string;
  title: string;
  tone?: "pink" | "mall";
  size?: "sm" | "md";
  className?: string;
}) {
  const add = useAddToCart();
  const toast = useToast();
  const box = size === "sm" ? "h-8 w-8" : "h-9 w-9";
  return (
    <button
      type="button"
      aria-label={`Add ${title} to cart`}
      disabled={add.isPending}
      onClick={() =>
        add.mutate(
          { productId },
          {
            onSuccess: () => toast("Added to your cart.", "success"),
            onError: (e) => toast(e.message, "error"),
          },
        )
      }
      className={`absolute flex ${box} items-center justify-center rounded-badge text-white shadow disabled:opacity-60 ${tone === "mall" ? "bg-mall" : "bg-pink"} ${className}`}
    >
      <Icon name={add.isSuccess ? "check" : "plus"} size={16} />
    </button>
  );
}
