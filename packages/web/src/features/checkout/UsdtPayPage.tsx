import { Link } from "react-router";

/**
 * Old address of the standalone USDT page. It used to show the wallet address with no order behind it, so money sent
 * from here could not be matched to anything. USDT is paid at checkout, where each order gets its own exact amount.
 */
export function UsdtPayPage() {
  return (
    <div className="mx-auto max-w-md px-4 py-10 text-center">
      <h1 className="t-display text-ink-900">Pay with USDT</h1>
      <p className="t-body mt-2 text-ink-600">
        USDT is paid at checkout. Choose it as your payment method and we show you the address and the exact amount for your order.
        Please do not send money without an order.
      </p>
      <Link to="/checkout" className="mt-4 inline-block rounded-pill bg-pink px-6 py-2.5 font-semibold text-white">Go to checkout</Link>
    </div>
  );
}
