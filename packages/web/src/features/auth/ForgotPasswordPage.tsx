import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { AuthLayout } from "./AuthLayout";
import { FormAlert, SubmitButton } from "./parts";
import { TextField } from "../../components/ui/TextField";
import { useAuth } from "../../providers/AuthProvider";

export function ForgotPasswordPage() {
  const { requestPasswordReset } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const value = email.trim();
    if (!/^\S+@\S+\.\S+$/.test(value)) {
      setError(value && !value.includes("@") ? "Reset codes are sent by email, so enter the email on your account. An account made with only a mobile number can't be reset yet." : "Enter a valid email address.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await requestPasswordReset(value);
      // The response is the same for known and unknown addresses, so the next screen stays generic.
      void navigate(`/reset-password?email=${encodeURIComponent(value)}&sent=1`, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a reset code.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      eyebrow="Password help"
      title="Forgot your password?"
      subtitle="Enter the email on your account and we will send a 6-digit reset code."
      footer={
        <>
          Remembered it?{" "}
          <Link to="/login" className="font-semibold text-pink">
            Back to sign in
          </Link>
        </>
      }
    >
      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-4">
        {error ? <FormAlert>{error}</FormAlert> : null}
        <TextField
          label="Email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoFocus
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError(null);
          }}
          error={error && !email.trim() ? error : undefined}
          hint="We never say whether an address is registered, to protect accounts."
        />
        <SubmitButton type="submit" busy={busy}>
          {busy ? "Sending code…" : "Send reset code"}
        </SubmitButton>
      </form>
    </AuthLayout>
  );
}
