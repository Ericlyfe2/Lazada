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
        Questions? <Link to="/messages" className="font-semibold text-pink">Message our support team</Link>.
      </p>
    </article>
  );
}

const H = ({ children }: { children: ReactNode }) => (
  <h2 className="t-title text-ink-900">{children}</h2>
);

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
          Prices are listed and charged in US dollars (USD). Sales tax, where it applies, is shown before you pay. Orders are confirmed once payment is received or Cash on Delivery is accepted.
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
          PayPal also your name, and for Paystack your email address. We keep the payment reference they give us, and an invoice for each payment that our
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
          that you signed in. We never store your password or access token in local storage.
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
