import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdminProduct, CategoryNode, Earnings, ShipmentView, Shop } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";
import { EmptyState, ErrorCard } from "../../components/ui/States";
import { SelectCell, Table, TextCell, inputCls } from "../admin/cells";

const STATUS = ["ACTIVE", "DRAFT", "ARCHIVED"].map((s) => ({ value: s, label: s.toLowerCase() }));
const primary = "rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white disabled:opacity-60";

export function SellerPage() {
  const { user, ready } = useAuth();
  const me = useQuery({ queryKey: ["seller", "me"], queryFn: () => api<{ shop: Shop | null }>("/seller/me"), enabled: Boolean(user) });
  const [tab, setTab] = useState<"Products" | "Orders" | "Earnings">("Products");
  if (!ready) return null;
  if (!user) return <Navigate to="/login?next=/sell" replace />;
  if (me.isError) return <ErrorCard onRetry={() => void me.refetch()} />;
  if (!me.data) return <div className="skeleton m-2 h-40 rounded-card" aria-hidden="true" />;
  const { shop } = me.data;

  return (
    <div className="pb-4">
      <header className="bg-surface px-3 pt-3">
        <h1 className="t-display pb-2">{shop ? shop.name : "Sell on Lazaada"}</h1>
        {shop?.status === "APPROVED" || shop?.status === "SUSPENDED" ? (
          <div role="tablist" aria-label="Shop sections" className="flex gap-5">
            {(["Products", "Orders", "Earnings"] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                className={`t-body border-b-2 py-2 ${tab === t ? "border-pink font-semibold text-pink" : "border-transparent text-ink-600"}`}>{t}</button>
            ))}
          </div>
        ) : null}
      </header>
      <div className="space-y-3 p-2">
        {shop?.status === "REJECTED" ? <p role="status" className="t-body rounded-card bg-surface p-3">Your application was rejected: {shop.statusReason} Correct it and apply again.</p> : null}
        {!shop || shop.status === "REJECTED" ? <ApplyForm /> : null}
        {shop?.status === "PENDING" ? <EmptyState title="Your shop is waiting for approval." action={{ label: "Keep shopping", to: "/" }} /> : null}
        {shop?.status === "SUSPENDED" ? <p role="status" className="t-body rounded-card bg-surface p-3">Your shop is suspended{shop.statusReason ? `: ${shop.statusReason}` : "."} You can still finish open orders and see your earnings.</p> : null}
        {shop?.status === "APPROVED" || shop?.status === "SUSPENDED" ? (tab === "Products" ? <MyProducts /> : tab === "Orders" ? <MyOrders /> : <MyEarnings />) : null}
      </div>
    </div>
  );
}

const FIELDS = [
  ["name", "Shop name", true], ["city", "City", true], ["contactName", "Your full name", true], ["phone", "Contact phone", true],
  ["description", "What you sell", true], ["category", "Business category", false], ["address", "Business address", false], ["returnPolicy", "Return policy", false],
] as const;

function ApplyForm() {
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: "", city: "", contactName: "", phone: "", description: "", category: "", address: "", returnPolicy: "" });
  const apply = useMutation({
    mutationFn: () => api("/seller/apply", { method: "POST", body: form }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["seller"] }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    apply.mutate();
  };
  return (
    <form onSubmit={submit} className="space-y-2 rounded-card bg-surface p-3">
      <p className="t-body text-ink-600">Open your own shop. We check each application before it goes live.</p>
      {FIELDS.map(([key, label, required]) => (
        <label key={key} className="t-body block">{label}{required ? "" : " (optional)"}
          <input required={required} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} className={`${inputCls} mt-1 block w-full`} />
        </label>
      ))}
      {apply.isError ? <p role="alert" className="t-meta text-mall">{apply.error.message}</p> : null}
      <button type="submit" disabled={apply.isPending} className={primary}>Apply</button>
    </form>
  );
}

