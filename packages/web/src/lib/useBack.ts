import { useNavigate } from "react-router";

/**
 * Goes back one step inside the app. A page opened straight from a link (or coming back from Stripe) has nothing behind
 * it that is ours, so it goes to `fallback` instead of leaving the site.
 */
export function useBack(fallback: string): () => void {
  const navigate = useNavigate();
  return () => {
    const index = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    void (index > 0 ? navigate(-1) : navigate(fallback));
  };
}
