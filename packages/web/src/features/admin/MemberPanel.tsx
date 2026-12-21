/** One member's account, as staff work on it. Every figure is read from that member's own records. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useBlocker } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { ADMIN_ROLES, ROLE_LABELS, can, type AdminUserDetail, type SupportConversationDto, type WalletDepositDto, type WalletRequestDto, type WalletSummary, type WalletTx } from "@lazaada/shared";
import { api } from "../../lib/api";
import { cedis } from "../../lib/cedis";
import { useAuth } from "../../providers/AuthProvider";
import { ErrorCard } from "../../components/ui/States";
import { Icon } from "../../components/ui/Icon";
import { inputCls } from "./cells";

const TABS = ["Profile", "Money", "Adjustments", "Tickets", "Audit"] as const;
type Tab = (typeof TABS)[number];
interface MemberWallet { summary: WalletSummary; transactions: WalletTx[]; requests: WalletRequestDto[]; deposits: WalletDepositDto[] }

const box = "rounded-xl border border-[#E5E7EB] bg-white";
const btn = "inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:px-4";
const plain = `${btn} border border-[#E5E7EB] bg-white text-gray-900 hover:bg-gray-50`;
const dark = `${btn} bg-gray-900 text-white hover:bg-gray-700`;
const noteSave = "inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-[#9CA3AF] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#8B95A5] disabled:cursor-not-allowed disabled:bg-[#9CA3AF] disabled:text-white";
const field = `${inputCls} mt-1 w-full bg-white`;
const label = "text-[11px] font-semibold uppercase tracking-wide text-gray-500";

const joined = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
const when = (v: string | null | undefined, none = "—") => (v ? joined.format(new Date(v)) : none);
const KIND: Record<WalletTx["kind"], string> = { DEPOSIT: "Deposit", WITHDRAWAL: "Withdrawal", CREDIT: "Credit", DEBIT: "Debit", PROMO_CREDIT: "Promo credit", PROMO_DEBIT: "Promo debit" };
const isOut = (k: WalletTx["kind"]) => k === "WITHDRAWAL" || k === "DEBIT" || k === "PROMO_DEBIT";
const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : "Action failed");

/** A small question over the panel. Escape and "Cancel" both say no. */
function Confirm({ title, children, yes, danger, busy, onYes, onNo }: { title: string; children?: ReactNode; yes: string; danger?: boolean; busy?: boolean; onYes: () => void; onNo: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onNo(); }} className="m-auto w-[min(92vw,26rem)] rounded-xl border border-[#E5E7EB] bg-white p-5 text-left text-gray-900 shadow-2xl backdrop:bg-black/40">
      <h4 className="text-base font-bold">{title}</h4>
      {children ? <div className="mt-2 space-y-2 text-sm text-gray-600">{children}</div> : null}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={plain} onClick={onNo}>Cancel</button>
        <button type="button" disabled={busy} className={danger ? `${btn} bg-red-600 text-white hover:bg-red-700` : dark} onClick={onYes}>{yes}</button>
      </div>
    </dialog>
  );
}

function Card({ title, value, sub, testId }: { title: string; value: string; sub?: string; testId: string }) {
  return (
    <div className={`${box} p-3`} data-testid={testId}>
      <p className={label}>{title}</p>
      <p className="mt-1 break-words text-lg font-bold tabular-nums">{value}</p>
      {sub ? <p className="text-xs text-gray-500">{sub}</p> : null}
    </div>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt className={label}>{name}</dt>
      <dd className="mt-1 break-words text-sm text-gray-900">{children}</dd>
    </div>
  );
}

