import { Link, useLocation } from "react-router";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { Section } from "../../components/ui/States";

/**
 * Parts of Lazaada that are named in the shop but do not run yet. Each page says exactly that and points at something that does
 * work. When one of them is built, its address stays and this entry goes.
 */
const PAGES: Record<string, { title: string; text: string; list?: string[]; to: string; label: string }> = {
  "/coins": { title: "Coins", text: "Coins have not opened. You have no coin balance, and nothing you buy earns or loses coins.", to: "/search?deals=true", label: "See reduced products" },
  "/live": { title: "Live", text: "No shop is live. Selling over live video has not opened on Lazaada, so there is nothing to watch here.", to: "/#flash-sale", label: "Go to the Flash Sale" },
  "/affiliates": { title: "Affiliates", text: "The affiliate programme has not opened. Sharing a product link works, but it does not earn you commission.", to: "/sell", label: "Sell your own products" },
  "/games": { title: "Games", text: "None of these can be played yet, and none of them gives out coins or vouchers.", list: ["Save More", "Merge Boss", "Candy Block", "GoGo Match", "Lazland"], to: "/search", label: "Browse products" },
};

export function NotOpenPage() {
  const { pathname } = useLocation();
  const page = PAGES[pathname]!; // the routes are made from the same four addresses
  useDocumentTitle(page.title);
  return (
    <Section className="p-4 lg:p-6" data-testid="not-open">
      <h1 className="t-display">{page.title} <span className="t-meta ml-1 rounded-badge bg-surface-alt px-1.5 py-0.5 align-middle text-ink-600">Not open yet</span></h1>
      <p className="t-body mt-2 max-w-prose text-ink-600">{page.text}</p>
      {page.list ? <ul className="mt-3 max-w-prose divide-y divide-hairline border-y border-hairline">{page.list.map((g) => <li key={g} className="t-body flex justify-between py-2.5 text-ink-600"><span className="font-semibold">{g}</span><span className="t-meta">Not open yet</span></li>)}</ul> : null}
      <Link to={page.to} className="mt-4 inline-block rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white">{page.label}</Link>
    </Section>
  );
}
