import { Navigate, Outlet, useLocation } from "react-router";
import { useAuth } from "../providers/AuthProvider";
import { homeFor, safeNext } from "../lib/authFlow";

function AuthLoading() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center" aria-busy="true" aria-label="Checking your session">
      <span className="h-8 w-8 animate-spin rounded-full border-2 border-hairline border-t-pink" />
    </div>
  );
}

/** Signed-out visitors are sent to sign in and returned to the page they wanted. */
export function RequireAuth() {
  const { user, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <AuthLoading />;
  if (!user) {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <Outlet />;
}

/** Signed-in visitors never see sign-in, registration or recovery forms again. */
export function GuestOnly() {
  const { user, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <AuthLoading />;
  if (user) {
    const next = safeNext(new URLSearchParams(location.search).get("next"));
    return <Navigate to={next ?? homeFor(user)} replace />;
  }
  return <Outlet />;
}