function MyProducts() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["seller", "products"], queryFn: () => api<{ items: AdminProduct[] }>("/seller/products") });
  const cats = useQuery({ queryKey: ["categories"], queryFn: () => api<{ categories: CategoryNode[] }>("/categories") });
  const done = () => qc.invalidateQueries({ queryKey: ["seller", "products"] });
  const patch = useMutation({ mutationFn: (v: { id: string; body: object }) => api(`/seller/products/${v.id}`, { method: "PATCH", body: v.body }), onSuccess: done });
  const create = useMutation({ mutationFn: (body: object) => api("/seller/products", { method: "POST", body }), onSuccess: done });
  const empty = { title: "", price: "", stock: "", categoryId: "", imageUrl: "" };
  const [form, setForm] = useState(empty);
  const options = cats.data?.categories ?? [];
  const categoryId = form.categoryId || options[0]?.id || "";
  const save = (id: string, body: object) => patch.mutateAsync({ id, body });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const link = await api<{ uploadUrl: string; publicUrl: string; headers: Record<string, string> }>("/seller/uploads", {
        method: "POST",
        body: { contentType: file.type, size: file.size },
      });
      const sent = await fetch(link.uploadUrl, { method: "PUT", headers: link.headers, body: file });
      if (!sent.ok) throw new Error("The photo did not upload. Try again.");
      return link.publicUrl;
    },
    onSuccess: (imageUrl) => setForm((f) => ({ ...f, imageUrl })),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({ title: form.title, price: form.price, stock: Number(form.stock), categoryId, ...(form.imageUrl.trim() ? { imageUrl: form.imageUrl.trim() } : {}) }, { onSuccess: () => { setForm(empty); upload.reset(); (e.target as HTMLFormElement).reset(); } });
  };
  return (
    <>
      <form onSubmit={submit} className="grid grid-cols-2 gap-2 rounded-card bg-surface p-3" aria-label="Add product">
        <input required aria-label="New product title" placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={`${inputCls} col-span-2`} />
        <input required aria-label="New product price in GH₵" placeholder="Price GH₵" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className={inputCls} />
        <input required aria-label="New product stock" placeholder="Stock" type="number" min={0} value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} className={inputCls} />
        <select aria-label="New product category" value={categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })} className={`${inputCls} col-span-2`}>
          {options.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label className="t-body col-span-2">Upload a photo
          <input type="file" accept="image/jpeg,image/png,image/webp" className="t-meta mt-1 block w-full"
            onChange={(e) => { const file = e.target.files?.[0]; if (file) upload.mutate(file); }} />
        </label>
        {upload.isPending ? <p className="t-meta col-span-2 text-ink-600">Uploading…</p> : null}
        {upload.isError ? <p role="alert" className="t-meta col-span-2 text-mall">{upload.error.message}</p> : null}
        <input type="url" aria-label="New product photo link" placeholder="Photo link (https://…, optional)" value={form.imageUrl} onChange={(e) => setForm({ ...form, imageUrl: e.target.value })} className={`${inputCls} col-span-2`} />
        {create.isError ? <p role="alert" className="t-meta col-span-2 text-mall">{create.error.message}</p> : null}
        <button type="submit" disabled={create.isPending || upload.isPending || !categoryId} className={`${primary} col-span-2`}>Add product</button>
      </form>
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data?.items.length === 0 ? <p className="t-body p-3 text-center text-ink-600">No products yet. Add your first one above.</p> : null}
      {list.data?.items.length ? (
        <Table caption="Your products" head={["Title", "Price GH₵", "Stock", "Status", "Sold"]}>
          {list.data.items.map((p) => (
            <tr key={p.id}>
              <td className="min-w-48"><TextCell label={`title of ${p.title}`} value={p.title} onSave={(v) => save(p.id, { title: v })} /></td>
              <td className="w-28"><TextCell mono label={`price of ${p.title}`} value={p.price} onSave={(v) => save(p.id, { price: v })} /></td>
              <td className="w-24"><TextCell mono label={`stock of ${p.title}`} value={String(p.stock)} onSave={(v) => save(p.id, { stock: Number(v) })} /></td>
              <td className="w-28"><SelectCell label={`status of ${p.title}`} value={p.status} options={STATUS} onSave={(v) => save(p.id, { status: v })} /></td>
              <td className="t-meta px-2 text-ink-600">{p.soldCount}</td>
            </tr>
          ))}
        </Table>
      ) : null}
    </>
  );
}

const ACTIONS: Record<string, [status: string, label: string][]> = {
  PROCESSING: [["SHIPPED", "Mark shipped"], ["CANCELLED", "Cancel"]],
  SHIPPED: [["DELIVERED", "Mark delivered"], ["RETURNED", "Returned"]],
  DELIVERED: [["RETURNED", "Returned"]],
};

const PAYMENT_LABEL: Record<string, string> = {
  MTN_MOMO: "MTN Mobile Money", TELECEL_CASH: "Telecel Cash", FLASH: "Flashcoin", MOMO: "Mobile money on delivery", COD: "Cash on delivery",
};
const ONLINE = new Set(["MTN_MOMO", "TELECEL_CASH", "FLASH"]);
type SellerPayment = NonNullable<ShipmentView["payment"]>;

