import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { AuthLayout } from "./AuthLayout";
import { FormAlert, SubmitButton } from "./parts";
import { TextField } from "../../components/ui/TextField";
import { useAuth } from "../../providers/AuthProvider";
import { homeFor, safeNext } from "../../lib/authFlow";

const RESEND_SECONDS = 45;

export function VerifyEmailPage() {
  const { verifyEmail, resendVerification } = useAuth();
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const next = safeNext(sp.get("next"));
  const [email, setEmail] = useState(sp.get("email") ?? "");
  const [otp, setOtp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(sp.get("sent") === "1" ? RESEND_SECONDS : 0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    const address = email.trim();
    if (!/^\S+@\S+\.\S+$/.test(address)) return setError("Enter the email you signed up with.");
    if (!/^\d{6}$/.test(otp.trim())) return setError("Enter the 6-digit code from your email.");

    setBusy(true);
    try {
      const me = await verifyEmail(address, otp);
      void navigate(next ?? homeFor(me), { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "That code is invalid or has expired.");
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    if (cooldown > 0 || busy) return;
    setError(null);
    setNotice(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter the email you signed up with.");
    try {
      await resendVerification(email.trim());
      setNotice("A new code is on its way.");
      setCooldown(RESEND_SECONDS);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a new code.");
      setCooldown(RESEND_SECONDS);
    }
  };

  return (
    <AuthLayout
      eyebrow="One last step"
      title="Verify your email"
      subtitle="Enter the 6-digit code we sent you. Verification keeps your orders and account secure."
      footer={
        <>
          Already verified?{" "}
          <Link to="/login" className="font-semibold text-pink">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-4">
        {notice ? <FormAlert tone="success">{notice}</FormAlert> : null}
        {error ? <FormAlert>{error}</FormAlert> : null}

        <TextField
          label="Email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError(null);
          }}
        />
        <TextField
          label="Verification code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          value={otp}
          onChange={(e) => {
            setOtp(e.target.value.replace(/\D/g, ""));
            setError(null);
          }}
          placeholder="123456"
          autoFocus={Boolean(email)}
          hint="The code expires after a short while. Request a new one if it lapses."
        />

        <SubmitButton type="submit" busy={busy}>
          {busy ? "Verifying…" : "Verify email"}
        </SubmitButton>
        <button
          type="button"
          onClick={() => void resend()}
          disabled={cooldown > 0}
          className="mx-auto block t-body font-semibold text-pink disabled:text-ink-400"
        >
          {cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}
        </button>
        <p className="text-center t-meta text-ink-400">
          Wrong address?{" "}
          <Link to="/register" className="underline hover:text-ink-600">
            Create the account again
          </Link>
          .
        </p>
      </form>
    </AuthLayout>
  );
}
