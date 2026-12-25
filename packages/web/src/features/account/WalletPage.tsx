/** A member's own wallet record, and asking staff to record a deposit or pay a withdrawal. */
import { Link } from "react-router";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { WalletRequestKind, WalletView } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";
import { cedis } from "../../lib/cedis";
import { CryptoDeposit } from "./CryptoDeposit";
import { ErrorCard, Section } from "../../components/ui/States";

const card = "rounded-card border border-hairline bg-surface p-3";
const input = "mt-1 w-full rounded-badge border border-hairline bg-surface px-2 py-2 t-body";

export function WalletPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const wallet = useQuery({ queryKey: ["wallet", user?.id], queryFn: () => api<WalletView>("/wallet") });
  const fresh = () => ({ kind: "DEPOSIT" as WalletRequestKind, amount: "", reference: "", key: crypto.randomUUID() });
  const [form, setForm] = useState(fresh);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const w = wallet.data;
  const allowed = w ? (form.kind === "DEPOSIT" ? w.canDeposit : w.canWithdraw) : false;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null); setErr(null);
    try {
      await api("/wallet/requests", { method: "POST", body: form });
      setForm(fresh());
      setMsg("Request sent. It counts once our team has confirmed it.");
      await qc.invalidateQueries({ queryKey: ["wallet"] });
    } catch (x) {
      setErr(x instanceof Error ? x.message : "Could not send the request");
    } finally {
      setBusy(false);
    }
  };

  if (wallet.isError) return <ErrorCard onRetry={() => void wallet.refetch()} />;
  if (!w) return <p className="p-4 t-body text-ink-600">Loading wallet…</p>;

  return (
    <div className="space-y-2 pb-20">
      <Section>
        <div className="space-y-2 p-3">
          <h1 className="t-display">My wallet</h1>
          <p className="t-meta text-ink-600">Wallet ID {w.walletCode}. This is a record kept by our team; it cannot be used to pay at checkout. Questions? <Link to="/support" className="underline">Contact support</Link>.</p>
          <div className="grid grid-cols-2 gap-2">
            <div className={card}><p className="t-meta text-ink-600">Balance</p><p className="t-title" data-testid="wallet-balance">{cedis(w.summary.balanceMinor)}</p>{w.summary.heldMinor ? <p className="t-meta text-ink-600">{cedis(w.summary.heldMinor)} held for withdrawal</p> : null}</div>
            <div className={card}><p className="t-meta text-ink-600">Promo credit</p><p className="t-title">{cedis(w.summary.promoMinor)}</p><p className="t-meta text-ink-600">Not withdrawable</p></div>
          </div>
        </div>
      </Section>

      <CryptoDeposit canDeposit={w.canDeposit} />

      <Section>
        <form className="space-y-2 p-3" onSubmit={(e) => void submit(e)} aria-label="New request">
          <h2 className="t-title">Ask for a deposit or withdrawal</h2>
          {msg ? <p role="status" className="rounded-card bg-green-50 px-3 py-2 t-body text-green-800">{msg}</p> : null}
          {err ? <p role="alert" className="rounded-card bg-red-50 px-3 py-2 t-body text-red-800">{err}</p> : null}
          <label className="block t-meta font-semibold">Request
            <select className={input} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as WalletRequestKind })}>
              <option value="DEPOSIT">I sent a deposit</option>
              <option value="WITHDRAWAL">I want to withdraw</option>
            </select>
          </label>
          {!allowed ? <p className="t-body text-mall">{form.kind === "DEPOSIT" ? "Deposits" : "Withdrawals"} are turned off for your account. Contact support.</p> : null}
          <label className="block t-meta font-semibold">Amount (GH₵)
            <input className={input} required inputMode="decimal" pattern="\d{1,7}(\.\d{1,2})?" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.trim() })} />
          </label>
          <label className="block t-meta font-semibold">{form.kind === "DEPOSIT" ? "Your payment reference" : "Where to send the money"}
            <input className={input} required minLength={3} maxLength={200} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
          </label>
          <button type="submit" disabled={busy || !allowed} className="rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white disabled:opacity-50">Send request</button>
        </form>
      </Section>

      <Section>
        <div className="space-y-1 p-3">
          <h2 className="t-title">Requests</h2>
          {w.requests.length === 0 ? <p className="t-body text-ink-600">No requests yet.</p> : (
            <ul className="divide-y divide-hairline">
              {w.requests.map((r) => (
                <li key={r.id} className="flex justify-between gap-2 py-2 t-body">
                  <span className="min-w-0 break-words">{r.kind === "DEPOSIT" ? "Deposit" : "Withdrawal"} {cedis(r.amountMinor)} · {r.reference}</span>
                  <span className="shrink-0 font-semibold">{r.status.toLowerCase()}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      <Section>
        <div className="space-y-1 p-3">
          <h2 className="t-title">History</h2>
          {w.transactions.length === 0 ? <p className="t-body text-ink-600">No transactions yet.</p> : (
            <ul className="divide-y divide-hairline">
              {w.transactions.map((t) => {
                const out = t.kind === "WITHDRAWAL" || t.kind === "DEBIT" || t.kind === "PROMO_DEBIT";
                return (
                  <li key={t.id} className="flex justify-between gap-2 py-2 t-body">
                    <span className="min-w-0 break-words">{t.reason}<span className="block t-meta text-ink-600">{new Date(t.at).toLocaleString()}{t.kind.startsWith("PROMO") ? " · promo credit" : ""}</span></span>
                    <span className="shrink-0 font-semibold tabular-nums">{out ? "−" : "+"}{cedis(t.amountMinor)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Section>
    </div>
  );
}
