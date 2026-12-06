import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { HeroFx } from "../../components/ui/HeroFx";
import { useAuth } from "../../providers/AuthProvider";

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const { login, register } = useAuth();
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isLogin = mode === "login";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError("Enter a valid email address.");
    if (password.length < 8) return setError("Password must be at least 8 characters.");
    setBusy(true);
    try {
      await (isLogin ? login : register)(email, password);
      const next = sp.get("next");
      void navigate(next && next.startsWith("/") && !next.startsWith("//") ? next : "/account", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fx-hero mx-auto max-w-sm p-4" style={{ background: "var(--brand-pink-grad)", minHeight: "60vh" }}>
      <HeroFx />
      <h1 className="t-display mt-6 text-center">{isLogin ? "Welcome back" : "Create your account"}</h1>
      <form onSubmit={(e) => void submit(e)} noValidate className="mt-6 space-y-3 rounded-card bg-surface p-4">
        <label className="t-body block">Email
          <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="t-body mt-1 w-full rounded-badge border border-hairline px-3 py-2" />
        </label>
        <label className="t-body block">Password
          <input type="password" autoComplete={isLogin ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} className="t-body mt-1 w-full rounded-badge border border-hairline px-3 py-2" />
        </label>
        {error ? <p role="alert" className="t-meta text-mall">{error}</p> : null}
        <button type="submit" disabled={busy} className="w-full rounded-pill bg-pink py-2.5 font-semibold text-white disabled:opacity-60">
          {busy ? "Please wait…" : isLogin ? "Sign in" : "Register"}
        </button>
        <div className="flex gap-2">
          <button type="button" disabled className="t-meta flex-1 rounded-pill border border-hairline py-2 text-ink-400">Google (soon)</button>
          <button type="button" disabled className="t-meta flex-1 rounded-pill border border-hairline py-2 text-ink-400">Facebook (soon)</button>
        </div>
      </form>
      <p className="t-body mt-4 text-center text-ink-600">
        {isLogin ? <>New here? <Link to="/register" className="font-semibold text-pink">Register</Link></> : <>Have an account? <Link to="/login" className="font-semibold text-pink">Sign in</Link></>}
      </p>
    </div>
  );
}

export const LoginPage = () => <AuthPage mode="login" />;
export const RegisterPage = () => <AuthPage mode="register" />;
