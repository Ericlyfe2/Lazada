import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { looksLikeEmail, normalizePhone } from "@lazaada/shared";
import { api } from "../../lib/api";
import { AuthLayout } from "./AuthLayout";
import { FacebookButton, FormAlert, FormDivider, GoogleButton, SubmitButton } from "./parts";
import { TextField } from "../../components/ui/TextField";
import { PasswordField } from "../../components/ui/PasswordField";
import { useAuth, NeedsVerificationError } from "../../providers/AuthProvider";
import { safeNext } from "../../lib/authFlow";
import { passwordProblem } from "../../lib/password";

type Errors = Record<string, string>;
type SocialProviders = { google: boolean; facebook: boolean };

const OAUTH_MESSAGES: Record<string, string> = {
  cancelled: "That sign-in was cancelled. Nothing was changed.",
  failed: "We could not verify that sign-in. Please try again or use your email.",
  unavailable: "That sign-in method is not available right now.",
  email: "Facebook did not share an email address for this account. Add an email to Facebook, or sign in another way.",
};

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const { login, register, social, resendVerification } = useAuth();
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const next = safeNext(sp.get("next"));
  const isLogin = mode === "login";

  const [form, setForm] = useState({ firstName: "", lastName: "", identifier: "", email: "", phone: "", password: "", confirm: "" });
  const [remember, setRemember] = useState(true);
  const [terms, setTerms] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [socialBusy, setSocialBusy] = useState<"google" | "facebook" | null>(null);
  // Ask the API which providers this deployment can really complete, so no button is decorative.
  const providers = useQuery({
    queryKey: ["auth", "providers"],
    queryFn: () => api<SocialProviders>("/auth/providers"),
    staleTime: 5 * 60_000,
  });
  const oauthNotice = OAUTH_MESSAGES[sp.get("oauth") ?? ""];
  const showGoogle = providers.data?.google ?? true;
  const showFacebook = providers.data?.facebook ?? false;

  const update = (key: keyof typeof form) => (value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => {
      if (!e[key]) return e;
      const copy = { ...e };
      delete copy[key];
      return copy;
    });
  };

  const validate = (): Errors => {
    const e: Errors = {};
    if (isLogin) {
      const who = form.identifier.trim();
      if (!who) e.identifier = "Enter your mobile number or email address.";
      else if (looksLikeEmail(who)) {
        if (!/^\S+@\S+\.\S+$/.test(who)) e.identifier = "Enter a valid email address.";
      } else {
        const phone = normalizePhone(who);
        if (!phone.ok) e.identifier = phone.message;
      }
      if (!form.password) e.password = "Enter your password.";
      return e;
    }
    if (form.email.trim() && !/^\S+@\S+\.\S+$/.test(form.email.trim())) e.email = "Enter a valid email address, or leave it empty.";
    if (!form.firstName.trim()) e.firstName = "First name is required.";
    if (!form.lastName.trim()) e.lastName = "Last name is required.";
    const phone = normalizePhone(form.phone);
    if (!phone.ok) e.phone = phone.message;
    const problem = passwordProblem(form.password, form.confirm);
    if (problem) {
      if (problem === "Passwords do not match.") e.confirm = problem;
      else e.password = problem;
    }
    if (!terms) e.terms = "Please accept the Terms and Privacy Policy.";
    return e;
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const found = validate();
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;

    setBusy(true);
    try {
      if (isLogin) {
        await login(form.identifier.trim(), form.password, remember);
        // GuestOnly redirects as soon as the user lands in context (keeping ?next=).
      } else {
        const result = await register({
          firstName: form.firstName.trim(),
          lastName: form.lastName.trim(),
          email: form.email.trim() || undefined,
          phone: form.phone.trim(),
          password: form.password,
        });
        if (result.needsVerification) {
          void navigate(`/verify-email?email=${encodeURIComponent(result.email)}&sent=1`, { replace: true });
          return;
        }
        // GuestOnly redirects once the new account is in context.
      }
    } catch (err) {
      if (err instanceof NeedsVerificationError) {
        // Send a code and go straight to where it is entered. If sending fails, that screen can resend.
        const sent = await resendVerification(err.email).then(() => "&sent=1", () => "");
        void navigate(`/verify-email?email=${encodeURIComponent(err.email)}${sent}`);
      } else {
        setFormError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  const startSocial = (provider: "google" | "facebook") => {
    if (socialBusy || busy) return;
    setFormError(null);
    setSocialBusy(provider);
    void social(provider, next).catch((err: unknown) => {
      setFormError(err instanceof Error ? err.message : "Could not start sign-in.");
      setSocialBusy(null);
    });
  };

  return (
    <AuthLayout
      eyebrow={isLogin ? "Account" : "Join Lazaada"}
      title={isLogin ? "Welcome back" : "Create your account"}
      subtitle={isLogin ? "Sign in to track orders, save products and check out faster." : "One account for shopping, wishlists and selling."}
      footer={
        isLogin ? undefined : (
          <>Already have an account? <Link to={`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="font-semibold text-pink">Sign in</Link></>
        )
      }
    >
      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-4">
        {sp.get("reset") === "1" ? <FormAlert tone="success">Your password was reset. Sign in with the new password.</FormAlert> : null}
        {sp.get("verify") === "1" ? <FormAlert tone="info">Verify your email, then sign in.</FormAlert> : null}
        {oauthNotice ? <FormAlert>{oauthNotice}</FormAlert> : null}
        {formError ? (
          <FormAlert>
            {formError}
          </FormAlert>
        ) : null}

        {!isLogin ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label="First name"
              autoComplete="given-name"
              value={form.firstName}
              onChange={(e) => update("firstName")(e.target.value)}
              error={errors.firstName}
            />
            <TextField
              label="Last name"
              autoComplete="family-name"
              value={form.lastName}
              onChange={(e) => update("lastName")(e.target.value)}
              error={errors.lastName}
            />
          </div>
        ) : null}

        {isLogin ? (
          <TextField
            label="Mobile number or email address"
            type="text"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Mobile number or email address"
            value={form.identifier}
            onChange={(e) => update("identifier")(e.target.value)}
            error={errors.identifier}
          />
        ) : (
          <>
            <TextField
              label="Mobile number"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="0241234567 or +233241234567"
              value={form.phone}
              onChange={(e) => update("phone")(e.target.value)}
              error={errors.phone}
              hint="Start with + or 0. You can sign in with it."
            />
            <TextField
              label="Email (optional)"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={form.email}
              onChange={(e) => update("email")(e.target.value)}
              error={errors.email}
              hint="Add one to get a reset code if you forget your password."
            />
          </>
        )}

        <PasswordField
          label="Password"
          autoComplete={isLogin ? "current-password" : "new-password"}
          value={form.password}
          onChange={update("password")}
          error={errors.password}
          showStrength={!isLogin}
          hint={isLogin ? undefined : "At least 10 characters, with upper and lower case and a number."}
        />

        {!isLogin ? (
          <PasswordField
            label="Confirm password"
            autoComplete="new-password"
            value={form.confirm}
            onChange={update("confirm")}
            error={errors.confirm}
          />
        ) : null}

        {isLogin ? (
          <div className="flex items-center justify-between gap-3">
            <label className="flex items-center gap-2 t-body text-ink-600">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="h-4 w-4 rounded border-hairline accent-pink"
              />
              Remember me
            </label>
            <Link to="/forgot-password" className="t-body font-semibold text-pink">Forgot password?</Link>
          </div>
        ) : (
          <div>
            <label className="flex items-start gap-2.5 t-body text-ink-600">
              <input
                type="checkbox"
                checked={terms}
                onChange={(e) => {
                  setTerms(e.target.checked);
                  setErrors((x) => {
                    const copy = { ...x };
                    delete copy.terms;
                    return copy;
                  });
                }}
                aria-invalid={errors.terms ? true : undefined}
                aria-describedby={errors.terms ? "terms-error" : undefined}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-hairline accent-pink"
              />
              <span>
                I agree to the <Link to="/terms" className="font-semibold text-pink underline">Terms of Service</Link> and{" "}
                <Link to="/privacy" className="font-semibold text-pink underline">Privacy Policy</Link>.
              </span>
            </label>
            {errors.terms ? (
              <p id="terms-error" role="alert" className="mt-1 t-meta text-mall">{errors.terms}</p>
            ) : null}
          </div>
        )}

        <SubmitButton type="submit" busy={busy} className={isLogin ? "!rounded-full !py-3.5" : ""}>
          {busy ? (isLogin ? "Signing in…" : "Creating account…") : isLogin ? "Sign in" : "Register"}
        </SubmitButton>

        {showGoogle || showFacebook ? (
          <div className="space-y-2.5">
            <FormDivider>or</FormDivider>
            {showGoogle ? <GoogleButton onClick={() => startSocial("google")} busy={socialBusy !== null || busy} /> : null}
            {showFacebook ? <FacebookButton onClick={() => startSocial("facebook")} busy={socialBusy !== null || busy} /> : null}
          </div>
        ) : null}
        {isLogin ? (
          <Link to={`/register${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="flex w-full items-center justify-center rounded-full border border-pink px-4 py-3 t-body font-semibold text-pink transition hover:bg-pink-soft">
            Create an account
          </Link>
        ) : null}
      </form>
    </AuthLayout>
  );
}

export const LoginPage = () => <AuthPage mode="login" />;
export const RegisterPage = () => <AuthPage mode="register" />;
