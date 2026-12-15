import { Link, isRouteErrorResponse, useRouteError } from "react-router";

/**
 * Shown when a route (or the app shell) throws while rendering, when a lazy page chunk fails to load, or when a
 * loader rejects — instead of a blank white screen. Wired as `errorElement` on the root route and on a wrapper
 * around the pages, so a page crash keeps the navigation while a shell crash still gets a full-page fallback.
 */
export function RouteError() {
  const error = useRouteError();
  const is404 = isRouteErrorResponse(error) && error.status === 404;
  // Surface it in the console for monitoring; the raw error is never shown to the shopper.
  if (error && !is404) console.error("Route error:", error);

  return (
    <div role="alert" className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-6 py-16 text-center">
      <div className="flex h-20 w-20 items-center justify-center rounded-full bg-pink-soft text-3xl" aria-hidden="true">
        {is404 ? "🔍" : "😕"}
      </div>
      <div>
        <h1 className="t-display text-ink-900">{is404 ? "Page not found" : "Something went wrong"}</h1>
        <p className="mt-1 max-w-sm t-body text-ink-600">
          {is404
            ? "That page doesn't exist or has moved."
            : "An unexpected error stopped this page from loading — it isn't anything you did. Try again, or head back to the home page."}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white"
        >
          Reload page
        </button>
        <Link to="/" className="rounded-pill border border-hairline px-5 py-2 t-body font-semibold text-ink-600">
          Go to home
        </Link>
      </div>
    </div>
  );
}
