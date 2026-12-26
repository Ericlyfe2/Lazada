import { Link } from "react-router";
import type { VoucherView } from "@lazaada/shared";
import { useClaimVoucher, useVouchers } from "../../lib/vouchers";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { useAuth } from "../../providers/AuthProvider";
import { EmptyState, ErrorCard, Section } from "../../components/ui/States";

const pill = "inline-block rounded-pill px-5 py-2 t-body font-semibold";
const until = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** What the shopper can do with it now, in one control or one line. */
function Action({ v }: { v: VoucherView }) {
  const { user } = useAuth();
  const claim = useClaimVoucher();
  switch (v.state) {
    case "OPEN":
      return user ? (
        <>
          <button type="button" onClick={() => claim.mutate(v.id)} disabled={claim.isPending} aria-label={`Claim ${v.name}`} className={`${pill} bg-pink text-white disabled:opacity-60`}>{claim.isPending ? "Claiming…" : "Claim"}</button>
          {claim.isError ? <p role="alert" className="t-meta mt-1 text-mall">{claim.error.message}</p> : null}
        </>
      ) : <Link to="/login?next=/vouchers" aria-label={`Sign in to claim ${v.name}`} className={`${pill} bg-pink text-white`}>Sign in to claim</Link>;
    case "READY": return <Link to="/cart" aria-label={`Use ${v.name} at checkout`} className={`${pill} border border-pink text-pink`}>Use at checkout</Link>;
    case "HELD": return <Link to="/orders?view=to_pay" className="t-body font-semibold text-pink underline underline-offset-2">On an order you haven&apos;t paid for</Link>;
    case "USED": return v.orderId ? <Link to={`/orders/${v.orderId}/receipt`} className="t-body underline underline-offset-2">Used on order {v.orderId.slice(0, 8).toUpperCase()}</Link> : null;
    case "GONE": return <p className="t-body text-ink-600">All claimed</p>;
    case "PAUSED": return <p className="t-body text-ink-600">Not accepted right now</p>;
    case "ENDED": return <p className="t-body text-ink-600">Ended before it was used</p>;
  }
}

function List({ title, items }: { title: string; items: VoucherView[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-4">
      <h2 className="t-title">{title}</h2>
      <ul aria-label={title} className="mt-1 divide-y divide-hairline border-y border-hairline">
        {items.map((v) => {
          const over = v.state === "USED" || v.state === "ENDED" || v.state === "GONE" || v.state === "PAUSED";
          return (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              <div className="min-w-0 flex-1 basis-52">
                <p className={`t-price ${over ? "text-ink-600" : "text-pink"}`}>{v.discount.formatted} off</p>
                <p className="t-body font-semibold [overflow-wrap:anywhere]">{v.name}</p>
                <p className="t-meta text-ink-600">On {v.minOrder.formatted} or more of items. {v.state === "ENDED" ? "Ended" : "Ends"} {until(v.endsAt)}.</p>
              </div>
              <div className="shrink-0"><Action v={v} /></div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function VouchersPage() {
  useDocumentTitle("Vouchers");
  const q = useVouchers();
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load the vouchers." />;
  if (!q.data) return <div className="p-2" aria-hidden="true"><div className="skeleton h-32 rounded-card" /></div>;
  const of = (...states: VoucherView["state"][]) => q.data.items.filter((v) => states.includes(v.state));
  const mine = of("READY", "HELD", "PAUSED");
  const open = of("OPEN", "GONE");
  const past = of("USED", "ENDED");
  return (
    <Section className="p-4 lg:p-6">
      <h1 className="t-display">Vouchers</h1>
      {mine.length + open.length === 0 ? (
        <EmptyState title="You don't have any available vouchers." body="When Lazaada gives one out, you can claim it here." action={{ label: "See reduced products", to: "/search?deals=true" }} />
      ) : (
        <p className="t-body mt-1 max-w-prose text-ink-600">Claim a voucher, then choose it on the Review step at checkout. Each one works once, and an order takes one voucher. If you send something back, you get what you paid for it after the voucher.</p>
      )}
      <List title="Yours" items={mine} />
      <List title="To claim" items={open} />
      <List title="Used and ended" items={past} />
    </Section>
  );
}
