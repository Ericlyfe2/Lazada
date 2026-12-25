/** The smaller pages behind the Account page's money rows: rewards, vouchers and ways to pay. */
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { minorToDecimalString, type PaymentMethodsPayload, type RewardsPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { cedis } from "../../lib/cedis";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { useAuth } from "../../providers/AuthProvider";
import { Icon } from "../../components/ui/Icon";
import { EmptyState, ErrorCard, Section } from "../../components/ui/States";

const Loading = () => <div className="p-2" aria-hidden="true"><div className="skeleton h-32 rounded-card" /></div>;

export function RewardsPage() {
  useDocumentTitle("Rewards");
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["rewards", user?.id], queryFn: () => api<RewardsPayload>("/me/rewards"), enabled: Boolean(user), staleTime: 0 });
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load your rewards." />;
  if (!q.data) return <Loading />;
  return (
    <Section className="p-4 lg:p-6">
      <h1 className="t-display">Rewards</h1>
      <p className="t-meta mt-3 text-ink-600">Promo credit</p>
      <p className="t-display" data-testid="rewards-credit">{cedis(q.data.promoMinor)}</p>
      <p className="t-body mt-1 max-w-prose text-ink-600">Our team adds promo credit to an account. It cannot be withdrawn, and checkout does not take it yet.</p>
      <h2 className="t-title mt-5">History</h2>
      {q.data.items.length === 0 ? <p className="t-body text-ink-600">No credit has been added to your account.</p> : (
        <ul className="divide-y divide-hairline" aria-label="Promo credit history">
          {q.data.items.map((t) => (
            <li key={t.id} className="flex justify-between gap-2 py-2.5 t-body">
              <span className="min-w-0 break-words">{t.reason}<span className="block t-meta text-ink-600">{new Date(t.at).toLocaleString()}</span></span>
              <span className="shrink-0 font-semibold tabular-nums">{t.kind === "PROMO_DEBIT" ? "−" : "+"}{cedis(t.amountMinor)}</span>
            </li>
          ))}
        </ul>
      )}
      <Link to="/wallet" className="t-body mt-4 inline-block font-semibold text-pink">Open my wallet</Link>
    </Section>
  );
}

/** Lazaada issues no vouchers yet, so nobody has one. The page says so instead of listing offers that checkout would refuse. */
export function VouchersPage() {
  useDocumentTitle("Vouchers");
  return (
    <Section>
      <h1 className="t-display px-4 pt-4">Vouchers</h1>
      <EmptyState title="You don't have any available vouchers." body="Lazaada has not given out vouchers yet, and checkout has no place to use one." action={{ label: "See reduced products", to: "/search?deals=true" }} />
    </Section>
  );
}

export function PaymentMethodsPage() {
  useDocumentTitle("Ways to pay");
  const q = useQuery({ queryKey: ["payment-methods"], queryFn: () => api<PaymentMethodsPayload>("/payments/methods"), staleTime: 60_000 });
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load the ways to pay." />;
  if (!q.data) return <Loading />;
  const open = q.data.methods.filter((m) => m.available);
  return (
    <Section className="p-4 lg:p-6">
      <h1 className="t-display">Ways to pay</h1>
      <p className="t-body mt-1 max-w-prose text-ink-600">You choose one of these at checkout. Prices are in US dollars, and we never store your card.</p>
      {open.length === 0 ? <EmptyState title="No way to pay is switched on right now." action={{ label: "Ask support", to: "/support" }} /> : (
        <ul className="mt-3 divide-y divide-hairline border-y border-hairline" aria-label="Ways to pay">
          {open.map((m) => (
            <li key={m.id} className="flex gap-3 py-3">
              <Icon name={m.online ? "pay" : "truck"} size={20} className="mt-0.5 shrink-0 text-pink" />
              <div className="min-w-0">
                <p className="t-body font-semibold">{m.label}</p>
                <p className="t-meta text-ink-600">{m.description}{m.minAmountMinor ? ` For orders of $${minorToDecimalString(BigInt(m.minAmountMinor), 2)} or more.` : ""}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Link to="/orders?view=to_pay" className="mt-4 inline-block rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white">Pay for an order</Link>
    </Section>
  );
}
