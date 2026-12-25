import type { ReactNode } from "react";
import { Link } from "react-router";

function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <article className="mx-auto w-full max-w-3xl bg-surface px-4 py-8 sm:px-8 md:my-6 md:rounded-2xl md:border md:border-hairline md:py-10">
      <p className="t-meta font-semibold uppercase tracking-[0.16em] text-pink">Lazaada</p>
      <h1 className="mt-1 text-[26px] font-bold leading-8 tracking-tight text-ink-900">{title}</h1>
      <p className="mt-1 t-meta text-ink-400">Last updated {updated}</p>
      <div className="legal mt-6 space-y-5 t-body leading-6 text-ink-600">{children}</div>
      <p className="mt-8 border-t border-hairline pt-5 t-meta text-ink-400">
        Questions? <Link to="/support" className="font-semibold text-pink">Message our support team</Link>.
      </p>
    </article>
  );
}

const H = ({ children }: { children: ReactNode }) => (
  <h2 className="t-title text-ink-900">{children}</h2>
);

/** A plain content page (About, FAQ) — the legal article shell without the "Last updated" line. */
function InfoPage({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <article className="mx-auto w-full max-w-3xl bg-surface px-4 py-8 sm:px-8 md:my-6 md:rounded-2xl md:border md:border-hairline md:py-10">
      <p className="t-meta font-semibold uppercase tracking-[0.16em] text-pink">Lazaada</p>
      <h1 className="mt-1 text-[26px] font-bold leading-8 tracking-tight text-ink-900">{title}</h1>
      {lead ? <p className="mt-2 t-body leading-6 text-ink-600">{lead}</p> : null}
      <div className="mt-6 space-y-6 t-body leading-6 text-ink-600">{children}</div>
      <p className="mt-8 border-t border-hairline pt-5 t-meta text-ink-400">
        Still need help? <Link to="/support" className="font-semibold text-pink">Message our support team</Link>.
      </p>
    </article>
  );
}

export function AboutPage() {
  return (
    <InfoPage
      title="About Lazaada"
      lead="Lazaada is an online marketplace connecting shoppers across the United States with independent, approved sellers. Every price is in US dollars, and every order is delivered to your door."
    >
      <section className="space-y-2">
        <H>How shopping works</H>
        <p>
          Browse or search for what you need, add it to your cart and check out. Pay securely online or choose to pay on
          delivery, then follow your order from <Link to="/orders" className="font-semibold text-pink">My orders</Link> all
          the way to your door.
        </p>
      </section>
      <section className="space-y-2">
        <H>Sellers you can trust</H>
        <p>
          Every shop is reviewed and approved before it can sell. Sellers must describe items honestly, keep stock accurate
          and ship promptly — and we step in when they fall short.
        </p>
      </section>
      <section className="space-y-2">
        <H>Secure payment</H>
        <p>
          Online payments are taken on the payment company&apos;s own secure page (Stripe, PayPal or Paystack), so your card
          details never pass through us. Crypto, where checkout offers it, is sent from your own wallet to an address from
          ZazaPay, and we never ask for your wallet password or recovery phrase. Bank transfer is on the way.
        </p>
      </section>
      <section className="space-y-2">
        <H>Sell on Lazaada</H>
        <p>
          Want to reach more customers? <Link to="/sell" className="font-semibold text-pink">Apply to open a shop</Link>, and
          once you&apos;re approved you can list products, manage stock and get paid out.
        </p>
      </section>
    </InfoPage>
  );
}

const FAQS: { q: string; a: ReactNode }[] = [
  { q: "How do I place an order?", a: <p>Add items to your cart, open the cart and check out. Enter your delivery address, pick a payment method and confirm. You&apos;ll get an order you can follow from <Link to="/orders" className="font-semibold text-pink">My orders</Link>.</p> },
  { q: "What payment methods can I use?", a: <p>Card, Apple Pay and Google Pay (via Stripe), PayPal, and Paystack. USDT or USDC (via ZazaPay) can be used on orders of $50 or more when checkout offers it. Bank transfer is coming soon. Available methods appear at checkout once they&apos;re switched on.</p> },
  { q: "Is my payment secure?", a: <p>Yes. Online payments happen on the payment company&apos;s own page, so Lazaada never sees your card number, PayPal password or crypto wallet. See our <Link to="/privacy" className="font-semibold text-pink">Privacy Policy</Link>.</p> },
  { q: "How long does delivery take?", a: <p>Usually 3–7 business days, depending on your location and the seller. Larger or made-to-order items can take longer, and that&apos;s noted before you buy. See <Link to="/shipping" className="font-semibold text-pink">Shipping &amp; Delivery</Link>.</p> },
  { q: "How do I track my order?", a: <p>Open <Link to="/orders" className="font-semibold text-pink">My orders</Link> and choose your order. When a courier is carrying your parcel you can follow them live on the map until it&apos;s delivered.</p> },
  { q: "Can I return something?", a: <p>Most items can be returned within 30 days if unused and in their original packaging. Refunds go back to your original payment method. See <Link to="/returns" className="font-semibold text-pink">Returns &amp; Refunds</Link>.</p> },
  { q: "How do I sell on Lazaada?", a: <p><Link to="/sell" className="font-semibold text-pink">Apply to open a shop</Link>. Once your shop is approved you can list products, manage stock and receive payouts.</p> },
  { q: "How do I contact support?", a: <p><Link to="/support" className="font-semibold text-pink">Message our support team</Link> with your order number and we&apos;ll help.</p> },
];