export function MemberPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { user: me } = useAuth();
  const qc = useQueryClient();
  const role = me?.adminRole ?? null;
  const mayManage = can(role, "customers:manage");
  const mayMoney = can(role, "wallet:manage");
  const mayRoles = can(role, "admins:manage");

  const detail = useQuery({ queryKey: ["admin", "users", "detail", id], queryFn: () => api<AdminUserDetail>(`/admin/users/${id}`) });
  const d = detail.data;
  const [tab, setTab] = useState<Tab>("Profile");
  const wallet = useQuery({ queryKey: ["admin", "users", "wallet", id], queryFn: () => api<MemberWallet>(`/admin/users/${id}/wallet`), enabled: tab === "Money" || tab === "Adjustments" });
  const tickets = useQuery({ queryKey: ["admin", "users", "tickets", id], queryFn: () => api<{ items: SupportConversationDto[] }>(`/admin/users/${id}/tickets`), enabled: tab === "Tickets" });
  const note = useQuery({ queryKey: ["admin", "users", "note", id], queryFn: () => api<{ note: string; updatedAt: string | null }>(`/admin/users/${id}/note`), enabled: mayManage });

  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Runs one change, then reloads what it may have altered. Returns whether it worked. */
  const act = async (done: string, fn: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true); setErr(null); setMsg(null);
    try { await fn(); await qc.invalidateQueries({ queryKey: ["admin"] }); setMsg(done); return true; }
    catch (e) { setErr(errorText(e)); return false; }
    finally { setBusy(false); }
  };
  const send = (path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) => api(`/admin/users/${id}${path}`, { method, body });

  // ---- the note: what is typed is kept until it is saved or knowingly discarded
  const [draft, setDraft] = useState<string | null>(null);
  const dirty = draft !== null && draft !== (note.data?.note ?? "");
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // ---- which form or question is open
  const [open, setOpen] = useState<"wallet" | "edit" | "suspend" | "reactivate" | "disable" | "delete" | "reset" | null>(null);
  const [reason, setReason] = useState("");
  const close = () => { setOpen(null); setReason(""); };
  const [money, setMoney] = useState({ direction: "CREDIT", bucket: "CASH", amount: "", reason: "", key: "", review: false });
  const openWallet = () => { setMoney({ direction: "CREDIT", bucket: "CASH", amount: "", reason: "", key: crypto.randomUUID(), review: false }); setOpen("wallet"); };
  const [edit, setEdit] = useState({ firstName: "", lastName: "", username: "", phone: "", locale: "" });
  const openEdit = () => { if (d) setEdit({ firstName: d.firstName ?? "", lastName: d.lastName ?? "", username: d.username, phone: d.phone ?? "", locale: d.locale }); setOpen("edit"); };
  const [roleDraft, setRoleDraft] = useState<string | null>(null);
  // a box shows what was just clicked while the server saves it, and the saved truth afterwards
  const [saving, setSaving] = useState<{ canDeposit?: boolean; canWithdraw?: boolean }>({});

  const isSelf = d?.id === me?.id;
  const gone = Boolean(d?.deletedAt);
  const amountOk = /^\d{1,7}(\.\d{1,2})?$/.test(money.amount) && Number(money.amount) > 0;
  const pesewas = amountOk ? Math.round(Number(money.amount) * 100) : 0;
  const bucketNow = d ? (money.bucket === "PROMO" ? d.wallet.promoMinor : d.wallet.balanceMinor) : 0;
  const bucketAfter = bucketNow + (money.direction === "CREDIT" ? pesewas : -pesewas);
  const roleValue = roleDraft ?? (d?.isAdmin ? d.adminRole ?? "" : "");

  const submitAdjustment = () =>
    void act(`Wallet ${money.direction === "CREDIT" ? "credited" : "debited"} with ${cedis(pesewas)}.`, () =>
      send("/wallet/adjustments", "POST", { direction: money.direction, bucket: money.bucket, amount: money.amount, reason: money.reason.trim(), key: money.key }),
    ).then((ok) => ok && close());

  const changeStatus = (status: "SUSPENDED" | "DISABLED" | "ACTIVE") =>
    void act(`User marked ${status.toLowerCase()}.`, () => send("/status", "PATCH", { status, reason: reason.trim() || undefined })).finally(close);

  const moneyTab = () => {
    if (wallet.isError) return <ErrorCard onRetry={() => void wallet.refetch()} />;
    if (!wallet.data) return <p className="text-sm text-gray-600">Loading wallet…</p>;
    const s = wallet.data.summary;
    const rows = wallet.data.transactions.filter((t) => tab === "Money" || (t.kind !== "DEPOSIT" && t.kind !== "WITHDRAWAL"));
    const waiting = wallet.data.requests.filter((r) => r.status === "PENDING");
    return (
      <>
        {tab === "Money" ? (
          <>
            <section aria-label="Financial summary" className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Card testId="card-balance" title="Balance" value={cedis(s.balanceMinor)} />
              <Card testId="card-deposits" title="Deposits" value={cedis(s.depositsMinor)} />
              <Card testId="card-withdrawals" title="Withdrawals" value={cedis(s.withdrawalsMinor)} />
              <Card testId="card-promo" title="Promo credit" value={cedis(s.promoMinor)} sub="Not withdrawable" />
            </section>
            <p className="text-sm text-gray-600">Held for withdrawal <strong className="text-gray-900">{cedis(s.heldMinor)}</strong></p>
            <section aria-label="Waiting requests" className={`${box} divide-y divide-[#E5E7EB]`}>
              <p className={`${label} px-3 py-2`}>Requests waiting ({waiting.length})</p>
              {waiting.length === 0 ? <p className="px-3 py-3 text-sm text-gray-500">No requests are waiting.</p> : waiting.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 break-words">{r.kind === "DEPOSIT" ? "Deposit" : "Withdrawal"} <strong>{cedis(r.amountMinor)}</strong> · {r.reference} · {when(r.createdAt)}</span>
                  <button type="button" disabled={!mayMoney || busy} className={dark} onClick={() => void act("Request approved and recorded.", () => send(`/wallet/requests/${r.id}/decision`, "POST", { approve: true }))}>Approve</button>
                  <button type="button" disabled={!mayMoney || busy} className={plain} onClick={() => void act("Request rejected.", () => send(`/wallet/requests/${r.id}/decision`, "POST", { approve: false }))}>Reject</button>
                </div>
              ))}
              {waiting.length ? <p className="px-3 py-2 text-xs text-gray-500">Approve only after you have confirmed the money was received or sent. The app moves no money.</p> : null}
            </section>
            {wallet.data.deposits.length > 0 ? (
              <section aria-label="Crypto deposits" className={`${box} divide-y divide-[#E5E7EB]`}>
                <p className={`${label} px-3 py-2`}>Crypto deposits ({wallet.data.deposits.filter((x) => x.status === "REVIEW").length} waiting for you)</p>
                {wallet.data.deposits.map((x) => (
                  <div key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1 break-words"><strong>{cedis(x.amountMinor)}</strong> · {x.status.toLowerCase()} · {x.received} {x.asset} received on {x.network} · {x.reference} · {when(x.createdAt)}{x.note ? <span className="block text-gray-500">{x.note}</span> : null}</span>
                    {x.status === "REVIEW" ? (
                      <>
                        <button type="button" disabled={!mayMoney || isSelf || busy} className={dark} onClick={() => void act("Deposit credited.", () => send(`/wallet/deposits/${x.id}/decision`, "POST", { approve: true }))}>Credit {cedis(x.amountMinor)}</button>
                        <button type="button" disabled={!mayMoney || isSelf || busy} className={plain} onClick={() => void act("Deposit closed.", () => send(`/wallet/deposits/${x.id}/decision`, "POST", { approve: false }))}>Close</button>
                      </>
                    ) : null}
                  </div>
                ))}
                <p className="px-3 py-2 text-xs text-gray-500">Paid deposits are credited by themselves. One that waits brought money late, or not as agreed: check it in ZazaPay before you credit it.</p>
              </section>
            ) : null}
          </>
        ) : null}
        {rows.length === 0 ? <p className="text-sm text-gray-500">{tab === "Money" ? "No transactions yet." : "No adjustments have been made to this wallet."}</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-sm">
              <caption className="sr-only">{tab === "Money" ? "Transaction history" : "Wallet adjustments"}</caption>
              <thead><tr className="text-left text-gray-500"><th className="py-1 pr-3">When</th><th className="py-1 pr-3">Type</th><th className="py-1 pr-3">Amount</th><th className="py-1 pr-3">Reason</th><th className="py-1">By</th></tr></thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id} className="border-t border-[#E5E7EB] align-top">
                    <td className="whitespace-nowrap py-1.5 pr-3">{when(t.at)}</td>
                    <td className="py-1.5 pr-3">{KIND[t.kind]}</td>
                    <td className={`whitespace-nowrap py-1.5 pr-3 font-semibold tabular-nums ${isOut(t.kind) ? "text-red-700" : "text-green-700"}`}>{isOut(t.kind) ? "−" : "+"}{cedis(t.amountMinor)}</td>
                    <td className="break-words py-1.5 pr-3">{t.reason}</td>
                    <td className="break-all py-1.5">{t.by}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
  };

  const ticketsTab = () => {
    if (tickets.isError) return <ErrorCard onRetry={() => void tickets.refetch()} />;
    if (!tickets.data) return <p className="text-sm text-gray-600">Loading conversations…</p>;
    if (tickets.data.items.length === 0) return <p className="text-sm text-gray-500">This member has not contacted support.</p>;
    return (
      <ul className="divide-y divide-[#E5E7EB] rounded-xl border border-[#E5E7EB]">
        {tickets.data.items.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-2 p-3 text-sm">
            <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{t.subject}</span><span className="block truncate text-xs text-gray-500">{t.reference} · {t.status.toLowerCase().replace(/_/g, " ")} · {t.lastMessage}</span></span>
            <Link to={`/admin/support?c=${t.id}`} className="rounded-lg border border-[#E5E7EB] px-3 py-1.5 font-semibold hover:bg-gray-50">Open in Support Centre</Link>
          </li>
        ))}
      </ul>
    );
  };


  const profileTab = (u: AdminUserDetail) => (
    <>
      <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        <div className="space-y-5">
          <Fact name="Phone">{u.phone || "Not recorded"}</Fact>
          <Fact name="Wallet ID">{u.walletCode}</Fact>
          <Fact name="Status">{u.deletedAt ? "deleted" : u.status.toLowerCase()}{u.statusReason ? <span className="text-gray-500"> ({u.statusReason})</span> : null}</Fact>
          <Fact name="Last sign-in">{when(u.lastLoginAt, "Not recorded")}</Fact>
          <Fact name="Name">{[u.firstName, u.lastName].filter(Boolean).join(" ") || "Not recorded"}</Fact>
        </div>
        <div className="space-y-5">
          <Fact name="Email">{u.email || "Not recorded"}</Fact>
          <Fact name="Username">{u.username}</Fact>
          <Fact name="Role">{u.isAdmin ? (u.adminRole ? ROLE_LABELS[u.adminRole] : "admin") : "member"}</Fact>
          <Fact name="Joined">{when(u.createdAt)}</Fact>
          <Fact name="Pending requests">{u.pendingRequests}</Fact>
        </div>
      </dl>

      <section aria-label="Username and password" className={`${box} space-y-3 p-4`}>
        <dl className="space-y-3">
          <Fact name="Username">{u.username}</Fact>
          <Fact name="Password">Cannot be viewed. Use Reset Password.</Fact>
        </dl>
        <button type="button" disabled={!mayManage || busy || gone} className={plain} onClick={() => setOpen("reset")}>Reset password</button>
        <p className="text-xs text-gray-500">
          Last link sent: {when(u.reset.lastRequestedAt, "never")}{u.reset.lastDeliveryStatus ? ` (${u.reset.lastDeliveryStatus.toLowerCase()})` : ""}. Last reset completed: {when(u.reset.lastUsedAt, "never")}.
          {u.reset.hasActiveToken ? ` A link is active until ${when(u.reset.activeTokenExpiresAt)}.` : ""}
        </p>
      </section>
    </>
  );

  const accessSection = (u: AdminUserDetail) => (
    <section className={`${box} space-y-3 p-4`}>
      <h4 className={label}>Role and access</h4>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Role" className={`${inputCls} min-w-[14rem] bg-white`} disabled={!mayRoles || isSelf || gone} value={roleValue} onChange={(e) => setRoleDraft(e.target.value)}>
          <option value="">No admin access</option>
          {ADMIN_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
        </select>
        <button type="button" className={plain} disabled={!mayRoles || isSelf || busy || gone} onClick={() => void act("Role/access updated.", () => send("/role", "PATCH", roleValue ? { isAdmin: true, role: roleValue } : { isAdmin: false })).then((ok) => ok && setRoleDraft(null))}>Save role</button>
        {isSelf ? <span className="text-xs text-gray-500">You cannot change your own role.</span> : null}
      </div>
      <div className="flex flex-wrap gap-2 pt-1">
        <button type="button" className={plain} disabled={!mayManage || busy || gone} onClick={() => void act("Sessions revoked for this user.", () => send("/revoke-sessions", "POST"))}>Revoke sessions</button>
        <button type="button" className={plain} disabled={!mayManage || busy || gone || !u.hasPassword} onClick={() => void act("Sessions revoked and the account flagged for a password change.", () => send("/force-password-change", "POST"))}>Force password change</button>
        <button type="button" className={plain} disabled={!mayManage || isSelf || gone || u.status === "DISABLED"} onClick={() => setOpen("disable")}>Disable</button>
        {u.deletedAt ? (
          <button type="button" className={plain} disabled={!mayManage || busy} onClick={() => void act("User restored.", () => send("/restore", "POST"))}>Restore</button>
        ) : (
          <button type="button" className={`${plain} !border-red-300 !text-red-700`} disabled={!mayManage || isSelf} onClick={() => setOpen("delete")}>Delete (soft)</button>
        )}
      </div>
    </section>
  );

  const auditTab = (u: AdminUserDetail) => (
    <>
      {accessSection(u)}
      <section className={`${box} p-4`}>
        <h4 className="text-sm font-bold">Recent sign-ins</h4>
        {u.recentLogins.length === 0 ? <p className="mt-2 text-sm text-gray-500">No sign-ins recorded.</p> : (
          <div className="mt-2 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead><tr className="text-left text-gray-500"><th className="py-1 pr-3">When</th><th className="py-1 pr-3">IP address</th><th className="py-1 pr-3">Location</th><th className="py-1">Device</th></tr></thead>
              <tbody>
                {u.recentLogins.map((l, i) => (
                  <tr key={`${l.at}-${i}`} className="border-t border-[#E5E7EB] align-top">
                    <td className="whitespace-nowrap py-1 pr-3">{when(l.at)}</td><td className="py-1 pr-3 font-mono text-xs">{l.ip ?? "—"}</td><td className="py-1 pr-3">{l.location ?? "—"}</td><td className="py-1">{l.device}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className={`${box} p-4`}>
        <h4 className="text-sm font-bold">Staff actions on this account</h4>
        {u.recentSecurityActions.length === 0 ? <p className="mt-2 text-sm text-gray-500">No staff actions recorded.</p> : (
          <div className="mt-2 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead><tr className="text-left text-gray-500"><th className="py-1 pr-3">When</th><th className="py-1 pr-3">Staff</th><th className="py-1 pr-3">Action</th><th className="py-1">Result</th></tr></thead>
              <tbody>
                {u.recentSecurityActions.map((a) => (
                  <tr key={a.id} className="border-t border-[#E5E7EB] align-top">
                    <td className="whitespace-nowrap py-1 pr-3">{when(a.at)}</td><td className="break-all py-1 pr-3">{a.admin}</td><td className="break-all py-1 pr-3 font-mono text-xs">{a.action}</td><td className="py-1">{a.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );

  // on the page body: inside the admin frame it would sit under the phone's bottom bar
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 sm:p-4" role="dialog" aria-modal="true" aria-label="User details">
      <div className="flex h-full max-h-full w-full max-w-3xl flex-col overflow-hidden bg-white font-[Inter,system-ui,sans-serif] text-gray-900 shadow-2xl sm:h-auto sm:max-h-[calc(100vh-2rem)] sm:rounded-2xl">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E5E7EB] bg-white px-4 py-4 sm:px-6">
          <h3 className="min-w-0 truncate text-xl font-extrabold text-black sm:text-2xl" data-testid="member-name">{d?.username ?? "Member"}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#E5E7EB] bg-white text-gray-500 transition-colors hover:bg-gray-50 hover:text-gray-700"><Icon name="close" size={18} /></button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
          {detail.isLoading ? <p className="text-sm text-gray-600">Loading member…</p> : null}
          {detail.isError ? <ErrorCard onRetry={() => void detail.refetch()} /> : null}
          {msg ? <p className="rounded-xl bg-green-50 px-3 py-2 text-sm text-green-800" role="status">{msg}</p> : null}
          {err ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">{err}</p> : null}

          {d ? (
            <>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={!mayMoney || isSelf || gone} onClick={openWallet} className={`${btn} bg-[#FACC15] text-black hover:bg-[#F5B800]`}><Icon name="wallet" size={16} />Adjust wallet</button>
                {d.status === "ACTIVE" ? (
                  <button type="button" disabled={!mayManage || isSelf || gone} onClick={() => setOpen("suspend")} className={`${btn} bg-[#FEE2E2] text-[#DC2626] hover:bg-red-200`}><Icon name="ban" size={16} />Suspend</button>
                ) : (
                  <button type="button" disabled={!mayManage || gone} onClick={() => setOpen("reactivate")} className={`${btn} bg-green-100 text-green-800 hover:bg-green-200`}><Icon name="check" size={16} />Reactivate</button>
                )}
                <button type="button" disabled={!mayManage || gone} onClick={openEdit} className={plain}><Icon name="pencil" size={16} />Edit profile</button>
              </div>

              {open === "wallet" ? (
                <form aria-label="Adjust wallet" className={`${box} space-y-3 p-4`} onSubmit={(e) => { e.preventDefault(); if (amountOk && money.reason.trim().length >= 3) setMoney((m) => ({ ...m, review: true })); }}>
                  <h4 className="font-bold">Adjust wallet</h4>
                  {money.review ? (
                    <>
                      <p className="text-sm text-gray-700" data-testid="adjust-review">
                        {money.direction === "CREDIT" ? "Credit" : "Debit"} <strong>{cedis(pesewas)}</strong> {money.direction === "CREDIT" ? "to" : "from"} {d.username}'s {money.bucket === "PROMO" ? "promo credit" : "balance"}: {cedis(bucketNow)} → <strong>{cedis(bucketAfter)}</strong>. Reason: {money.reason.trim()}.
                      </p>
                      <p className="text-xs text-gray-500">This records the entry in the member's history. It does not send or collect any money.</p>
                      <div className="flex gap-2">
                        <button type="button" className={plain} onClick={() => setMoney((m) => ({ ...m, review: false }))}>Back</button>
                        <button type="button" disabled={busy} className={dark} onClick={submitAdjustment}>Confirm adjustment</button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <label className="text-sm">Type<select className={field} value={money.direction} onChange={(e) => setMoney({ ...money, direction: e.target.value })}><option value="CREDIT">Credit</option><option value="DEBIT">Debit</option></select></label>
                        <label className="text-sm">Applies to<select className={field} value={money.bucket} onChange={(e) => setMoney({ ...money, bucket: e.target.value })}><option value="CASH">Balance</option><option value="PROMO">Promo credit</option></select></label>
                        <label className="text-sm">Amount (GH₵)<input className={field} inputMode="decimal" required pattern="\d{1,7}(\.\d{1,2})?" value={money.amount} onChange={(e) => setMoney({ ...money, amount: e.target.value.trim() })} /></label>
                      </div>
                      <label className="block text-sm">Reason<input className={field} required minLength={3} maxLength={300} value={money.reason} onChange={(e) => setMoney({ ...money, reason: e.target.value })} /></label>
                      <div className="flex gap-2"><button type="button" className={plain} onClick={close}>Cancel</button><button type="submit" className={dark}>Review adjustment</button></div>
                    </>
                  )}
                </form>
              ) : null}

              {open === "edit" ? (
                <form
                  aria-label="Edit profile"
                  className={`${box} space-y-3 p-4`}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const { username, ...rest } = edit;
                    void act("User profile updated.", () => send("/profile", "PATCH", { ...rest, ...(username !== d.username ? { username } : {}) })).then((ok) => ok && close());
                  }}
                >
                  <h4 className="font-bold">Edit profile</h4>
                  <p className="text-xs text-gray-500">The email address belongs to the sign-in account and is not changed here.</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="text-sm">First name<input className={field} maxLength={60} value={edit.firstName} onChange={(e) => setEdit({ ...edit, firstName: e.target.value })} /></label>
                    <label className="text-sm">Last name<input className={field} maxLength={60} value={edit.lastName} onChange={(e) => setEdit({ ...edit, lastName: e.target.value })} /></label>
                    <label className="text-sm">Username<input className={field} maxLength={30} value={edit.username} onChange={(e) => setEdit({ ...edit, username: e.target.value })} /></label>
                    <label className="text-sm">Phone<input className={field} maxLength={30} value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></label>
                    <label className="text-sm">Locale<input className={field} minLength={2} maxLength={20} value={edit.locale} onChange={(e) => setEdit({ ...edit, locale: e.target.value })} /></label>
                  </div>
                  <div className="flex gap-2"><button type="button" className={plain} onClick={close}>Cancel</button><button type="submit" disabled={busy} className={dark}>Save profile</button></div>
                </form>
              ) : null}

              <fieldset className={`${box} flex flex-wrap gap-x-8 gap-y-3 p-4`} disabled={!mayManage || busy || gone}>
                <legend className={`${label} px-1.5`}>Permissions</legend>
                {([["canDeposit", "Can make deposits"], ["canWithdraw", "Can request withdrawals"]] as const).map(([key, text]) => (
                  <label key={key} className="flex items-center gap-2 text-sm font-medium text-gray-900">
                    <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={saving[key] ?? d[key]} onChange={(e) => { const on = e.target.checked; setSaving({ [key]: on }); void act(`${text}: ${on ? "on" : "off"}.`, () => send("/permissions", "PATCH", { [key]: on })).finally(() => setSaving({})); }} />
                    {text}
                  </label>
                ))}
              </fieldset>

              {mayManage ? (
                <section className={`${box} space-y-3 p-4`}>
                  <h4 className="text-sm font-bold text-gray-900"><label htmlFor="member-note">Internal note (members never see this)</label></h4>
                  {note.isError ? <ErrorCard onRetry={() => void note.refetch()} /> : (
                    <>
                      <textarea id="member-note" rows={3} maxLength={5000} disabled={note.isLoading} placeholder={note.isLoading ? "Loading note…" : "Only staff who manage accounts can read this."} className={`${inputCls} w-full resize-y bg-white`} value={draft ?? note.data?.note ?? ""} onChange={(e) => setDraft(e.target.value)} />
                      <div className="flex flex-wrap items-center gap-3">
                        <button type="button" disabled={busy || !dirty} className={noteSave} onClick={() => void act("Note saved.", () => send("/note", "PUT", { note: draft })).then((ok) => ok && setDraft(null))}>Save note</button>
                        <span className="text-xs text-gray-500">{dirty ? "Not saved yet" : note.data?.updatedAt ? `Saved ${when(note.data.updatedAt)}` : ""}</span>
                      </div>
                    </>
                  )}
                </section>
              ) : null}

              <div role="tablist" aria-label="Member sections" className="flex gap-0.5 overflow-x-auto border-b border-[#E5E7EB] pb-2 sm:gap-1">
                {TABS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    id={`tab-${t}`}
                    aria-selected={tab === t}
                    aria-controls="member-tabpanel"
                    onClick={() => setTab(t)}
                    className={`min-h-10 shrink-0 rounded-full px-2.5 py-2 text-sm font-semibold transition-colors sm:px-4 ${tab === t ? "bg-[#FEF3C7] text-[#78350F]" : "text-gray-500 hover:bg-gray-50 hover:text-gray-700"}`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <div role="tabpanel" id="member-tabpanel" aria-labelledby={`tab-${tab}`} className="space-y-4">
                {tab === "Profile" ? profileTab(d) : tab === "Money" || tab === "Adjustments" ? moneyTab() : tab === "Tickets" ? ticketsTab() : auditTab(d)}
              </div>
            </>
          ) : null}
        </div>
      </div>

      {d && (open === "suspend" || open === "disable" || open === "reactivate") ? (
        <Confirm
          title={`${open === "suspend" ? "Suspend" : open === "disable" ? "Disable" : "Reactivate"} ${d.username}?`}
          yes={open === "suspend" ? "Suspend member" : open === "disable" ? "Disable member" : "Reactivate member"}
          danger={open !== "reactivate"}
          busy={busy}
          onNo={close}
          onYes={() => changeStatus(open === "suspend" ? "SUSPENDED" : open === "disable" ? "DISABLED" : "ACTIVE")}
        >
          <p>{open !== "reactivate" ? "They are signed out at once and cannot sign in until reactivated." : "They can sign in again."}</p>
          <label className="block">Reason (optional)<input className={field} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        </Confirm>
      ) : null}
      {d && open === "delete" ? (
        <Confirm title={`Delete ${d.username}?`} yes="Delete member" danger busy={busy} onNo={close} onYes={() => void act("User deleted (soft delete).", () => send("", "DELETE", { confirm: true, reason: reason.trim() || undefined })).finally(close)}>
          <p>They are signed out and disabled. Their records are kept and the account can be restored.</p>
          <label className="block">Reason (optional)<input className={field} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        </Confirm>
      ) : null}
      {d && open === "reset" ? (
        <Confirm title={`Reset ${d.username}'s password?`} yes="Send reset" busy={busy} onNo={close} onYes={() => void act("Password reset sent to the member's email.", () => send("/password-reset", "POST", {})).finally(close)}>
          <p>An email goes to {d.email || "the member (no email is on file, so this will be refused)"} with a link or code that works once and expires. You never see the password.</p>
        </Confirm>
      ) : null}
      {blocker.state === "blocked" ? (
        <Confirm title="Discard the unsaved note?" yes="Discard note" danger onNo={() => blocker.reset()} onYes={() => { setDraft(null); blocker.proceed(); }}>
          <p>The note has changes that were not saved.</p>
        </Confirm>
      ) : null}
    </div>,
    document.body,
  );
}
