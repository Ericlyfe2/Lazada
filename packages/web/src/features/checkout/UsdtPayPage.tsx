import { useState } from "react";
import { Link } from "react-router";
import { QrCode } from "../../components/ui/QrCode";
import { USDT_TRC20_ADDRESS, USDT_NETWORK_LABEL, USDT_WARNINGS } from "../../lib/crypto";

/**
 * Standalone "pay with USDT" panel: the merchant's TRC-20 receiving address, a copy button and a QR to
 * scan. It asks the buyer for nothing — no wallet, no key — it only shows where to send payment. The real
 * checkout will fold this in and confirm the incoming transfer on-chain.
 */
export function UsdtPayPage() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(USDT_TRC20_ADDRESS);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the browser refused the clipboard */
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-6">
      <header className="mb-4">
        <h1 className="t-display text-ink-900">Pay with USDT</h1>
        <p className="t-body text-ink-600">{USDT_NETWORK_LABEL}</p>
      </header>

      <div className="rounded-card border border-hairline bg-surface p-4">
        <div className="flex flex-col items-center gap-3">
          <QrCode value={USDT_TRC20_ADDRESS} size={200} label="USDT TRC-20 receiving address" />
          <p className="t-meta text-ink-600">Scan with your wallet, or copy the address below.</p>
        </div>

        <div className="mt-4">
          <span className="t-meta text-ink-500">Receiving address (Tron / TRC-20)</span>
          <div className="mt-1 flex items-stretch gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-surface-alt px-3 py-2 font-mono text-sm text-ink-900">{USDT_TRC20_ADDRESS}</code>
            <button
              type="button"
              onClick={() => void copy()}
              className="shrink-0 rounded-md bg-pink px-3 py-2 t-body font-semibold text-white"
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        <ul className="mt-4 space-y-1.5 rounded-md bg-amber-50 p-3 t-meta text-amber-900">
          {USDT_WARNINGS.map((w) => (
            <li key={w} className="flex gap-2"><span aria-hidden="true">⚠️</span><span>{w}</span></li>
          ))}
        </ul>
      </div>

      <Link to="/" className="mt-4 inline-block t-body text-ink-600 underline">Back to shopping</Link>
    </div>
  );
}
