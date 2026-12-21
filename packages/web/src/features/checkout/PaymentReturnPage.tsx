import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { UsdtCheckoutPanel } from "./UsdtCheckoutPanel";
import { CoinPicker, ZazapayPanel } from "./ZazapayPanel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PaymentAttemptStatus, PaymentAttemptView, ZazapayCoin } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { EmptyState, ErrorCard } from "../../components/ui/States";
import { PaymentSuccess } from "../../components/ui/PaymentSuccess";

const TERMINAL: PaymentAttemptStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED", "REORGED"];
const isTerminal = (s: PaymentAttemptStatus | undefined): boolean => s !== undefined && TERMINAL.includes(s);

/** One result screen. */
const Shell = ({ attempt, title, body, tone, children }: { attempt: PaymentAttemptView; title: string; body: string; tone: "ok" | "bad" | "wait"; children?: React.ReactNode }) => (
  <div className="mx-auto max-w-[430px] px-4 py-10 text-center" role="status" aria-live="polite" data-testid="payment-return" data-status={attempt.status}>
    <h1 className={`t-display ${tone === "ok" ? "text-accent-green" : tone === "bad" ? "text-mall" : "text-ink-900"}`}>{title}</h1>
    <p className="t-body mt-2 text-ink-600">{body}</p>
    <p className="t-price mt-3">${attempt.amount}</p>
    {attempt.charge ? <p className="t-meta text-ink-600">Charged as {attempt.charge.currency} {attempt.charge.amount}</p> : null}
    <div className="mt-4 flex flex-col items-center gap-2">{children}</div>
  </div>
);

/**
 * Where Stripe, PayPal or Paystack sends the shopper back to (success and "back" links both land here), and where a USDT
 * buyer returns from My orders to paste their transaction ID. A ZazaPay payment is shown here from the start. It never trusts the address
 * it was opened with: it asks the API, which asks the provider (and, for an approved PayPal payment, collects it), and
 * shows what the provider says.
 */