export function FaqPage() {
  return (
    <InfoPage title="Frequently asked questions" lead="Quick answers to what shoppers ask most. If yours isn't here, our support team is a message away.">
      <div className="space-y-2">
        {FAQS.map((f) => (
          <details key={f.q} className="group rounded-card border border-hairline bg-surface px-4 py-3">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 t-body font-semibold text-ink-900 marker:content-['']">
              {f.q}
              <span aria-hidden="true" className="shrink-0 text-xl leading-none text-ink-400 transition-transform group-open:rotate-45">+</span>
            </summary>
            <div className="mt-2 t-body leading-6 text-ink-600">{f.a}</div>
          </details>
        ))}
      </div>
    </InfoPage>
  );
}

export function TermsPage() {
  return (
    <LegalPage title="Terms of Service" updated="December 2026">
      <section className="space-y-2">
        <H>Using Lazaada</H>
        <p>
          Lazaada is a marketplace that connects shoppers in the United States with independent sellers. By creating an account you
          agree to give accurate details, keep your password private and use the platform lawfully.
        </p>
      </section>
      <section className="space-y-2">
        <H>Orders and payment</H>
        <p>
          Prices are listed and charged in US dollars (USD). A flat service fee of $6.00 is added once to every order and shown before you pay. Orders are confirmed once payment is received.
        </p>
        <p>You may cancel an order while it is still pending. Once a seller has shipped it, returns follow the seller&apos;s policy.</p>
      </section>
      <section className="space-y-2">
        <H>Seller obligations</H>
        <p>
          Sellers must describe items honestly, keep stock accurate and ship promptly. Lazaada may suspend shops that
          repeatedly fail to meet these standards or that list prohibited items.
        </p>
      </section>
      <section className="space-y-2">
        <H>Accounts and security</H>
        <p>
          You are responsible for activity on your account. Tell us immediately if you suspect unauthorised access. We may
          suspend accounts used for fraud, abuse or attempts to disrupt the service.
        </p>
      </section>
      <section className="space-y-2">
        <H>Changes</H>
        <p>
          We may update these terms as the marketplace evolves. Material changes will be announced on the site before they
          take effect.
        </p>
      </section>
    </LegalPage>
  );
}

export function CookiePolicyPage() {
  return (
    <LegalPage title="Cookie Policy" updated="December 2026">
      <section className="space-y-2">
        <H>What cookies we use</H>
        <p>
          Lazaada keeps the small number of cookies and browser-storage items it needs to work — no more. We do not use
          advertising cookies and we do not sell your data.
        </p>
      </section>
      <section className="space-y-2">
        <H>Strictly necessary</H>
        <p>
          A signed guest-cart cookie so the items in your basket survive a page reload, a small cookie that remembers which Flash Sale items you have already been shown, and a session cookie once you sign
          in so you stay signed in. The site will not work properly without these, so they are always on.
        </p>
      </section>
      <section className="space-y-2">
        <H>Preferences</H>
        <p>
          A small flag in your browser&apos;s local storage remembers that you signed in and your chosen display currency,
          and a note that you have seen the cookie banner so it does not show again. We never store your password or access
          token in local storage.
        </p>
      </section>
      <section className="space-y-2">
        <H>Third parties</H>
        <p>
          When you pay, the payment company (Stripe, PayPal or Paystack) runs its own page with its own cookies. The
          delivery-tracking map loads its pictures from OpenStreetMap, which therefore sees your network address. Page visits
          are counted with Vercel Web Analytics, which sets no cookies and is never told codes or order numbers. Each of
          these has its own cookie policy.
        </p>
      </section>
      <section className="space-y-2">
        <H>Managing cookies</H>
        <p>
          You can clear or block cookies in your browser settings. Blocking the strictly necessary ones will stop the cart
          and sign-in from working. See our <Link to="/privacy" className="font-semibold text-pink">Privacy Policy</Link> for
          how we handle personal data.
        </p>
      </section>
    </LegalPage>
  );
}

