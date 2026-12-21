import { useState } from "react";
import { ZAZAPAY_COINS, type ZazapayCoin, type ZazapayPaymentView } from "@lazaada/shared";
import { QrCode } from "../../components/ui/QrCode";

/** The coin and network a customer will send. Both matter: the same coin on another network does not arrive. */
export function CoinPicker({ value, onChange }: { value: ZazapayCoin; onChange: (coin: ZazapayCoin) => void }) {
  return (
    <div className="text-left">
      <label htmlFor="zaza-coin" className="t-meta mb-1 block font-semibold">Coin and network</label>
      <select id="zaza-coin" value={value} onChange={(e) => onChange(e.target.value as ZazapayCoin)} className="w-full rounded-md border border-hairline bg-surface px-3 py-2 t-body outline-none focus:border-pink">
        {(["USDT", "USDC"] as const).map((asset) => (
          <optgroup key={asset} label={asset}>
            {Object.entries(ZAZAPAY_COINS).filter(([, c]) => c.asset === asset).map(([id, c]) => <option key={id} value={id}>{c.asset} on {c.network}</option>)}
          </optgroup>
        ))}
      </select>
      <p className="t-meta mt-1 text-ink-600">Choose the network your wallet or exchange will send on.</p>
    </div>
  );
}

/** Where to send the coins, how many, and what has arrived so far. It asks for nothing: ZazaPay sees the transfer itself. */
export function ZazapayPanel({ payment, purpose = "order", polling, onRefresh }: { payment: ZazapayPaymentView & { address: string }; purpose?: "order" | "deposit"; polling: boolean; onRefresh: () => void }) {
  const [copied, setCopied] = useState<"address" | "amount" | null>(null);
  const copy = async (what: "address" | "amount") => {
    try {
      await navigator.clipboard.writeText(what === "address" ? payment.address : payment.remaining);
      setCopied(what);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      /* clipboard refused: the text can still be selected */
    }
  };
  const part = Number(payment.received) > 0;

  return (
    <div className="mx-auto mt-4 max-w-[380px] rounded-card border border-hairline bg-surface p-4 text-left">
      {part ? (
        <p role="status" data-testid="zaza-part" className="t-body mb-3 rounded-md bg-pink-soft p-3 text-ink-900">
          {payment.received} {payment.asset} has arrived. Send the remaining {payment.remaining} {payment.asset} to the same address.
        </p>
      ) : null}
      <div className="flex flex-col items-center gap-1">
        <QrCode value={payment.address} size={168} label={`${payment.asset} address on ${payment.network}`} />
        <p className="t-price mt-1" data-testid="zaza-amount">{payment.remaining} {payment.asset}</p>
        <button type="button" onClick={() => void copy("amount")} className="t-meta font-semibold text-pink underline">{copied === "amount" ? "Amount copied" : "Copy amount"}</button>
        <p className="t-body font-semibold">on {payment.network}</p>
      </div>
      <div className="mt-3 flex items-stretch gap-2">
        <code data-testid="zaza-address" className="min-w-0 flex-1 break-all rounded-md bg-surface-alt px-3 py-2 font-mono text-sm text-ink-900">{payment.address}</code>
        <button type="button" onClick={() => void copy("address")} className="shrink-0 rounded-md bg-pink px-3 py-2 t-body font-semibold text-white">{copied === "address" ? "Copied" : "Copy"}</button>
      </div>
      <ul className="mt-3 list-disc space-y-1.5 rounded-md bg-amber-50 p-3 pl-7 t-meta text-amber-900">
        <li>Send only {payment.asset}, and only on {payment.network}. Anything else may be lost.</li>
        <li>The full {payment.remaining} {payment.asset} must arrive. If your wallet or exchange takes a fee, add it on top.</li>
        <li>This address is for this {purpose} only.</li>
      </ul>
      <p className="t-meta mt-3 text-ink-600">{purpose === "order" ? "Your order is confirmed by itself when the money arrives, usually within minutes. You can leave this page and come back from My orders." : "Your wallet is updated by itself when the money arrives, usually within minutes. You can leave this page and come back."}</p>
      <button type="button" onClick={onRefresh} disabled={polling} className="mt-2 w-full t-body text-ink-600 underline underline-offset-2 disabled:opacity-60">{polling ? "Checking…" : "I have sent it, check now"}</button>
    </div>
  );
}
