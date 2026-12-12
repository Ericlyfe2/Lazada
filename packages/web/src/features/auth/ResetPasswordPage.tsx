import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { AuthLayout } from "./AuthLayout";
import { FormAlert, SubmitButton } from "./parts";
import { TextField } from "../../components/ui/TextField";
import { PasswordField } from "../../components/ui/PasswordField";
import { useAuth } from "../../providers/AuthProvider";
import { api } from "../../lib/api";
import { passwordProblem } from "../../lib/password";

export function ResetPasswordPage() {
  const { resetPassword, requestPasswordReset } = useAuth();
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const token = sp.get("token") ?? "";
  const [tokenState, setTokenState] = useState<"checking" | "valid" | "invalid" | "na">(!token ? "na" : "checking");
  const [email, setEmail] = useState(sp.get("email") ?? "");
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    void api<{ valid: boolean }>(`/auth/password-reset/confirm?token=${encodeURIComponent(token)}`)
      .then((r) => { if (alive) setTokenState(r.valid ? "valid" : "invalid"); })
      .catch(() => { if (alive) setTokenState("invalid"); });
    return () => { alive = false; };
  }, [token]);

  const submitToken = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    setError(null);
    const problem = passwordProblem(password, confirm);
    if (problem) return setError(problem);
    setBusy(true);
    try {
      await api("/auth/password-reset/confirm", { method: "POST", body: { token, password } });
      void navigate("/login?reset=1", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset your password.");
    } finally {
      setBusy(false);
    }
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    setError(null);
    const address = email.trim();
    if (!/^\S+@\S+\.\S+$/.test(address)) return setError("Enter the email you signed up with.");
    if (!/^\d{6}$/.test(otp.trim())) return setError("Enter the 6-digit code from your email.");
    const problem = passwordProblem(password, confirm);
    if (problem) return setError(problem);

    setBusy(true);
    try {
      await resetPassword(address, otp, password);
      void navigate("/login?reset=1", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset your password.");
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim()) || busy) return;
    setError(null);
    try {
      await requestPasswordReset(email.trim());
      setResent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a new code.");
    }
  };

  if (token) {
    return (
      <AuthLayout
        eyebrow="Password help"
        title="Choose a new password"
        subtitle="Set a new password for your account. This secure link can only be used once."
        footer={<>Remembered it? <Link to="/login" className="font-semibold text-pink">Back to sign in</Link></>}
      >
        {tokenState === "checking" ? <FormAlert tone="info">Checking reset link…</FormAlert> : null}
        {tokenState === "invalid" ? <FormAlert>This reset link is invalid, expired, or has already been used. Ask an admin to send a new one.</FormAlert> : null}
        {tokenState === "valid" ? (
          <form onSubmit={(e) => void submitToken(e)} noValidate className="space-y-4">
            {error ? <FormAlert>{error}</FormAlert> : null}
            <PasswordField label="New password" autoComplete="new-password" value={password} onChange={setPassword} showStrength hint="At least 10 characters, with upper and lower case and a number." />
            <PasswordField label="Confirm new password" autoComplete="new-password" value={confirm} onChange={setConfirm} />
            <SubmitButton type="submit" busy={busy}>{busy ? "Saving…" : "Reset password"}</SubmitButton>
          </form>
        ) : null}
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      eyebrow="Password help"
      title="Choose a new password"
      subtitle="Enter the 6-digit code we emailed you, then set a new password."
      footer={
        <>
          Need a different account?{" "}
          <Link to="/login" className="font-semibold text-pink">
            Back to sign in
          </Link>
        </>
      }
    >
      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-4">
        {sp.get("sent") === "1" && !error ? (
          <FormAlert tone="info">If that address has an account, a reset code is on its way.</FormAlert>
        ) : null}
        {resent ? <FormAlert tone="success">A new code has been sent. It expires shortly.</FormAlert> : null}
        {error ? <FormAlert>{error}</FormAlert> : null}

        <TextField
          label="Email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={!email.trim() && error ? error : undefined}
        />
        <TextField
          label="Reset code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          value={otp}
          onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
          placeholder="123456"
          hint="Six digits, from the email we just sent."
        />
        <PasswordField
          label="New password"
          autoComplete="new-password"
          value={password}
          onChange={setPassword}
          showStrength
          hint="At least 10 characters, with upper and lower case and a number."
        />
        <PasswordField label="Confirm new password" autoComplete="new-password" value={confirm} onChange={setConfirm} />

        <SubmitButton type="submit" busy={busy}>
          {busy ? "Saving…" : "Reset password"}
        </SubmitButton>
        <button type="button" onClick={() => void resend()} className="mx-auto block t-body font-semibold text-pink">
          Resend code
        </button>
      </form>
    </AuthLayout>
  );
}