export function ReturnsPage() {
  return (
    <LegalPage title="Returns &amp; Refunds" updated="December 2026">
      <section className="space-y-2">
        <H>Cancelling an order</H>
        <p>
          You can cancel an order yourself while it is still pending — before the seller ships it — from{" "}
          <Link to="/orders" className="font-semibold text-pink">My orders</Link>. Once it ships, it follows the returns
          steps below.
        </p>
      </section>
      <section className="space-y-2">
        <H>Returning an item</H>
        <p>
          Most items can be returned within 30 days of delivery if they are unused and in their original packaging. Some
          items — perishables, personal-care goods and custom-made orders — cannot be returned for hygiene and safety
          reasons. The seller&apos;s own policy, shown on the product page, applies where it is more generous.
        </p>
      </section>
      <section className="space-y-2">
        <H>Refunds</H>
        <p>
          Once a return is received and checked, the refund is sent back to your original payment method. Card, PayPal and
          Paystack refunds usually take a few business days to appear. If you paid with crypto through ZazaPay, we contact
          you for a wallet address and send the refund by hand. A cancelled, unpaid order is simply closed with
          nothing to refund.
        </p>
      </section>
      <section className="space-y-2">
        <H>Wrong or damaged items</H>
        <p>
          If an order arrives damaged, faulty or not as described,{" "}
          <Link to="/support" className="font-semibold text-pink">message our support team</Link> with your order number and
          a photo. We will arrange a replacement or a full refund at no cost to you.
        </p>
      </section>
    </LegalPage>
  );
}

export function ShippingPage() {
  return (
    <LegalPage title="Shipping &amp; Delivery" updated="December 2026">
      <section className="space-y-2">
        <H>Processing and dispatch</H>
        <p>
          Orders are confirmed once payment is received. Sellers aim to dispatch within
          one to two business days; the product page shows each seller&apos;s handling time.
        </p>
      </section>
      <section className="space-y-2">
        <H>Delivery times</H>
        <p>
          Delivery usually takes 3–7 business days depending on your location and the seller. Larger or made-to-order items
          can take longer, and this is noted before you buy.
        </p>
      </section>
      <section className="space-y-2">
        <H>Tracking your parcel</H>
        <p>
          You can follow an order from <Link to="/orders" className="font-semibold text-pink">My orders</Link>. When a
          courier is carrying your parcel they may share their live position on the map until the delivery ends; it is then
          erased. You can pin your own drop-off point and remove it again at any time.
        </p>
      </section>
      <section className="space-y-2">
        <H>Costs</H>
        <p>
          Any delivery fee is shown at checkout, before you pay, in US dollars. Where an order qualifies for free delivery,
          that is shown on the order summary.
        </p>
      </section>
    </LegalPage>
  );
}

export function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="December 2026">
      <section className="space-y-2">
        <H>What we collect</H>
        <p>
          Account details you provide (name, email, phone), the orders and messages you create, and basic technical data
          such as device type and pages visited.
        </p>
      </section>
      <section className="space-y-2">
        <H>How we use it</H>
        <p>
          To sign you in securely, process and deliver orders, show prices in your chosen currency, prevent fraud and
          improve the shopping experience. We do not sell your personal data.
        </p>
      </section>
      <section className="space-y-2">
        <H>Payments</H>
        <p>
          Online payments are taken on the payment company's own page (Stripe, PayPal or Paystack), so we never see your card
          number, PayPal password or crypto wallet. We send them the order number and the amount, and for crypto with
          PayPal also your name, and for Paystack your email address. ZazaPay, which takes USDT and USDC, gets only a payment reference and the amount, for an order or for money you add to your wallet. We keep the payment reference they give us, and an invoice for each payment that our
          finance staff can open.
        </p>
      </section>
      <section className="space-y-2">
        <H>Authentication</H>
        <p>
          Sign-in is handled by Neon Auth. Passwords are hashed by the identity provider and never stored by Lazaada.
          Verification codes and password-reset codes are delivered by email and expire quickly.
        </p>
      </section>
      <section className="space-y-2">
        <H>Cookies and local storage</H>
        <p>
          We keep a signed guest-cart cookie so items survive a page reload, and a small flag in local storage to remember
          that you signed in. We never store your password or access token in local storage. We count page visits with Vercel Web Analytics, which sets no cookies and gets the page's address without any codes or order numbers in it, plus the referring site, your country, device and browser.
        </p>
      </section>
      <section className="space-y-2">
        <H>Products you view and photos you search with</H>
        <p>
          While you are signed in we keep the last products you opened with your account, so you can find them again. You can
          clear that list on the Account page. If you are not signed in, the list stays in your browser tab and is gone when you
          close it. A photo you use for image search is compared with our product photos on our own server and then dropped: we
          do not store it, and we do not send it to another company.
        </p>
      </section>
      <section className="space-y-2">
        <H>Delivery tracking and location</H>
        <p>
          A delivery person can choose to share their phone's position while carrying your parcel; you see it only until
          the delivery ends, and it is then erased. You can choose to pin your own location as the drop-off point, and
          remove it again. The tracking map loads its pictures from OpenStreetMap, which therefore sees your network
          address and the area shown. A delivery person assigned to your parcel sees your name, phone number and address.
        </p>
      </section>
      <section className="space-y-2">
        <H>Your choices</H>
        <p>
          You can edit your profile, sign out of all sessions and request deletion of your account by contacting support.
          Some records, such as completed orders, may be kept where the law requires it.
        </p>
      </section>
    </LegalPage>
  );
}
