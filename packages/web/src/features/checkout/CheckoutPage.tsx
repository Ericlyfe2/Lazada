import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BASE_CURRENCY,
  US_STATES,
  ZAZAPAY_COINS,
  convertMinor,
  formatAddress,
  formatMinor,
  formatPhone,
  isHostedProvider,
  normalizeState,
  normalizeZip,
  type OrderPayload,
  type PaymentAttemptStatus,
  type PaymentAttemptView,
  type PaymentMethodOption,
  type PaymentMethodsPayload,
  type SavedAddress,
  type ShippingMethod,
  type ZazapayCoin,
} from "@lazaada/shared";
import { addressComplete, addressProblems, fromSaved, validPhone, type Address } from "./addressCheck";
import { clearDraft, loadDraft, saveDraft } from "./checkoutDraft";
import { UsdtCheckoutPanel } from "./UsdtCheckoutPanel";
import { CoinPicker } from "./ZazapayPanel";
import { VoucherPicker } from "./VoucherPicker";
import { ApiError, api } from "../../lib/api";
import { useCart } from "../../lib/hooks";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { HeroFx } from "../../components/ui/HeroFx";
import { EmptyState, ErrorCard, Section } from "../../components/ui/States";

const field = "t-body w-full rounded-badge border border-hairline px-3 py-2";

type Step = "customer" | "delivery" | "review" | "pay" | "confirm";
const STEP_ORDER: Step[] = ["customer", "delivery", "review", "pay", "confirm"];
const STEP_LABELS: Record<Step, string> = {
  customer: "Your details",
  delivery: "Delivery",
  review: "Review",
  pay: "Payment",
  confirm: "Confirm",
};
const TERMINAL: PaymentAttemptStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED", "REORGED"];
const IN_PROGRESS: PaymentAttemptStatus[] = ["CREATED", "REQUIRES_ACTION", "PENDING", "UNDER_REVIEW"];

const isTerminal = (s: PaymentAttemptStatus | undefined): boolean => s !== undefined && TERMINAL.includes(s);
const isInProgress = (s: PaymentAttemptStatus | undefined): boolean => s !== undefined && IN_PROGRESS.includes(s);

/** MTN and Telecel need a wallet number; Stripe, PayPal, Paystack and Flashcoin do not. */
const needsWalletNumber = (provider: PaymentMethodOption["provider"] | undefined): boolean => provider === "MTN_MOMO" || provider === "TELECEL_CASH";

/** Payment methods whose buyer pages exist but aren't wired into checkout yet. Shown as inert "coming soon" rows. */
const COMING_SOON: { label: string; description: string; to: string }[] = [
  { label: "Bank transfer", description: "Transfer to our account from your banking app.", to: "/pay/bank" },
];

/** Which page of a hosted provider a checkout choice opens. */
const pageChoice = (id: PaymentMethodOption["id"]): Record<string, string> =>
  id === "card" || id === "crypto" ? { stripeMethod: id } : id === "paypal" ? { paypalMethod: "paypal" } : id === "paypal_crypto" ? { paypalMethod: "crypto" } : {};

/** Sends the shopper to the provider's own payment page. Only ever an http(s) address the API handed back. */
function openPaymentPage(a: PaymentAttemptView | null | undefined): boolean {
  if (!a?.redirectUrl || !/^https?:\/\//i.test(a.redirectUrl)) return false;
  window.location.assign(a.redirectUrl);
  return true;
}

/** Show only the last three digits of a wallet number on the confirmation screen. */
const maskPhone = (v: string): string => `•••• ${v.replace(/\D/g, "").slice(-3)}`;

const emptyAddress: Address = { name: "", phone: "", line1: "", line2: "", city: "", region: "", postalCode: "" };
const addressFields = [
  ["name", "Recipient name", "name"],
  ["phone", "Recipient phone", "tel"],
  ["line1", "Street address", "address-line1"],
  ["line2", "Apartment, suite, unit (optional)", "address-line2"],
  ["city", "City", "address-level2"],
  ["region", "State", "address-level1"],
  ["postalCode", "ZIP code", "postal-code"],
] as const;

/** Small accessible brand mark. Real logos are not shipped with the repo, so this is a word mark. */
function ProviderMark({ provider, methodId }: { provider: NonNullable<PaymentMethodOption["provider"]>; methodId?: string }) {
  if (provider === "STRIPE") {
    return (
      <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#635bff] t-badge font-bold text-white">
        {methodId === "crypto" ? "USDC" : "CARD"}
      </span>
    );
  }
  if (provider === "PAYPAL") {
    return (
      <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#003087] t-badge font-bold text-white">
        {methodId === "paypal_crypto" ? "BTC" : "PP"}
      </span>
    );
  }
  if (provider === "PAYSTACK") {
    return <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#011b33] t-badge font-bold text-white">PS</span>;
  }
  if (provider === "ZAZAPAY") {
    return <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#0f766e] t-badge font-bold text-white">USDT</span>;
  }
  if (provider === "MTN_MOMO") {
    return <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-yellow t-badge font-bold text-ink-900">MTN</span>;
  }
  if (provider === "TELECEL_CASH") {
    return <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-mall t-badge font-bold text-white">TC</span>;
  }
  return <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1e3a8a] t-badge font-bold text-white">F</span>;
}

