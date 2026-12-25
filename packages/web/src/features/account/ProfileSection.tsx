import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatPhone, normalizePhone } from "@lazaada/shared";
import { useAuth } from "../../providers/AuthProvider";
import { TextField } from "../../components/ui/TextField";
import { useToast } from "../../components/ui/Toast";
import { fullName } from "../../lib/authFlow";

const pill = "rounded-pill border border-pink/30 bg-surface/80 px-3 py-1.5 t-meta font-semibold text-ink-900 hover:border-pink hover:text-pink disabled:opacity-60";

/** Who is signed in, at the top of the Account page: their details, changing them, and signing out. */
export function ProfileSection() {
  const { user, saveProfile, logout } = useAuth();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    firstName: user?.firstName ?? "",
    lastName: user?.lastName ?? "",
    phone: user?.phone ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  if (!user) return null;

  const open = () => {
    setForm({ firstName: user.firstName ?? "", lastName: user.lastName ?? "", phone: user.phone ?? "" });
    setError(null);
    setEditing(true);
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    setError(null);
    if (!form.firstName.trim()) return setError("First name is required.");
    if (!form.lastName.trim()) return setError("Last name is required.");
    if (form.phone.trim()) { const ph = normalizePhone(form.phone); if (!ph.ok) return setError(ph.message); }
    setBusy(true);
    try {
      await saveProfile({ firstName: form.firstName.trim(), lastName: form.lastName.trim(), phone: form.phone.trim() });
      setEditing(false);
      toast("Profile updated.", "success");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your profile.");
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    setLeaving(true);
    try {
      await logout();
    } catch {
      // still signed in: saying otherwise would leave the account open on a shared computer
      setLeaving(false);
      toast("You are still signed in: we couldn't reach the shop. Check your connection and try again.", "error");
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="t-display break-words">{fullName(user)}</h1>
          {user.email ? <p className="t-meta break-words text-ink-600">{user.email}</p> : null}
          <p className="t-meta text-ink-600">{user.phone ? formatPhone(user.phone) : "No phone number saved"}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!editing ? <button type="button" onClick={open} className={pill}>Edit profile</button> : null}
          <Link to="/support" className={pill}>Help with your account</Link>
          <button type="button" disabled={leaving} onClick={() => void leave()} className={pill}>{leaving ? "Signing out…" : "Sign out"}</button>
        </div>
      </div>

      {editing ? (
        <form onSubmit={(e) => void submit(e)} noValidate aria-label="Edit profile" className="mt-4 max-w-3xl space-y-3 rounded-card bg-surface p-4">
          {error ? (
            <p role="alert" className="t-meta text-mall">
              {error}
            </p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="First name"
              autoComplete="given-name"
              value={form.firstName}
              onChange={(e) => setForm((f) => ({ ...f, firstName: e.target.value }))}
            />
            <TextField
              label="Last name"
              autoComplete="family-name"
              value={form.lastName}
              onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))}
            />
          </div>
          <TextField
            label="Phone number"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={form.phone}
            onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
            placeholder="(555) 234-5678"
            hint="A US number, area code first. You can sign in with it."
          />
          {user.email ? <TextField label="Email" value={user.email} readOnly disabled hint="Contact support to change your email." /> : null}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-xl bg-pink px-4 py-2.5 t-body font-semibold text-white disabled:opacity-60"
            >
              {busy ? "Saving…" : "Save changes"}
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              disabled={busy}
              className="rounded-xl border border-hairline px-4 py-2.5 t-body font-semibold text-ink-600 disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
