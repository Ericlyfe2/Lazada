/** Adding money to the wallet with USDT or USDC. ZazaPay confirms it; nothing on this screen can change a balance. */
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { WalletDepositDto, WalletDepositStatus, WalletDepositsView, ZazapayCoin } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";
import { cedis } from "../../lib/cedis";
import { Section } from "../../components/ui/States";
import { CoinPicker, ZazapayPanel } from "../checkout/ZazapayPanel";

const WORDS: Record<WalletDepositStatus, string> = {
  PENDING: "waiting for payment", PROCESSING: "part received", SUCCESSFUL: "added", FAILED: "failed", CANCELLED: "cancelled", EXPIRED: "expired", REVIEW: "being checked", REJECTED: "closed",
};
const say = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");

export function CryptoDeposit({ canDeposit }: { canDeposit: boolean }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const list = useQuery({ queryKey: ["wallet", user?.id, "deposits"], queryFn: () => api<WalletDepositsView>("/wallet/deposits") });
  const [amount, setAmount] = useState("");
  const [coin, setCoin] = useState<ZazapayCoin>("USDT_TRON");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [shown, setShown] = useState<string | null>(null);

  const items = list.data?.items ?? [];
  const current = items.find((d) => d.id === shown);
  // after a change the balance and the history may be different too
  const reload = () => qc.invalidateQueries({ queryKey: ["wallet"] });

  const start = useMutation({
    mutationFn: () => api<WalletDepositDto>("/wallet/deposits", { method: "POST", body: { amount, coin, key } }),
    onSuccess: async (d) => { setAmount(""); await reload(); setShown(d.id); },
    onSettled: () => setKey(crypto.randomUUID()),
  });
  const cancel = useMutation({ mutationFn: (id: string) => api(`/wallet/deposits/${id}/cancel`, { method: "POST", body: {} }), onSettled: reload });
  // Looks at ZazaPay while an address is on screen.
  const check = useQuery({
    queryKey: ["wallet", user?.id, "deposit-check", current?.payment ? current.id : null],
    enabled: Boolean(current?.payment),
    refetchInterval: 15_000,
    queryFn: async () => {
      const d = await api<WalletDepositDto>(`/wallet/deposits/${current!.id}/refresh`, { method: "POST", body: {} });
      if (d.status !== current!.status || d.received !== current!.received) await Promise.all([list.refetch(), qc.invalidateQueries({ queryKey: ["wallet", user?.id], exact: true })]);
      return d;
    },
  });

  if (!list.data || (!list.data.available && items.length === 0)) return null;

  const submit = (e: FormEvent) => { e.preventDefault(); start.mutate(); };

  return (
    <Section>
      <div className="space-y-2 p-3">
        <h2 className="t-title">Add money with crypto</h2>
        {current?.payment?.address ? (
          <div data-testid="deposit-open">
            <p className="t-body text-ink-600">{cedis(current.amountMinor)} will be added to your wallet when the full amount arrives. Send it before {new Date(current.expiresAt).toLocaleString()}; later than that, our team checks it first.</p>
            <ZazapayPanel payment={{ ...current.payment, address: current.payment.address }} purpose="deposit" polling={check.isFetching} onRefresh={() => void check.refetch()} />
            {check.isError ? <p role="alert" className="mt-2 t-body text-mall">{say(check.error)}</p> : null}
            {cancel.isError ? <p role="alert" className="mt-2 t-body text-mall">{say(cancel.error)}</p> : null}
            <div className="mt-2 flex justify-center gap-4 t-body text-ink-600">
              <button type="button" className="underline" onClick={() => setShown(null)}>Back</button>
              {current.status === "PENDING" ? <button type="button" className="underline" disabled={cancel.isPending} onClick={() => { if (window.confirm("Cancel this deposit? Only do this if you have not sent anything.")) cancel.mutate(current.id); }}>Cancel this deposit</button> : null}
            </div>
          </div>
        ) : (
          <>
            {current ? <p role="status" data-testid="deposit-result" className="rounded-card bg-surface-alt px-3 py-2 t-body">{current.status === "SUCCESSFUL" ? `${cedis(current.amountMinor)} was added to your wallet.` : `This deposit is ${WORDS[current.status]}. ${current.note ?? ""}`}</p> : null}
            {list.data.available && canDeposit ? (
              <form onSubmit={submit} className="space-y-2" aria-label="Crypto deposit">
                <p className="t-meta text-ink-600">The smallest deposit is worth about 50 US dollars. Wallet money cannot be used at checkout; to take it out, ask for a withdrawal below.</p>
                <label className="block t-meta font-semibold">Amount to add (GH₵)
                  <input className="mt-1 w-full rounded-badge border border-hairline bg-surface px-2 py-2 t-body" required inputMode="decimal" pattern="\d{1,7}(\.\d{1,2})?" value={amount} onChange={(e) => setAmount(e.target.value.trim())} />
                </label>
                <CoinPicker value={coin} onChange={setCoin} />
                {start.isError ? <p role="alert" className="rounded-card bg-red-50 px-3 py-2 t-body text-red-800">{say(start.error)}</p> : null}
                <button type="submit" disabled={start.isPending} className="rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white disabled:opacity-50">{start.isPending ? "Getting an address…" : "Get an address"}</button>
              </form>
            ) : null}
          </>
        )}
        {items.length > 0 ? (
          <ul aria-label="Crypto deposits" className="divide-y divide-hairline">
            {items.map((d) => (
              <li key={d.id} className="flex justify-between gap-2 py-2 t-body">
                <span className="min-w-0 break-words">{cedis(d.amountMinor)} with {d.asset}<span className="block t-meta text-ink-600">{new Date(d.createdAt).toLocaleString()} · {d.reference.slice(0, 12)}</span></span>
                {d.payment && d.id !== shown ? <button type="button" className="shrink-0 font-semibold text-pink underline" onClick={() => setShown(d.id)}>{d.status === "PROCESSING" ? "Send the rest" : "Pay"}</button> : <span className="shrink-0 font-semibold">{WORDS[d.status]}</span>}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Section>
  );
}
