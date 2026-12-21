import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatPhone, normalizePhone } from "@lazaada/shared";
import { useAuth } from "../../providers/AuthProvider";
import { TextField } from "../../components/ui/TextField";
import { useToast } from "../../components/ui/Toast";
import { fullName } from "../../lib/authFlow";


export function ProfileSection() {
  const { user, saveProfile } = useAuth();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    firstName: user?.firstName ?? "",
    lastName: user?.lastName ?? "",
    phone: user?.phone ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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

  return (
    <div className="rounded-card bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="t-title">{fullName(user)}</h2>
          {user.email ? <p className="t-meta text-ink-600">{user.email}</p> : null}
          <p className="t-meta text-ink-600">{user.phone ? formatPhone(user.phone) : "No phone number saved"}</p>
          <Link to="/support" className="t-meta text-pink underline underline-offset-2">Help with your account</Link>
        </div>
        {!editing ? (
          <button type="button" onClick={open} className="t-body font-semibold text-pink">
            Edit profile
          </button>
        ) : null}
      </div>

      {editing ? (
        <form onSubmit={(e) => void submit(e)} noValidate className="mt-4 space-y-3">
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
