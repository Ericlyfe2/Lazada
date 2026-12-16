import { useState } from "react";
import type { PaymentAttemptView } from "@lazaada/shared";
import { QrCode } from "../../components/ui/QrCode";

/**
 * The in-checkout USDT (TRC-20) panel: shows the exact amount, the merchant's Tron address (with a QR and a copy
 * button), and a field for the buyer to paste their transaction ID after paying. It asks for no wallet, key or
 * secret — only the public transaction hash of a payment the buyer has already sent.
 */
export function UsdtCheckoutPanel({
  attempt,
  submitting,
  polling,
  error,
  onSubmit,
  onRefresh,
}: {
  attempt: PaymentAttemptView;
  submitting: boolean;
  polling: boolean;
  error: string | null;
  onSubmit: (txid: string) => void;
  onRefresh: () => void;
}) {
  const u = attempt.usdt;
  const [txid, setTxid] = useState(u?.txid ?? "");
  const [copied, setCopied] = useState<"address" | "amount" | null>(null);
  if (!u) return null;

  const copy = async (what: "address" | "amount") => {
    try {
      await navigator.clipboard.writeText(what === "address" ? u.address : u.amountUsdt);
      setCopied(what);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      /* clipboard refused */
    }
  };

  const confirming = Boolean(u.txid) && (attempt.status === "PENDING" || attempt.status === "UNDER_REVIEW");
  const valid = /^[0-9a-fA-F]{64}$/.test(txid.trim());

  return (
    <div className="mx-auto mt-4 max-w-[380px] text-left">
      <div className="rounded-card border border-hairline bg-surface p-4">
        <div className="flex flex-col items-center gap-2">
          <QrCode value={u.address} size={168} label="USDT TRC-20 receiving address" />
          <p className="t-price" data-testid="usdt-amount">{u.amountUsdt} USDT</p>
          <button type="button" onClick={() => void copy("amount")} className="t-meta font-semibold text-pink underline">
            {copied === "amount" ? "Amount copied" : "Copy amount"}
          </button>
          <p className="t-meta text-ink-600">{u.network}</p>
        </div>

        <div className="mt-3">
          <span className="t-meta text-ink-600">Send to this Tron (TRC-20) address</span>
          <div className="mt-1 flex items-stretch gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-surface-alt px-3 py-2 font-mono text-sm text-ink-900">{u.address}</code>
            <button type="button" onClick={() => void copy("address")} className="shrink-0 rounded-md bg-pink px-3 py-2 t-body font-semibold text-white">
              {copied === "address" ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        <ul className="mt-3 space-y-1.5 rounded-md bg-amber-50 p-3 t-meta text-amber-900">
          <li className="flex gap-2"><span aria-hidden="true">⚠️</span><span>Send only USDT on the Tron (TRC-20) network. Other coins, or USDT on another network, will be lost.</span></li>
          <li className="flex gap-2"><span aria-hidden="true">✓</span><span>The amount that arrives must be exactly {u.amountUsdt} USDT, with every decimal: it is how we know the payment is yours. If your wallet or exchange takes a fee, add it on top. Your order is confirmed after {u.requiredConfirmations} confirmations.</span></li>
        </ul>

        <div className="mt-4">
          <label htmlFor="usdt-txid" className="t-meta mb-1 block font-semibold">After paying, paste your transaction ID (TxID)</label>
          <input
            id="usdt-txid"
            value={txid}
            onChange={(e) => setTxid(e.target.value)}
            placeholder="64-character transaction hash"
            spellCheck={false}
            autoCapitalize="none"
            className="w-full rounded-md border border-hairline px-3 py-2 font-mono text-sm outline-none focus:border-pink"
          />
          <button
            type="button"
            onClick={() => onSubmit(txid.trim())}
            disabled={submitting || !valid}
            className="mt-2 w-full rounded-pill bg-accent-orange px-6 py-2.5 font-semibold text-white disabled:opacity-60"
          >
            {submitting ? "Checking…" : confirming ? "Check again" : "Confirm payment"}
          </button>
          {error ? <p role="alert" className="t-meta mt-1 text-mall">{error}</p> : null}
        </div>

        {confirming ? (
          <p className="t-meta mt-3 text-ink-600" role="status" aria-live="polite">
            {attempt.instructions ?? "Confirming your transfer on-chain — this can take a few minutes."}{" "}
            {u.explorerUrl ? <a href={u.explorerUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-pink underline">View on Tronscan</a> : null}
          </p>
        ) : null}

        <button type="button" onClick={onRefresh} disabled={polling} className="mt-3 w-full t-body text-ink-600 underline underline-offset-2 disabled:opacity-60">
          {polling ? "Checking…" : "Refresh status"}
        </button>
      </div>
    </div>
  );
}
