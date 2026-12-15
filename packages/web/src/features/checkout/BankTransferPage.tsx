import { useState } from "react";
import { Link } from "react-router";
import { BANK_ACCOUNT, BANK_TRANSFER_WARNINGS } from "../../lib/bank";

/**
 * Standalone "pay by bank transfer" panel: the merchant's receiving-account details with copy buttons. It asks
 * the buyer for no banking credentials — it only shows where to send money and what reference to quote. The real
 * checkout will fold this in with the order's amount and reference, and an admin confirms the transfer arrived
 * before the order is marked paid (bank transfers have no provider to auto-verify them).
 */

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the browser refused the clipboard */
    }
  };
  return (
    <div>
      <span className="t-meta text-ink-600">{label}</span>
      <div className="mt-1 flex items-stretch gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md bg-surface-alt px-3 py-2 font-mono text-sm text-ink-900">{value}</code>
        <button type="button" onClick={() => void copy()} className="shrink-0 rounded-md bg-pink px-3 py-2 t-body font-semibold text-white">
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

export function BankTransferPage() {
  return (
    <div className="mx-auto max-w-md px-4 py-6">
      <header className="mb-4">
        <h1 className="t-display text-ink-900">Pay by bank transfer</h1>
        <p className="t-body text-ink-600">Send your order total to the account below from your banking app, then your order is confirmed once the transfer arrives.</p>
      </header>

      <div className="space-y-4 rounded-card border border-hairline bg-surface p-4">
        <CopyField label="Bank" value={BANK_ACCOUNT.bankName} />
        <CopyField label="Account name" value={BANK_ACCOUNT.accountName} />
        <CopyField label="Account number" value={BANK_ACCOUNT.accountNumber} />
        {BANK_ACCOUNT.branch ? <CopyField label="Branch / sort code" value={BANK_ACCOUNT.branch} /> : null}

        <ul className="space-y-1.5 rounded-md bg-amber-50 p-3 t-meta text-amber-900">
          {BANK_TRANSFER_WARNINGS.map((w) => (
            <li key={w} className="flex gap-2"><span aria-hidden="true">⚠️</span><span>{w}</span></li>
          ))}
        </ul>
      </div>

      <Link to="/" className="mt-4 inline-block t-body text-ink-600 underline">Back to shopping</Link>
    </div>
  );
}