/** True while an online order has no provider-verified payment, so it must not be sent yet. */
function awaitingPayment(p: ShipmentView["payment"]): boolean {
  return p !== null && ONLINE.has(p.method) && !(p.status === "PAID" && p.verified);
}

function paymentState(p: SellerPayment): string {
  if (p.status === "PAID") return p.verified ? "Paid (verified by the provider)" : "Marked paid by Lazaada";
  if (p.status === "REFUNDED") return "Refunded";
  if (p.status === "VOID") return "Cancelled";
  return ONLINE.has(p.method) ? "Waiting for the customer's payment. Do not send yet." : "To be collected on delivery";
}

function MyOrders() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["seller", "orders"], queryFn: () => api<{ items: ShipmentView[] }>("/seller/orders") });
  const move = useMutation({
    mutationFn: (v: { id: string; status: string }) => api(`/seller/orders/${v.id}`, { method: "PATCH", body: { status: v.status } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["seller"] }),
  });
  if (list.isError) return <ErrorCard onRetry={() => void list.refetch()} />;
  if (!list.data) return <div className="skeleton h-32 rounded-card" aria-hidden="true" />;
  if (list.data.items.length === 0) return <p className="t-body p-3 text-center text-ink-600">No orders yet.</p>;
  return (
    <>
      {move.isError ? <p role="alert" className="t-body text-mall">{move.error.message}</p> : null}
      <ul className="space-y-2">
        {list.data.items.map((s) => (
          <li key={s.id} className="rounded-card bg-surface p-3">
            <div className="flex justify-between">
              <span className="t-meta text-ink-600">{new Date(s.placedAt).toLocaleDateString()}</span>
              <span className="t-badge rounded-badge bg-pink-soft px-1.5 py-0.5 text-pink">{s.status}</span>
            </div>
            {s.payment ? (
              <p className="t-meta mt-1 text-ink-600" data-testid="seller-payment">
                {PAYMENT_LABEL[s.payment.method] ?? s.payment.method}: {paymentState(s.payment)}
              </p>
            ) : null}
            <ul className="t-body mt-1">{s.items.map((i, n) => <li key={n}>{i.qty}× {i.title}</li>)}</ul>
            {s.address ? <p className="t-meta mt-1 text-ink-600">{s.address.name}, {s.address.phone}, {s.address.line1}, {s.address.city}, {s.address.region}</p> : null}
            <div className="mt-2 flex items-center justify-between">
              <span className="t-price">GH₵ {s.total}</span>
              <span className="flex gap-2">
                {(ACTIONS[s.status] ?? []).map(([status, label]) => {
                  const waiting = status === "SHIPPED" && awaitingPayment(s.payment);
                  return (
                    <button key={status} type="button" disabled={move.isPending || waiting}
                      title={waiting ? "Wait for the verified payment before sending this order" : undefined}
                      onClick={() => move.mutate({ id: s.id, status })}
                      className="rounded-pill border border-pink/40 px-3 py-1.5 t-meta font-semibold text-pink disabled:opacity-60">{label}</button>
                  );
                })}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function MyEarnings() {
  const q = useQuery({ queryKey: ["seller", "earnings"], queryFn: () => api<Earnings>("/seller/earnings") });
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="skeleton h-32 rounded-card" aria-hidden="true" />;
  const e = q.data;
  const rows: [string, string][] = [["Next payout", e.owed], ["Ready to pay", e.due], ["Waiting for delivery or payment", e.waiting], ["Returns to take back", e.deductions], ["Paid to you", e.paid]];
  return (
    <>
      <dl className="rounded-card bg-surface p-3">
        {rows.map(([label, value]) => (
          <div key={label} className="t-body flex justify-between py-1">
            <dt className="text-ink-600">{label}</dt>
            <dd className="tabular-nums">GH₵ {value}</dd>
          </div>
        ))}
      </dl>
      <p className="t-meta px-1 text-ink-600">Lazaada keeps {e.commissionPercent}% of item prices and the delivery fee.</p>
      {e.payouts.length ? (
        <ul className="divide-y divide-hairline rounded-card bg-surface px-3">
          {e.payouts.map((p) => (
            <li key={p.id} className="t-body flex justify-between gap-2 py-2">
              <span className="truncate">{new Date(p.createdAt).toLocaleDateString()} · {p.reference}</span>
              <span className="tabular-nums">GH₵ {p.amount}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
