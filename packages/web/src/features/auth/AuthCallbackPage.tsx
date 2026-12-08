import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { AuthLayout } from "./AuthLayout";
import { FormAlert, SubmitButton } from "./parts";
import { useAuth } from "../../providers/AuthProvider";
import { homeFor, safeNext } from "../../lib/authFlow";

/** Landing point for a social redirect (Google through Neon, Facebook through our API). The session
 * cookie is already set; here we attach the shop profile and send the shopper onward. */
export function AuthCallbackPage() {
  const { completeSignIn } = useAuth();
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const started = useRef(false);

  const next = safeNext(sp.get("next"));

  useEffect(() => {
    // React runs effects twice in development; only one exchange should take place.
    if (started.current) return;
    started.current = true;
    let alive = true;
    void completeSignIn()
      .then((me) => {
        if (alive) void navigate(next ?? homeFor(me), { replace: true });
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : "We could not finish signing you in.");
      });
    return () => {
      alive = false;
    };
  }, [completeSignIn, navigate, next]);

  const retry = () => {
    setError(null);
    started.current = true;
    setAttempt((a) => a + 1);
    void completeSignIn()
      .then((me) => void navigate(next ?? homeFor(me), { replace: true }))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "We could not finish signing you in."));
  };

  return (
    <AuthLayout
      eyebrow="Almost there"
      title={error ? "Sign-in needs another try" : "Finishing sign-in"}
      subtitle={
        error
          ? "Your account is connected, but the shop session could not be created."
          : "Holding your place while we set up your account."
      }
      footer={
        <>
          Trouble signing in?{" "}
          <Link to="/login" className="font-semibold text-pink">
            Use email instead
          </Link>
        </>
      }
    >
      {error ? (
        <div className="space-y-4">
          <FormAlert>{error}</FormAlert>
          <SubmitButton type="button" onClick={retry} busy={false}>
            Try again
          </SubmitButton>
        </div>
      ) : (
        <div key={attempt} className="flex items-center gap-3 py-4" role="status" aria-live="polite">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-hairline border-t-pink" aria-hidden="true" />
          <p className="t-body text-ink-600">Setting up your account…</p>
        </div>
      )}
    </AuthLayout>
  );
}