function Stepper({ step }: { step: Step }) {
  const active = STEP_ORDER.indexOf(step);
  return (
    <ol aria-label={`Step ${active + 1} of ${STEP_ORDER.length}: ${STEP_LABELS[step]}`} className="flex items-center gap-1 px-3 py-2" data-testid="checkout-steps">
      {STEP_ORDER.map((s, i) => (
        <li key={s} className="flex flex-1 items-center gap-1" aria-current={i === active ? "step" : undefined}>
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full t-badge font-semibold ${
              i <= active ? "bg-pink text-white" : "bg-surface-alt text-ink-400"
            }`}
          >
            {i + 1}
          </span>
          <span className={`t-meta ${i === active ? "font-semibold text-ink-900" : "sr-only"}`}>{STEP_LABELS[s]}</span>
          {i < STEP_ORDER.length - 1 ? <span aria-hidden="true" className={`h-px flex-1 ${i < active ? "bg-pink" : "bg-hairline"}`} /> : null}
        </li>
      ))}
    </ol>
  );
}

function StatusScreen({
  title,
  body,
  tone,
  order,
  children,
}: {
  title: string;
  body?: string;
  tone: "success" | "error" | "waiting";
  order: OrderPayload | null;
  children?: ReactNode;
}) {
  const colour = tone === "success" ? "text-accent-green" : tone === "error" ? "text-mall" : "text-ink-900";
  return (
    <div className="mx-auto max-w-[430px] px-4 py-10 text-center" role="status" aria-live="polite">
      <h1 className={`t-display ${colour}`}>{title}</h1>
      {body ? <p className="t-body mt-2 text-ink-600">{body}</p> : null}
      {order ? (
        <p className="t-body mt-2" data-testid="settlement-note">
          {order.settlementNote}
        </p>
      ) : null}
      {children}
    </div>
  );
}

export function CheckoutPage() {
  const { user, ready } = useAuth();
  const { currency } = useCurrency();
  const [voucherId, setVoucherId] = useState("");
  const cart = useCart(voucherId);
  const qc = useQueryClient();

  const [step, setStep] = useState<Step>("customer");
  // set when Continue is pressed while something is missing, so the empty fields turn red
  const [touched, setTouched] = useState(false);
  const [method, setMethod] = useState<ShippingMethod>("standard");
  const [payment, setPayment] = useState<PaymentMethodOption["id"] | "">("");
  const [phone, setPhone] = useState("");
  const [coin, setCoin] = useState<ZazapayCoin>("USDT_TRON");
  const navigate = useNavigate();
  const [contact, setContact] = useState({ name: "", phone: "" });
  const [addr, setAddr] = useState<Address>(emptyAddress);
  const [savedId, setSavedId] = useState<string | "new">("new");
  const [placed, setPlaced] = useState<OrderPayload | null>(null);
  const [attemptInitial, setAttemptInitial] = useState<PaymentAttemptView | null>(null);
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const idem = useRef<string>(crypto.randomUUID());
  const pickedDefault = useRef(false);
  const pickedSaved = useRef(false);
  const prefilled = useRef(false);
  // The payment choice from a saved draft, kept until the payment methods have loaded and it can be checked.
  const draftPayment = useRef<string | null>(null);
  // True once a saved draft (if any) has been put back; nothing is written to storage before that.
  const [restored, setRestored] = useState(false);

  // Put back what the shopper typed before they left this page (cart, browser Back, reload); otherwise fill the
  // contact details from the account. Either way the shopper can change them for this order.
  useEffect(() => {
    if (!user || prefilled.current) return;
    prefilled.current = true;
    const draft = loadDraft(user.id);
    if (draft) {
      // Their own address choice (a saved one, or street/city/ZIP they typed) wins over the newest saved address.
      pickedSaved.current = draft.savedId !== "new" || Boolean(draft.addr.line1 || draft.addr.city || draft.addr.postalCode);
      draftPayment.current = draft.payment || null;
      setContact(draft.contact);
      setAddr(draft.addr);
      setSavedId(draft.savedId);
      if (draft.method === "standard" || draft.method === "express") setMethod(draft.method);
      setPhone(draft.phone);
      setVoucherId(draft.voucherId);
      setStep(draft.step);
    } else {
      const name = [user.firstName, user.lastName].filter(Boolean).join(" ");
      setContact({ name, phone: user.phone ?? "" });
    }
    setRestored(true);
  }, [user]);

  // Keep the draft up to date as the shopper types. Never once an order exists: that order is paid for, not edited.
  useEffect(() => {
    if (!user || !restored || orderId) return;
    saveDraft(user.id, { step: step === "confirm" ? "pay" : step, contact, addr, savedId, method, payment, phone, voucherId });
  }, [user, restored, orderId, step, contact, addr, savedId, method, payment, phone, voucherId]);

  const savedQuery = useQuery({
    queryKey: ["saved-addresses", user?.id],
    queryFn: () => api<{ items: SavedAddress[] }>("/me/addresses"),
    enabled: Boolean(user),
    staleTime: 30_000,
  });
  const saved = savedQuery.data?.items ?? [];

  // Pick the newest saved address once, unless the shopper has already started typing one.
  useEffect(() => {
    if (pickedSaved.current || !savedQuery.data) return;
    pickedSaved.current = true;
    // Only one that can be used as it is: an old address (no ZIP, a non-US state) would otherwise hide the form and block Continue.
    const first = savedQuery.data.items.find((a) => addressComplete(fromSaved(a)));
    if (first) {
      setSavedId(first.id);
      setAddr(fromSaved(first));
    }
  }, [savedQuery.data]);

  // A restored choice of saved address that has since been deleted falls back to the form, which still holds the typed address.
  useEffect(() => {
    if (savedQuery.data && savedId !== "new" && !savedQuery.data.items.some((a) => a.id === savedId)) setSavedId("new");
  }, [savedQuery.data, savedId]);

  const methodsQuery = useQuery({
    queryKey: ["payment-methods"],
    queryFn: () => api<PaymentMethodsPayload>("/payments/methods"),
    staleTime: 60_000,
  });

  const methods = methodsQuery.data;
  // Some ways to pay start at a minimum. Below it they are shown, but cannot be chosen. Once an order exists its total is fixed.
  const totalMinor = orderId ? null : (cart.data?.shippingOptions.find((o) => o.method === method)?.charged.baseMinor ?? null);
  const selected = useMemo(() => methods?.methods.find((m) => m.id === payment) ?? null, [methods, payment]);
  const tooSmall = (m: PaymentMethodOption): boolean => totalMinor !== null && totalMinor < (m.minAmountMinor ?? 0);
  const online = methods?.methods.filter((m) => m.online) ?? [];
  const selectedTooSmall = selected !== null && tooSmall(selected);
  const offline = useMemo(() => methods?.methods.filter((m) => !m.online) ?? [], [methods]);

  // Default to the first available online method, otherwise pay on delivery if the shop offers it, otherwise nothing.
  useEffect(() => {
    if (!methods || pickedDefault.current) return;
    pickedDefault.current = true;
    // The method they had picked before leaving, if it can still be used.
    const back = draftPayment.current ? methods.methods.find((m) => m.id === draftPayment.current && m.available) : undefined;
    // Crypto is never chosen for them: it cannot be taken back once sent.
    const first = back ?? methods.methods.find((m) => m.online && m.available && m.provider !== "ZAZAPAY");
    setPayment((first ?? methods.methods.find((m) => !m.online))?.id ?? "");
  }, [methods]);

  // The cart or the delivery option changed and the total fell below what the chosen method takes.
  useEffect(() => {
    if (selectedTooSmall) setPayment(offline[0]?.id ?? "");
  }, [selectedTooSmall, offline]);

  // The wallet number defaults to the contact phone the first time a wallet is chosen.
  useEffect(() => {
    if (needsWalletNumber(selected?.provider) && !phone && contact.phone) setPhone(contact.phone);
  }, [selected, phone, contact.phone]);

  // While a wallet prompt is open, re-check the provider until it reaches a terminal state.
  const poll = useQuery({
    queryKey: ["payment-attempt", attemptId],
    queryFn: () => api<PaymentAttemptView>(`/payments/attempts/${attemptId ?? ""}/refresh`, { method: "POST" }),
    enabled: Boolean(attemptId) && !isTerminal(attemptInitial?.status),
    refetchInterval: (query) => {
      const data = query.state.data as PaymentAttemptView | undefined;
      const now = data ?? attemptInitial;
      // Paystack and Tronscan limit how often they may be asked
      return isTerminal(now?.status) ? false : now?.provider === "PAYSTACK" ? 10_000 : now?.provider === "USDT_TRC20" ? 15_000 : 4000;
    },
    retry: false,
  });

  const attempt = poll.data ?? attemptInitial;
  const attemptStatus = attempt?.status;

  // Paid: the items leave the cart now, not before.
  useEffect(() => {
    if (attemptStatus === "SUCCEEDED") void qc.invalidateQueries({ queryKey: ["cart"] });
  }, [attemptStatus, qc]);

  // A crypto payment lives on the payment page, which My orders also opens.
  const showCrypto = (id: string): void => {
    void qc.invalidateQueries({ queryKey: ["cart"] });
    void qc.invalidateQueries({ queryKey: ["orders"] });
    void navigate(`/pay/return?attempt=${id}`, { replace: true });
  };

  const place = useMutation({
    mutationFn: async (): Promise<{ order: OrderPayload; attempt: PaymentAttemptView | null }> => {
      const order = await api<OrderPayload>("/orders", {
        method: "POST",
        body: { address: addr, shippingMethod: method, paymentMethod: payment, ...(voucherId ? { voucherId } : {}) },
      });
      if (!selected?.online || !selected.provider) return { order, attempt: null };
      const created = await api<PaymentAttemptView>(`/orders/${order.id}/payments`, {
        method: "POST",
        body: {
          provider: selected.provider,
          ...(needsWalletNumber(selected.provider) ? { phone } : {}),
          ...pageChoice(selected.id),
          ...(selected.provider === "ZAZAPAY" ? { coin } : {}),
          idempotencyKey: idem.current,
        },
      });
      return { order, attempt: created };
    },
    onSuccess: ({ order, attempt: created }) => {
      if (user) clearDraft(user.id); // the order exists now; the next checkout starts clean
      if (created?.zazapay) return showCrypto(created.id);
      setPlaced(order);
      setOrderId(order.id);
      setAttemptInitial(created);
      setAttemptId(created?.id ?? null);
      // Card, crypto and PayPal are paid on the provider's own page: go straight there (the waiting screen has a button if this is blocked).
      openPaymentPage(created);
      void qc.invalidateQueries({ queryKey: ["cart"] });
      void qc.invalidateQueries({ queryKey: ["vouchers"] });
      void qc.invalidateQueries({ queryKey: ["saved-addresses"] });
    },
    onError: (e) => {
      // the voucher was refused: ask again, so the page says why and shows the total without it
      if (e instanceof ApiError && e.code.startsWith("VOUCHER_")) void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "cart" || q.queryKey[0] === "vouchers" });
      idem.current = crypto.randomUUID(); // pressing Pay again is a new try on the same order, not a replay of the failed one
      // The order was made but the crypto payment did not start. Its own page lets them try again, on another network if they like.
      const failed = e instanceof ApiError ? e.details?.["attemptId"] : null;
      if (selected?.provider === "ZAZAPAY" && typeof failed === "string") {
        if (user) clearDraft(user.id);
        showCrypto(failed);
      }
    },
  });

  // A second attempt on the same order (after a failure). It never creates a second order.
  const retry = useMutation({
    mutationFn: async (provider: NonNullable<PaymentMethodOption["provider"]>) => {
      if (!orderId) throw new Error("No order to pay for");
      return api<PaymentAttemptView>(`/orders/${orderId}/payments`, {
        method: "POST",
        body: {
          provider,
          ...(needsWalletNumber(provider) ? { phone } : {}),
          ...(payment ? pageChoice(payment) : {}),
          idempotencyKey: idem.current,
        },
      });
    },
    onSuccess: (created) => {
      setAttemptInitial(created);
      setAttemptId(created.id);
      openPaymentPage(created);
    },
  });

  const cancel = useMutation({
    mutationFn: () => api<PaymentAttemptView>(`/payments/attempts/${attemptId ?? ""}/cancel`, { method: "POST" }),
    onSuccess: (row) => {
      setAttemptInitial(row);
      void poll.refetch();
    },
  });

  // USDT: the buyer submits their on-chain transaction hash, which we verify at once.
  const submitTxid = useMutation({
    mutationFn: (txid: string) => api<PaymentAttemptView>(`/payments/attempts/${attemptId ?? ""}/txid`, { method: "POST", body: { txid } }),
    onSuccess: (row) => {
      setAttemptInitial(row);
      qc.setQueryData(["payment-attempt", attemptId], row);
    },
  });

  const startOver = () => {
    idem.current = crypto.randomUUID();
    setAttemptInitial(null);
    setAttemptId(null);
    retry.reset();
  };

  if (ready && !user) return <Navigate to="/login?next=/checkout" replace />;

  const d = cart.data;
  const opt = d?.shippingOptions.find((o) => o.method === method);
  const total = opt?.total.formatted ?? "";
  // A Paystack account in Ghana charges cedis. The server does this same sum again and fixes the amount when payment starts.
  const charged = selected?.chargedIn && opt ? formatMinor(convertMinor(BigInt(opt.charged.baseMinor), BigInt(selected.chargedIn.rateScaled)), selected.chargedIn.currency) : null;
  // an order that exists already has its items, whatever happens to the cart
  const blocked = !orderId && (d?.blockedCount ?? 0) > 0;
  // why the picked voucher takes nothing off (it ended, the cart got smaller). An order that exists keeps the one it was placed with.
  const voucherProblem = (!orderId && voucherId && d?.voucher?.id === voucherId && d.voucher.problem) || null;
  const walletNeeded = Boolean(selected?.online && needsWalletNumber(selected.provider));

  // Once an order exists it is never placed twice: a retry starts a new payment attempt on it.
  const locked = Boolean(orderId);

  const canContinue = (s: Step): boolean => {
    if (s === "customer") return contact.name.trim().length > 1 && validPhone(contact.phone);
    if (s === "delivery") return addressComplete(addr) && Boolean(opt);
    if (s === "review") return !blocked && Boolean(d && d.groups.length > 0);
    if (s === "pay") {
      if (!selected || !selected.available) return false;
      return !walletNeeded || validPhone(phone);
    }
    return false;
  };

  const canPlace = (): boolean => {
    if (place.isPending || retry.isPending) return false;
    // never on a total that is still being worked out, or without the voucher they picked unless they say so
    if (!locked && (cart.isPlaceholderData || voucherProblem)) return false;
    if (blocked || !selected || !selected.available || !addressComplete(addr)) return false;
    return !walletNeeded || validPhone(phone);
  };

  // Why Continue cannot be used yet, in words.
  const missing = step === "customer" ? [...(contact.name.trim().length < 2 ? ["Full name"] : []), ...(validPhone(contact.phone) ? [] : ["A US phone number"])] : step === "delivery" ? addressProblems(addr) : [];

  const goNext = () => {
    const i = STEP_ORDER.indexOf(step);
    const target = STEP_ORDER[i + 1];
    if (!canContinue(step) || !target) {
      // A tap on a button that cannot go on shows what is missing, and opens the form if it was hidden.
      setTouched(true);
      if (step === "delivery" && savedId !== "new" && addressProblems(addr).length > 0) setSavedId("new");
      return;
    }
    setTouched(false);
    // The delivery form starts from the contact details so the shopper does not type them twice.
    if (step === "customer" && savedId === "new" && !addr.name && !addr.phone) {
      setAddr((a) => ({ ...a, name: contact.name, phone: contact.phone }));
    }
    setStep(target);
  };
  const goBack = () => {
    const i = STEP_ORDER.indexOf(step);
    const target = STEP_ORDER[i - 1];
    if (target) setStep(target);
  };

  // Money only moves from the explicit confirm button. Pressing Enter in a field just moves to the next step,
  // and does nothing at all on the confirm screen.
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (step !== "confirm") goNext();
  };

  const confirmOrder = () => {
    if (step !== "confirm" || !canPlace()) return;
    if (locked) {
      if (selected?.online && selected.provider) retry.mutate(selected.provider);
      return;
    }
    place.mutate();
  };

  const chooseSaved = (a: SavedAddress) => {
    // An address that cannot be used as it is opens in the form, filled in, so the missing parts can be added.
    setSavedId(addressComplete(fromSaved(a)) ? a.id : "new");
    setAddr(fromSaved(a));
  };
  const useNewAddress = () => {
    setSavedId("new");
    setAddr({ ...emptyAddress, name: contact.name, phone: contact.phone });
  };

  // ---- payment result screens -------------------------------------------------
  if (placed && (attemptStatus === "SUCCEEDED" || (!attempt && (payment === "cod" || payment === "momo")))) {
    return (
      <StatusScreen
        tone="success"
        title="Order placed!"
        body={attempt ? "Your payment was confirmed." : "You'll pay when your order arrives."}
        order={placed}
      >
        <div className="mt-4 flex flex-col items-center gap-2">
          <span className="rounded-pill bg-accent-green/10 px-3 py-1 t-meta font-semibold text-accent-green">
            Order {placed.id.slice(0, 8)}…
          </span>
          <Link to="/orders" className="rounded-pill bg-pink px-6 py-2.5 font-semibold text-white">
            View my orders
          </Link>
          <Link to={`/orders/${placed.id}/receipt`} className="t-body text-ink-600 underline underline-offset-2">
            View receipt
          </Link>
        </div>
      </StatusScreen>
    );
  }

  if (placed && attemptStatus === "FAILED") {
    return (
      <StatusScreen
        tone="error"
        title="Payment didn't go through"
        body={attempt?.failure?.message ?? "The provider could not complete the payment."}
        order={placed}
      >
        <div className="mt-4 flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={startOver}
            className="rounded-pill bg-accent-orange px-6 py-2.5 font-semibold text-white"
          >
            Try again
          </button>
          <Link to="/orders" className="t-body text-ink-600 underline underline-offset-2">
            View my order
          </Link>
        </div>
      </StatusScreen>
    );
  }

  if (placed && (attemptStatus === "EXPIRED" || attemptStatus === "CANCELLED" || attemptStatus === "REORGED")) {
    return (
      <StatusScreen
        tone="error"
        title={attemptStatus === "EXPIRED" ? "The payment timed out" : attemptStatus === "CANCELLED" ? "Payment cancelled" : "Payment needs review"}
        body={
          attemptStatus === "EXPIRED"
            ? "Your order is saved. Start the payment again when you are ready."
            : attemptStatus === "CANCELLED"
              ? "Your order is saved. You can start the payment again."
              : "We are checking this payment with the provider before confirming it."
        }
        order={placed}
      >
        {attemptStatus === "REORGED" ? null : (
          <button
            type="button"
            onClick={startOver}
            className="mt-4 rounded-pill bg-accent-orange px-6 py-2.5 font-semibold text-white"
          >
            Start payment again
          </button>
        )}
      </StatusScreen>
    );
  }

  // Stripe, PayPal and Paystack: the payment happens on their page. This screen is what a shopper sees if they come back without paying.
  if (placed && attempt && isHostedProvider(attempt.provider) && isInProgress(attemptStatus)) {
    return (
      <StatusScreen tone="waiting" title="Finish your payment" body={attempt.instructions ?? "Finish paying on the secure payment page."} order={placed}>
        <div className="mx-auto mt-4 max-w-[320px] rounded-card border border-hairline bg-surface p-3 text-left">
          <p className="t-meta text-ink-600">Paying</p>
          <p className="t-price">${attempt.amount}</p>
          <p className="t-meta mt-1 text-ink-600">{attempt.provider === "PAYSTACK" ? `Paystack${attempt.charge ? `, ${attempt.charge.currency} ${attempt.charge.amount}` : ""}` : attempt.paypalMethod ? (attempt.paypalMethod === "crypto" ? "Crypto with PayPal" : "PayPal") : attempt.stripeMethod === "crypto" ? "Crypto (USDC stablecoin)" : "Credit or debit card"}</p>
          <p className="t-meta mt-2 text-ink-400">{poll.isFetching || poll.isLoading ? "Checking status…" : "This page updates by itself once you have paid."}</p>
        </div>
        <div className="mt-4 flex flex-col items-center gap-2">
          {attempt.redirectUrl ? (
            <a href={attempt.redirectUrl} className="rounded-pill bg-accent-orange px-6 py-2.5 font-semibold text-white" data-testid="continue-to-pay">
              Continue to secure payment
            </a>
          ) : null}
          <button type="button" onClick={() => void poll.refetch()} disabled={poll.isFetching} className="t-body text-ink-600 underline underline-offset-2">
            {poll.isFetching ? "Checking…" : "I have paid — check status"}
          </button>
          <button type="button" onClick={() => cancel.mutate()} disabled={cancel.isPending} className="t-body text-ink-600 underline underline-offset-2">
            Cancel payment
          </button>
          {cancel.isError ? <p role="alert" className="t-meta text-mall">{cancel.error.message}</p> : null}
        </div>
      </StatusScreen>
    );
  }

  // USDT (TRC-20): show the address, amount and a field to paste the transaction ID, then verify on-chain.
  if (placed && attempt && attempt.usdt && isInProgress(attemptStatus)) {
    const review = attemptStatus === "UNDER_REVIEW";
    return (
      <StatusScreen
        tone="waiting"
        title={review ? "Checking your payment" : "Pay with USDT"}
        body={
          review
            ? "We received a transfer that didn't match your order, so a person is checking it. Please don't pay again — your order updates when it is settled."
            : "Send the exact USDT amount to the address below, then paste your transaction ID to confirm."
        }
        order={placed}
      >
        <UsdtCheckoutPanel
          attempt={attempt}
          submitting={submitTxid.isPending}
          polling={poll.isFetching}
          error={submitTxid.error?.message ?? null}
          onSubmit={(txid) => submitTxid.mutate(txid)}
          onRefresh={() => void poll.refetch()}
        />
        <Link to="/orders" className="mt-4 inline-block t-body text-ink-600 underline underline-offset-2">Pay later from My orders</Link>
      </StatusScreen>
    );
  }

  // A wallet prompt is open (PENDING / REQUIRES_ACTION / CREATED / UNDER_REVIEW).
  if (placed && attempt && isInProgress(attemptStatus) && selected?.provider) {
    return (
      <StatusScreen
        tone="waiting"
        title={attemptStatus === "UNDER_REVIEW" ? "Checking with the provider" : "Approve the payment"}
        body={attempt.instructions ?? "Approve the payment request to finish."}
        order={placed}
      >
        <div className="mx-auto mt-4 max-w-[320px] rounded-card border border-hairline bg-surface p-3 text-left">
          <p className="t-meta text-ink-600">Paying</p>
          <p className="t-price">${attempt.amount}</p>
          {attempt.phoneMasked ? <p className="t-meta mt-1 text-ink-600">To {attempt.phoneMasked}</p> : null}
          <p className="t-meta mt-1 text-ink-600">Reference {attempt.internalReference.slice(0, 18)}…</p>
          <p className="t-meta mt-2 text-ink-400">
            {poll.isFetching || poll.isLoading ? "Checking status…" : "Waiting for the provider. This page updates by itself."}
          </p>
        </div>
        <div className="mt-4 flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => void poll.refetch()}
            disabled={poll.isFetching}
            className="rounded-pill bg-accent-orange px-6 py-2.5 font-semibold text-white disabled:opacity-60"
          >
            {poll.isFetching ? "Checking…" : "Check status"}
          </button>
          {attemptStatus === "CREATED" || attemptStatus === "REQUIRES_ACTION" ? (
            <button type="button" onClick={() => cancel.mutate()} disabled={cancel.isPending} className="t-body text-ink-600 underline underline-offset-2">
              Cancel payment
            </button>
          ) : null}
          {cancel.isError ? <p role="alert" className="t-meta text-mall">{cancel.error.message}</p> : null}
        </div>
      </StatusScreen>
    );
  }

  const shippingText = opt ? (opt.shipping.baseMinor === 0 ? "Free" : opt.shipping.formatted) : "";
  const settlementText = charged ? `Paystack will charge you about ${charged} in Ghana cedis.` : opt ? (currency === BASE_CURRENCY ? "You will be charged in US dollars." : `Charged as ${opt.charged.formatted} at today's rate.`) : "";

  const totals = d && opt ? (
    <Section className="space-y-1 p-3">
      <div className="t-body flex justify-between"><span>Items ({d.itemCount})</span><span>{d.subtotal.formatted}</span></div>
      <div className="t-body flex justify-between"><span>Delivery ({opt.label})</span><span>{shippingText}</span></div>
      <div className="t-body flex justify-between"><span>Service fee</span><span data-testid="checkout-tax">{opt.tax.formatted}</span></div>
      {opt.discount.baseMinor > 0 ? <div className="t-body flex justify-between"><span>Voucher</span><span data-testid="checkout-discount">−{opt.discount.formatted}</span></div> : null}
      <div className="t-price flex justify-between border-t border-hairline pt-2">
        <span>Total</span><span className="text-pink" data-testid="checkout-total">{opt.total.formatted}</span>
      </div>
      <p className="t-meta text-ink-600" data-testid="settlement-line">{settlementText}</p>
    </Section>
  ) : null;

  // ---- checkout form ----------------------------------------------------------
  return (
    <form onSubmit={submit} className="pb-28 lg:mx-auto lg:max-w-3xl" data-testid="checkout-form" noValidate>
      <header className="sticky top-[var(--page-top)] z-30 flex items-center justify-between overflow-hidden px-3 py-3" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        <h1 className="t-display relative">Checkout</h1>
        <Link to="/support" className="relative t-meta font-semibold underline" data-testid="help-link">Need help?</Link>
      </header>
      <Stepper step={step} />

      {cart.isError ? <ErrorCard onRetry={() => void cart.refetch()} /> : null}
      {d && d.groups.length === 0 ? <EmptyState title="Your cart is empty." action={{ label: "Start shopping", to: "/" }} /> : null}

      {d && d.groups.length > 0 && opt ? (
        <>
          {missing.length > 0 && (touched || step === "delivery") ? (
            <p role="status" aria-live="polite" data-testid="step-missing" className="t-body m-3 rounded-card bg-pink-soft p-3 text-ink-900">
              To continue, add: <span className="font-semibold">{missing.join(", ")}</span>
            </p>
          ) : null}

          {blocked && step !== "customer" ? (
            <p role="alert" className="t-body m-3 rounded-card bg-pink-soft p-3 text-mall">
              Some items in your cart are out of stock or no longer for sale.{" "}
              <Link to="/cart" className="font-semibold underline underline-offset-2">Fix your cart</Link> before you continue.
            </p>
          ) : null}

          {step === "customer" ? (
            <Section className="mt-2 space-y-2 p-3">
              <h2 className="t-title">Your details</h2>
              <p className="t-meta text-ink-600">We use these to contact you about this order.</p>
              <label className="t-meta block font-semibold" htmlFor="c-name">Full name</label>
              <input id="c-name" value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} className={field} autoComplete="name" required />
              <label className="t-meta block font-semibold" htmlFor="c-phone">Phone number</label>
              <input id="c-phone" inputMode="tel" value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} className={field} autoComplete="tel" required aria-invalid={contact.phone !== "" && !validPhone(contact.phone)} />
              {contact.phone !== "" && !validPhone(contact.phone) ? <p role="alert" className="t-meta text-mall">Enter a valid phone number.</p> : null}
              <label className="t-meta block font-semibold" htmlFor="c-email">Email</label>
              <input id="c-email" value={user?.email ?? ""} readOnly className={`${field} bg-surface-alt text-ink-600`} />
            </Section>
          ) : null}

          {step === "delivery" ? (
            <>
              <Section className="mt-2 space-y-2 p-3">
                <h2 className="t-title">Delivery address</h2>
                {saved.length > 0 ? (
                  <div role="radiogroup" aria-label="Saved addresses" className="space-y-2">
                    {saved.map((a) => (
                      <label key={a.id} className={`flex cursor-pointer items-start gap-2 rounded-card border p-3 ${savedId === a.id ? "border-pink bg-pink-soft" : "border-hairline"}`}>
                        <input type="radio" name="saved-address" checked={savedId === a.id} onChange={() => chooseSaved(a)} className="mt-1" />
                        <span className="t-body">
                          <span className="block font-semibold">{a.name}</span>
                          <span className="block text-ink-600">{formatAddress(a)}</span>
                          <span className="block text-ink-600">{formatPhone(a.phone)}</span>
                          {addressProblems(fromSaved(a)).length > 0 ? <span className="t-meta block text-mall">Needs updating: {addressProblems(fromSaved(a)).join(", ")}</span> : null}
                        </span>
                      </label>
                    ))}
                    <label className={`flex cursor-pointer items-center gap-2 rounded-card border p-3 ${savedId === "new" ? "border-pink bg-pink-soft" : "border-hairline"}`}>
                      <input type="radio" name="saved-address" checked={savedId === "new"} onChange={useNewAddress} />
                      <span className="t-body font-semibold">Use a new address</span>
                    </label>
                  </div>
                ) : null}
                {savedQuery.isError ? <p className="t-meta text-ink-600">Saved addresses could not be loaded. You can still type one.</p> : null}

                {savedId !== "new" ? (
                  <button type="button" onClick={() => setSavedId("new")} className="t-meta underline underline-offset-2">
                    Edit this address for this order
                  </button>
                ) : null}

                {savedId === "new" ? (
                  <div className="space-y-2" data-testid="address-form">
                    {addressFields.map(([k, label, auto]) => (
                      <div key={k}>
                        <label htmlFor={`a-${k}`} className="t-meta mb-1 block font-semibold">{label}</label>
                        {k === "region" ? (
                          <select
                            id={`a-${k}`}
                            required
                            value={normalizeState(addr.region) ?? ""}
                            onChange={(e) => setAddr({ ...addr, region: e.target.value })}
                            aria-invalid={touched && normalizeState(addr.region) === null}
                            className={field}
                            autoComplete={auto}
                          >
                            <option value="">Choose a state</option>
                            {US_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                          </select>
                        ) : (
                          <input
                            id={`a-${k}`}
                            required={k !== "line2"}
                            value={addr[k]}
                            onChange={(e) => setAddr({ ...addr, [k]: e.target.value })}
                            className={field}
                            autoComplete={auto}
                            inputMode={k === "phone" ? "tel" : k === "postalCode" ? "numeric" : undefined}
                            placeholder={k === "phone" ? "(555) 234-5678" : k === "postalCode" ? "78701" : undefined}
                            maxLength={k === "postalCode" ? 10 : undefined}
                            aria-invalid={(k === "phone" && addr.phone !== "" && !validPhone(addr.phone)) || (k === "postalCode" && addr.postalCode !== "" && normalizeZip(addr.postalCode) === null) || (touched && k !== "line2" && k !== "phone" && k !== "postalCode" && addr[k].trim() === "")}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                ) : null}
              </Section>
              <Section className="p-3">
                <h2 className="t-title mb-2">Delivery option</h2>
                <div role="radiogroup" aria-label="Delivery option" className="space-y-2">
                  {d.shippingOptions.map((o) => (
                    <label key={o.method} className="t-body flex items-center justify-between rounded-card border border-hairline p-2">
                      <span className="flex items-center gap-2">
                        <input type="radio" name="ship" checked={method === o.method} onChange={() => setMethod(o.method)} />
                        {o.label}
                      </span>
                      <span className="font-semibold">{o.shipping.baseMinor === 0 ? "Free" : o.shipping.formatted}</span>
                    </label>
                  ))}
                </div>
              </Section>
              {totals}
            </>
          ) : null}

          {step === "review" ? (
            <>
              <Section className="mt-2 p-3">
                <h2 className="t-title mb-2">Your order</h2>
                {d.groups.map((g) => (
                  <div key={g.seller.id} className="border-b border-hairline py-2 last:border-0">
                    <p className="t-meta font-semibold text-ink-600">Sold by {g.seller.name}</p>
                    <ul className="mt-2 space-y-3">
                      {g.items.map((i) => (
                        <li key={i.variantId} className="flex gap-3">
                          {i.imageUrl ? (
                            <img src={i.imageUrl} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded-badge object-cover" />
                          ) : (
                            <span aria-hidden="true" className="h-14 w-14 shrink-0 rounded-badge bg-surface-alt" />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="t-body block truncate font-semibold">{i.title}</span>
                            {i.variantName ? <span className="t-meta block text-ink-600">{i.variantName}</span> : null}
                            <span className="t-meta block text-ink-600">{i.qty} × {i.unitPrice.formatted}</span>
                          </span>
                          <span className="t-body shrink-0 tabular-nums">{i.lineTotal.formatted}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </Section>
              <Section className="p-3">
                <h2 className="t-title mb-1">Deliver to</h2>
                <p className="t-body">{addr.name}</p>
                <p className="t-body text-ink-600">{formatAddress(addr)}</p>
                <p className="t-body text-ink-600">{addr.phone}</p>
                <button type="button" onClick={() => setStep("delivery")} className="t-meta mt-2 underline underline-offset-2">Change address or delivery</button>
              </Section>
              {!locked ? <VoucherPicker value={voucherId} onChange={setVoucherId} subtotal={d.subtotal} problem={voucherProblem} /> : null}
              {totals}
            </>
          ) : null}

          {step === "pay" ? (
            <>
              <Section className="mt-2 p-3">
                <h2 className="t-title mb-1">Choose how to pay</h2>
                <p className="t-meta mb-2 text-ink-600">{offline.length > 0 ? "Pay on delivery, or pay online with any method shown as available." : "Choose any method shown as available."}</p>
                {locked ? (
                  <p className="t-meta mb-2 rounded-badge bg-pink-soft p-2 text-ink-600">
                    This order is already placed. Retry the same payment method, or open the order to cancel it.
                  </p>
                ) : null}
                {methodsQuery.isError ? (
                  <p role="alert" className="t-body text-mall">
                    Could not load payment options. <button type="button" onClick={() => void methodsQuery.refetch()} className="underline">Retry</button>
                  </p>
                ) : null}
                {!methods ? <div className="skeleton h-40 rounded-card" aria-hidden="true" /> : null}

                <div role="radiogroup" aria-label="Online payment method" className="space-y-2">
                  {online.map((m) => {
                    const isSel = payment === m.id;
                    const small = tooSmall(m);
                    const usable = m.available && !small;
                    return (
                      <label
                        key={m.id}
                        className={`flex cursor-pointer items-center gap-3 rounded-card border p-3 transition-colors focus-within:ring-2 focus-within:ring-accent-orange ${
                          isSel ? "border-accent-orange bg-[#fff7ef]" : "border-hairline bg-surface"
                        } ${usable ? "" : "cursor-not-allowed opacity-60"}`}
                      >
                        <input
                          type="radio"
                          name="pay"
                          value={m.id}
                          checked={isSel}
                          disabled={!usable || (locked && !isSel)}
                          onChange={() => {
                            setPayment(m.id);
                            idem.current = crypto.randomUUID();
                          }}
                          className="sr-only scroll-mb-40"
                        />
                        {m.provider ? <ProviderMark provider={m.provider} methodId={m.id} /> : null}
                        <span className="min-w-0 flex-1">
                          <span className="t-body block font-semibold">{m.label}</span>
                          <span className="t-meta block text-ink-600">{!m.available ? m.disabledReason : small ? `For orders of ${formatMinor(BigInt(m.minAmountMinor ?? 0), "USD")} or more.` : m.description}</span>
                          {m.provider === "FLASH" && !m.available ? (
                            <span className="t-meta block text-ink-600">Flashcoin is disabled until its verification gate passes.</span>
                          ) : null}
                        </span>
                        <span
                          aria-hidden="true"
                          className={`h-5 w-5 shrink-0 rounded-full border-2 ${isSel ? "border-accent-orange bg-accent-orange" : "border-ink-400"} ring-2 ring-white ring-inset`}
                        />
                      </label>
                    );
                  })}
                </div>

                {methods && !locked && offline.length === 0 && !online.some((m) => m.available && !tooSmall(m)) ? (
                  <p role="alert" className="t-body mt-3 text-mall" data-testid="no-payment">
                    There is no way to pay for this order right now. Your cart is saved. <Link to="/support" className="underline underline-offset-2">Contact us</Link>
                  </p>
                ) : null}

                {offline.length > 0 ? (
                  <>
                    <p className="t-meta mt-4 mb-1 font-semibold text-ink-600">Or pay on delivery</p>
                    <div role="radiogroup" aria-label="Pay on delivery" className="space-y-2">
                      {offline.map((m) => {
                        const isSel = payment === m.id;
                        return (
                          <label key={m.id} className={`flex cursor-pointer items-center gap-3 rounded-card border p-3 focus-within:ring-2 focus-within:ring-pink ${isSel ? "border-pink bg-pink-soft" : "border-hairline bg-surface"} ${locked && !isSel ? "cursor-not-allowed opacity-60" : ""}`}>
                            <input type="radio" name="pay" value={m.id} checked={isSel} disabled={locked && !isSel} onChange={() => setPayment(m.id)} className="sr-only scroll-mb-40" />
                            <span className="min-w-0 flex-1">
                              <span className="t-body block font-semibold">{m.label}</span>
                              <span className="t-meta block text-ink-600">{m.description}</span>
                            </span>
                            <span aria-hidden="true" className={`h-5 w-5 shrink-0 rounded-full border-2 ${isSel ? "border-pink bg-pink" : "border-ink-400"} ring-2 ring-white ring-inset`} />
                          </label>
                        );
                      })}
                    </div>
                  </>
                ) : null}

                {methods ? (
                  <>
                    <p className="t-meta mt-4 mb-1 font-semibold text-ink-600">Coming soon</p>
                    <div className="space-y-2">
                      {COMING_SOON.map((m) => (
                        <div key={m.to} className="flex items-center gap-3 rounded-card border border-dashed border-hairline bg-surface-alt/60 p-3 opacity-90">
                          <span className="min-w-0 flex-1">
                            <span className="t-body block font-semibold text-ink-600">{m.label}</span>
                            <span className="t-meta block text-ink-400">
                              {m.description} <Link to={m.to} className="font-semibold text-pink underline underline-offset-2">Preview</Link>
                            </span>
                          </span>
                          <span className="shrink-0 rounded-pill bg-surface px-2.5 py-1 t-badge font-semibold uppercase tracking-wide text-ink-600 ring-1 ring-hairline">Coming soon</span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : null}
              </Section>

              {selected ? (
                <Section className="p-3" aria-live="polite">
                  <h2 className="t-title mb-1">{selected.label}</h2>
                  <p className="t-body text-ink-600">{selected.description}</p>

                  {walletNeeded ? (
                    <div className="mt-3">
                      <label htmlFor="pay-phone" className="t-meta mb-1 block font-semibold">
                        {selected.provider === "MTN_MOMO" ? "MTN MoMo number" : "Telecel Cash number"}
                      </label>
                      <input
                        id="pay-phone"
                        inputMode="tel"
                        autoComplete="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder={selected.provider === "MTN_MOMO" ? "024 000 0000" : "020 000 0000"}
                        className={field}
                        aria-describedby="pay-phone-help"
                        aria-invalid={phone !== "" && !validPhone(phone)}
                      />
                      <p id="pay-phone-help" className="t-meta mt-1 text-ink-600">
                        We send a prompt to this number. Lazaada never sees your PIN.
                      </p>
                    </div>
                  ) : null}

                  {selected.provider === "STRIPE" ? (
                    <p className="t-meta mt-2 rounded-badge bg-pink-soft p-2 text-ink-600">
                      {selected.id === "crypto"
                        ? "You will pay in US dollars worth of a stablecoin (such as USDC) from your own crypto wallet, on Stripe's secure page. Only stablecoins are accepted."
                        : "You will be taken to Stripe's secure page to pay. Lazaada never sees or stores your card number."}
                    </p>
                  ) : null}

                  {selected.provider === "PAYPAL" ? (
                    <p className="t-meta mt-2 rounded-badge bg-pink-soft p-2 text-ink-600">
                      {selected.id === "paypal_crypto"
                        ? "You will go to PayPal's secure page and pay from your own crypto wallet. You do not need a PayPal account. We send PayPal your name, which it requires for crypto. A crypto transfer cannot be reversed once sent."
                        : "You will be taken to PayPal's secure page to pay. Lazaada never sees your PayPal password or your card number."}
                    </p>
                  ) : null}

                  {selected.provider === "PAYSTACK" ? (
                    <p className="t-meta mt-2 rounded-badge bg-pink-soft p-2 text-ink-600" data-testid="paystack-note">
                      You will be taken to Paystack&apos;s secure page to pay. Lazaada never sees your card number or wallet PIN. We send Paystack your email address, which it requires.
                      {charged ? ` Paystack charges Ghana cedis: about ${charged} for this order at today's rate. Your bank may add its own fee for a foreign payment.` : ""}
                    </p>
                  ) : null}

                  {selected.provider === "ZAZAPAY" ? (
                    <div className="mt-3 space-y-2">
                      <CoinPicker value={coin} onChange={setCoin} />
                      <p className="t-meta rounded-badge bg-pink-soft p-2 text-ink-600">
                        Next you get an address to send to. Payments are handled by ZazaPay. We never ask for your wallet password or recovery phrase. A crypto transfer cannot be reversed once sent.
                      </p>
                    </div>
                  ) : null}

                  {selected.online && selected.provider === "FLASH" ? (
                    <p className="t-meta mt-2 rounded-badge bg-pink-soft p-2 text-ink-600">
                      Flashcoin stays disabled until the original Flashcoin network, a Lazaada-controlled deposit address and a USD price source are verified.
                    </p>
                  ) : null}

                  {!selected.available ? (
                    <p role="alert" className="t-meta mt-2 text-mall">
                      {selected.disabledReason ?? "This payment method is not available right now."}
                    </p>
                  ) : null}
                </Section>
              ) : null}
              {totals}
            </>
          ) : null}

          {step === "confirm" ? (
            <>
              <Section className="mt-2 space-y-3 p-3" data-testid="confirm-summary">
                <h2 className="t-title">Check everything, then confirm</h2>
                <div>
                  <p className="t-meta font-semibold text-ink-600">Contact</p>
                  <p className="t-body">{contact.name}, {contact.phone}</p>
                  <button type="button" onClick={() => setStep("customer")} className="t-meta underline underline-offset-2">Change</button>
                </div>
                <div>
                  <p className="t-meta font-semibold text-ink-600">Deliver to</p>
                  <p className="t-body">{addr.name}, {addr.phone}</p>
                  <p className="t-body text-ink-600">{formatAddress(addr)}</p>
                  <p className="t-body text-ink-600">{opt.label}</p>
                  <button type="button" onClick={() => setStep("delivery")} className="t-meta underline underline-offset-2">Change</button>
                </div>
                <div>
                  <p className="t-meta font-semibold text-ink-600">Items</p>
                  {d.groups.map((g) => (
                    <p key={g.seller.id} className="t-body">{g.seller.name}: {g.items.reduce((n, i) => n + i.qty, 0)} item(s)</p>
                  ))}
                  <button type="button" onClick={() => setStep("review")} className="t-meta underline underline-offset-2">Review items</button>
                </div>
                <div>
                  <p className="t-meta font-semibold text-ink-600">Payment</p>
                  <p className="t-body">{selected?.label}{walletNeeded ? ` · ${maskPhone(phone)}` : ""}</p>
                  {!locked ? <button type="button" onClick={() => setStep("pay")} className="t-meta underline underline-offset-2">Change</button> : null}
                </div>
              </Section>
              {totals}
              <p className="t-meta mx-3 mb-2 text-ink-600" data-testid="exact-amount-note">
                {charged
                  ? `You will be asked to pay about ${charged}, which is ${total} in Ghana cedis. The exact amount is shown on Paystack's page before you pay.`
                  : selected?.provider === "ZAZAPAY"
                  ? `You will be shown an address, and asked to send ${ZAZAPAY_COINS[coin].asset} on ${ZAZAPAY_COINS[coin].network}, worth the order total. Your wallet or exchange may charge its own network fee.`
                  : selected?.online
                  ? `You will be asked to pay exactly ${total}. The amount is set by Lazaada and cannot be changed in the wallet prompt.`
                  : `You pay ${total} when your order arrives.`}
              </p>
            </>
          ) : null}

          {voucherProblem && step !== "review" ? (
            <p role="alert" className="t-body m-3 rounded-card bg-pink-soft p-3 text-mall" data-testid="voucher-problem">
              Your voucher takes nothing off this order. {voucherProblem}{" "}
              <button type="button" onClick={() => { setVoucherId(""); place.reset(); }} className="font-semibold underline underline-offset-2">Continue without it</button>
            </p>
          ) : null}
          {place.isError ? <p role="alert" className="t-body m-3 text-mall">{place.error.message}</p> : null}
          {retry.isError ? <p role="alert" className="t-body m-3 text-mall">{retry.error.message}</p> : null}

          <div className="fixed bottom-14 left-1/2 z-30 flex w-full max-w-[430px] -translate-x-1/2 items-center justify-between gap-2 border-t border-hairline bg-surface p-3 md:bottom-0 lg:max-w-3xl lg:px-6">
            {step !== "customer" ? (
              <button type="button" onClick={goBack} className="t-body rounded-pill border border-hairline px-4 py-2.5">
                Back
              </button>
            ) : (
              <span className="t-price text-pink">{total}</span>
            )}

            {step === "confirm" ? (
              <button
                key="confirm-order"
                type="button"
                onClick={confirmOrder}
                disabled={!canPlace()}
                className="rounded-pill bg-accent-orange px-8 py-2.5 t-body font-semibold text-white disabled:opacity-60"
              >
                {place.isPending || retry.isPending ? "Placing…" : selected?.online ? `Pay ${total}` : "Place order"}
              </button>
            ) : (
              <button
                key="next-step"
                type="button"
                onClick={goNext}
                aria-disabled={!canContinue(step)}
                className={`rounded-pill bg-pink px-8 py-2.5 t-body font-semibold text-white ${canContinue(step) ? "" : "opacity-60"}`}
              >
                {step === "review" ? "Continue to payment" : step === "pay" ? "Review and confirm" : "Continue"}
              </button>
            )}
          </div>
        </>
      ) : null}
    </form>
  );
}