export function PaymentReturnPage() {
  useDocumentTitle("Your payment");
  const [params, setParams] = useSearchParams();
  // a provider may add its own text after ours, so take only the id
  const attemptId = /^[0-9a-f-]{36}/i.exec(params.get("attempt") ?? "")?.[0] ?? "";
  const cameBack = params.get("cancelled") === "1";
  const qc = useQueryClient();
  const [coin, setCoin] = useState<ZazapayCoin | null>(null);

  const check = useQuery({
    queryKey: ["payment-attempt", "return", attemptId],
    queryFn: () => api<PaymentAttemptView>(`/payments/attempts/${attemptId}/refresh`, { method: "POST" }),
    enabled: attemptId.length > 0,
    refetchInterval: (q) => {
      const now = q.state.data as PaymentAttemptView | undefined;
      // Paystack limits how often it may be asked, and tells us by itself when the payment arrives
      return isTerminal(now?.status) ? false : now?.provider === "PAYSTACK" ? 10_000 : now?.provider === "USDT_TRC20" || now?.provider === "ZAZAPAY" ? 15_000 : 4000;
    },
    retry: false,
  });
  const attempt = check.data;

  // Once it is settled, anything that shows orders or the cart should look again.
  useEffect(() => {
    if (!attempt || !isTerminal(attempt.status)) return;
    void qc.invalidateQueries({ queryKey: ["orders"] });
    void qc.invalidateQueries({ queryKey: ["cart"] });
  }, [attempt, qc]);

  const cancel = useMutation({
    mutationFn: () => api<PaymentAttemptView>(`/payments/attempts/${attemptId}/cancel`, { method: "POST" }),
    onSuccess: (row) => qc.setQueryData(["payment-attempt", "return", attemptId], row),
  });

  const submitTxid = useMutation({
    mutationFn: (txid: string) => api<PaymentAttemptView>(`/payments/attempts/${attemptId}/txid`, { method: "POST", body: { txid } }),
    onSuccess: (row) => qc.setQueryData(["payment-attempt", "return", attemptId], row),
  });

  const again = useMutation({
    mutationFn: async () => {
      if (!attempt) throw new Error("No payment to repeat");
      return api<PaymentAttemptView>(`/orders/${attempt.orderId}/payments`, {
        method: "POST",
        body: {
          provider: attempt.provider,
          ...(attempt.stripeMethod ? { stripeMethod: attempt.stripeMethod } : {}),
          ...(attempt.paypalMethod ? { paypalMethod: attempt.paypalMethod } : {}),
          ...(attempt.zazapay ? { coin: coin ?? attempt.zazapay.coin } : {}),
          idempotencyKey: crypto.randomUUID(),
        },
      });
    },
    onSuccess: (row) => {
      if (row.redirectUrl && /^https?:\/\//i.test(row.redirectUrl)) window.location.assign(row.redirectUrl);
      else if (row.usdt || row.zazapay) setParams({ attempt: row.id });
    },
  });

  if (!attemptId) return <EmptyState title="There is no payment to show." action={{ label: "My orders", to: "/orders" }} />;
  if (check.isError) return <ErrorCard onRetry={() => void check.refetch()} />;
  if (!attempt) return <div className="mx-auto max-w-[430px] px-4 py-10"><div className="skeleton h-40 rounded-card" aria-hidden="true" /></div>;

  const who = attempt.provider === "PAYPAL" ? "PayPal" : attempt.provider === "PAYSTACK" ? "Paystack" : attempt.provider === "USDT_TRC20" ? "The network" : attempt.provider === "ZAZAPAY" ? "ZazaPay" : "Stripe";
  const usdt = attempt.provider === "USDT_TRC20";
  const zaza = attempt.zazapay;
  const crypto_ = attempt.stripeMethod === "crypto" || attempt.paypalMethod === "crypto";

  if (attempt.status === "SUCCEEDED") {
    return (
      <div className="mx-auto max-w-[430px] px-4 py-10 text-center" role="status" aria-live="polite" data-testid="payment-return" data-status={attempt.status}>
        <PaymentSuccess decorative size={92} className="mb-1" />
        <h1 className="t-display text-accent-green">Payment received</h1>
        <p className="t-body mt-2 text-ink-600">Thank you. Your order is confirmed and the shop has been told to get it ready.</p>
        <p className="t-price mt-3">${attempt.amount}</p>
        {attempt.charge ? <p className="t-meta text-ink-600">Charged as {attempt.charge.currency} {attempt.charge.amount}</p> : null}
        <div className="mt-5 flex flex-col items-center gap-2">
          <Link to={`/orders/${attempt.orderId}/receipt`} className="rounded-pill bg-pink px-6 py-2.5 font-semibold text-white">View receipt</Link>
          <Link to="/orders" className="t-body text-ink-600 underline underline-offset-2">My orders</Link>
        </div>
      </div>
    );
  }

  if (attempt.status === "UNDER_REVIEW") {
    return (
      <Shell attempt={attempt} tone="wait" title="We are checking your payment" body={`${who} received a payment that came late or did not match your order, so a person is checking it. Please do not pay again; your order updates when it is settled.`}>
        <Link to="/orders" className="rounded-pill bg-pink px-6 py-2.5 font-semibold text-white">My orders</Link>
      </Shell>
    );
  }

  if (attempt.status === "FAILED" || attempt.status === "EXPIRED" || attempt.status === "CANCELLED" || attempt.status === "REORGED") {
    const title = attempt.status === "CANCELLED" ? "Payment cancelled" : attempt.status === "EXPIRED" ? "The payment timed out" : "Payment didn't go through";
    return (
      <Shell attempt={attempt} tone="bad" title={title} body={attempt.failure?.message ?? (zaza ? "Your order is saved. If you already sent the crypto, do not send it again: contact us and we will match it to your order." : usdt ? "Your order is saved. If you already sent the USDT, do not send it again: continue and paste your transaction ID." : "Your order is saved. You can try paying again.")}>
        {zaza ? <CoinPicker value={coin ?? zaza.coin} onChange={setCoin} /> : null}
        <button type="button" onClick={() => again.mutate()} disabled={again.isPending} className="rounded-pill bg-accent-orange px-6 py-2.5 font-semibold text-white disabled:opacity-60">
          {again.isPending ? "Opening…" : usdt ? "Continue with USDT" : "Try paying again"}
        </button>
        {again.isError ? <p role="alert" className="t-meta text-mall">{again.error.message}</p> : null}
        {zaza ? <Link to={`/support?order=${attempt.orderId}`} className="t-body text-ink-600 underline underline-offset-2">Contact us about this order</Link> : null}
        <Link to="/orders" className="t-body text-ink-600 underline underline-offset-2">My orders</Link>
      </Shell>
    );
  }

  if (attempt.usdt) {
    return (
      <div className="mx-auto max-w-[430px] px-4 py-10 text-center" data-testid="payment-return" data-status={attempt.status}>
        <h1 className="t-display text-ink-900">Pay with USDT</h1>
        <p className="t-body mt-2 text-ink-600">Send the exact USDT amount to the address below, then paste your transaction ID to confirm.</p>
        <UsdtCheckoutPanel
          attempt={attempt}
          submitting={submitTxid.isPending}
          polling={check.isFetching}
          error={submitTxid.error?.message ?? null}
          onSubmit={(txid) => submitTxid.mutate(txid)}
          onRefresh={() => void check.refetch()}
        />
        <Link to="/orders" className="mt-4 inline-block t-body text-ink-600 underline underline-offset-2">My orders</Link>
      </div>
    );
  }

  if (zaza?.address) {
    return (
      <div className="mx-auto max-w-[430px] px-4 py-10 text-center" data-testid="payment-return" data-status={attempt.status}>
        <h1 className="t-display text-ink-900">Pay with {zaza.asset}</h1>
        <p className="t-body mt-2 text-ink-600">Send the amount below for your ${attempt.amount} order.</p>
        <ZazapayPanel payment={{ ...zaza, address: zaza.address }} polling={check.isFetching} onRefresh={() => void check.refetch()} />
        <div className="mt-4 flex flex-col items-center gap-2">
          <Link to="/orders" className="t-body text-ink-600 underline underline-offset-2">My orders</Link>
          {Number(zaza.received) > 0 ? (
            <Link to={`/support?order=${attempt.orderId}`} className="t-body text-ink-600 underline underline-offset-2">Get help with this payment</Link>
          ) : (
            <button type="button" onClick={() => window.confirm("Have you sent the crypto already? If you have, do not cancel. Cancel only if nothing was sent.") && cancel.mutate()} disabled={cancel.isPending} className="t-body text-ink-600 underline underline-offset-2">Cancel or change network</button>
          )}
          {cancel.isError ? <p role="alert" className="t-meta text-mall">{cancel.error.message}</p> : null}
        </div>
      </div>
    );
  }

  // Still open at Stripe. Either they left the page without paying, or they paid and we are waiting to hear.
  if (cameBack) {
    return (
      <Shell attempt={attempt} tone="wait" title="You have not paid yet" body="Your order is saved. Continue to the secure payment page, or cancel this payment.">
        {attempt.redirectUrl ? (
          <a href={attempt.redirectUrl} className="rounded-pill bg-accent-orange px-6 py-2.5 font-semibold text-white" data-testid="continue-to-pay">Continue to secure payment</a>
        ) : null}
        <button type="button" onClick={() => cancel.mutate()} disabled={cancel.isPending} className="t-body text-ink-600 underline underline-offset-2">Cancel payment</button>
        {cancel.isError ? <p role="alert" className="t-meta text-mall">{cancel.error.message}</p> : null}
        <Link to="/orders" className="t-meta text-ink-600 underline underline-offset-2">Pay later from My orders</Link>
      </Shell>
    );
  }
  return (
    <Shell
      attempt={attempt}
      tone="wait"
      title="Confirming your payment"
      body={crypto_ ? "Crypto payments can take a few minutes to confirm on the network. You can leave this page; your order updates by itself." : `${who} is confirming your payment. This page updates by itself.`}
    >
      <p className="t-meta text-ink-400">{check.isFetching ? "Checking…" : `Waiting for ${who}.`}</p>
      {attempt.redirectUrl ? <a href={attempt.redirectUrl} className="t-body text-ink-600 underline underline-offset-2">Not paid yet? Continue to secure payment</a> : null}
      <Link to="/orders" className="t-meta text-ink-600 underline underline-offset-2">My orders</Link>
    </Shell>
  );
}
