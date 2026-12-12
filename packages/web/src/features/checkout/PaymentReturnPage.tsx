import { useEffect } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PaymentAttemptStatus, PaymentAttemptView } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { EmptyState, ErrorCard } from "../../components/ui/States";

const TERMINAL: PaymentAttemptStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED", "REORGED"];
const isTerminal = (s: PaymentAttemptStatus | undefined): boolean => s !== undefined && TERMINAL.includes(s);

/**
 * Where Stripe sends the shopper back to (success and "back" links both land here). It never trusts the address it was
 * opened with: it asks the API, which asks Stripe, and shows what Stripe says.
 */
export function PaymentReturnPage() {
  useDocumentTitle("Your payment");
  const [params] = useSearchParams();
  const attemptId = params.get("attempt") ?? "";
  const cameBack = params.get("cancelled") === "1";
  const qc = useQueryClient();

  const check = useQuery({
    queryKey: ["payment-attempt", "return", attemptId],
    queryFn: () => api<PaymentAttemptView>(`/payments/attempts/${attemptId}/refresh`, { method: "POST" }),
    enabled: attemptId.length > 0,
    refetchInterval: (q) => (isTerminal((q.state.data as PaymentAttemptView | undefined)?.status) ? false : 4000),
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

  const again = useMutation({
    mutationFn: async () => {
      if (!attempt) throw new Error("No payment to repeat");
      return api<PaymentAttemptView>(`/orders/${attempt.orderId}/payments`, {
        method: "POST",
        body: { provider: "STRIPE", stripeMethod: attempt.stripeMethod ?? "card", idempotencyKey: crypto.randomUUID() },
      });
    },
    onSuccess: (row) => {
      if (row.redirectUrl && /^https?:\/\//i.test(row.redirectUrl)) window.location.assign(row.redirectUrl);
    },
  });

  if (!attemptId) return <EmptyState title="There is no payment to show." action={{ label: "My orders", to: "/orders" }} />;
  if (check.isError) return <ErrorCard onRetry={() => void check.refetch()} />;
  if (!attempt) return <div className="mx-auto max-w-[430px] px-4 py-10"><div className="skeleton h-40 rounded-card" aria-hidden="true" /></div>;

  const crypto_ = attempt.stripeMethod === "crypto";
  const Shell = ({ title, body, tone, children }: { title: string; body: string; tone: "ok" | "bad" | "wait"; children?: React.ReactNode }) => (
    <div className="mx-auto max-w-[430px] px-4 py-10 text-center" role="status" aria-live="polite" data-testid="payment-return" data-status={attempt.status}>
      <h1 className={`t-display ${tone === "ok" ? "text-accent-green" : tone === "bad" ? "text-mall" : "text-ink-900"}`}>{title}</h1>
      <p className="t-body mt-2 text-ink-600">{body}</p>
      <p className="t-price mt-3">${attempt.amount}</p>
      <div className="mt-4 flex flex-col items-center gap-2">{children}</div>
    </div>
  );

  if (attempt.status === "SUCCEEDED") {
    return (
      <Shell tone="ok" title="Payment received" body="Thank you. Your order is confirmed and the shop has been told to get it ready.">
        <Link to={`/orders/${attempt.orderId}/receipt`} className="rounded-pill bg-pink px-6 py-2.5 font-semibold text-white">View receipt</Link>
        <Link to="/orders" className="t-body text-ink-600 underline underline-offset-2">My orders</Link>
      </Shell>
    );
  }

  if (attempt.status === "UNDER_REVIEW") {
    return (
      <Shell tone="wait" title="We are checking your payment" body="The amount Stripe received did not match your order, so a person is reviewing it. You will not be charged twice.">
        <Link to="/orders" className="rounded-pill bg-pink px-6 py-2.5 font-semibold text-white">My orders</Link>
      </Shell>
    );
  }

  if (attempt.status === "FAILED" || attempt.status === "EXPIRED" || attempt.status === "CANCELLED" || attempt.status === "REORGED") {
    const title = attempt.status === "CANCELLED" ? "Payment cancelled" : attempt.status === "EXPIRED" ? "The payment timed out" : "Payment didn't go through";
    return (
      <Shell tone="bad" title={title} body={attempt.failure?.message ?? "Your order is saved. You can try paying again."}>
        <button type="button" onClick={() => again.mutate()} disabled={again.isPending} className="rounded-pill bg-accent-orange px-6 py-2.5 font-semibold text-white disabled:opacity-60">
          {again.isPending ? "Opening…" : "Try paying again"}
        </button>
        {again.isError ? <p role="alert" className="t-meta text-mall">{again.error.message}</p> : null}
        <Link to="/orders" className="t-body text-ink-600 underline underline-offset-2">My orders</Link>
      </Shell>
    );
  }

  // Still open at Stripe. Either they left the page without paying, or they paid and we are waiting to hear.
  if (cameBack) {
    return (
      <Shell tone="wait" title="You have not paid yet" body="Your order is saved. Continue to the secure payment page, or cancel this payment.">
        {attempt.redirectUrl ? (
          <a href={attempt.redirectUrl} className="rounded-pill bg-accent-orange px-6 py-2.5 font-semibold text-white" data-testid="continue-to-stripe">Continue to secure payment</a>
        ) : null}
        <button type="button" onClick={() => cancel.mutate()} disabled={cancel.isPending} className="t-body text-ink-600 underline underline-offset-2">Cancel payment</button>
        {cancel.isError ? <p role="alert" className="t-meta text-mall">{cancel.error.message}</p> : null}
        <Link to="/orders" className="t-meta text-ink-600 underline underline-offset-2">Pay later from My orders</Link>
      </Shell>
    );
  }
  return (
    <Shell
      tone="wait"
      title="Confirming your payment"
      body={crypto_ ? "Stablecoin payments can take a few minutes to confirm on the network. You can leave this page; your order updates by itself." : "Stripe is confirming your payment. This page updates by itself."}
    >
      <p className="t-meta text-ink-400">{check.isFetching ? "Checking…" : "Waiting for Stripe."}</p>
      {attempt.redirectUrl ? <a href={attempt.redirectUrl} className="t-body text-ink-600 underline underline-offset-2">Not paid yet? Continue to secure payment</a> : null}
      <Link to="/orders" className="t-meta text-ink-600 underline underline-offset-2">My orders</Link>
    </Shell>
  );
}
