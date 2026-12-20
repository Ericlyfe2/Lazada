import { useEffect, useState, type FormEvent } from "react";
import type { AdminCategory, AdminProduct, AdminSeller } from "@lazaada/shared";
import { ErrorCard } from "../../components/ui/States";
import { Pager, SelectCell, Table, TextCell, ToggleCell, inputCls, typedNumber } from "./cells";
import { useAdminList, useAdminMutations, useCan, usePagedList } from "./hooks";
import { CheckBadges, ProductPricingPanel } from "./ProductPricingPanel";

const STATUS = ["ACTIVE", "DRAFT", "ARCHIVED"].map((s) => ({ value: s, label: s.toLowerCase() }));

export function AdminProducts() {
  const [q, setQ] = useState("");
  const list = usePagedList<AdminProduct>("products", { q: q.trim() });
  const cats = useAdminList<AdminCategory>("categories");
  const sellers = useAdminList<Pick<AdminSeller, "id" | "name">>("products/sellers");
  const mayManage = useCan("products:manage");
  const { patch, create } = useAdminMutations("products");
  const [form, setForm] = useState({ title: "", price: "", categoryId: "", sellerId: "" });
  const [pricingId, setPricingId] = useState<string | null>(null);

  const save = (id: string, body: Record<string, unknown>) => patch.mutateAsync({ id, body });
  const catOpts = cats.data?.items.map((c) => ({ value: c.id, label: c.name })) ?? [];
  const sellerOpts = sellers.data?.items.map((s) => ({ value: s.id, label: s.name })) ?? [];

  useEffect(() => {
    if (!form.categoryId && catOpts[0]) setForm((f) => ({ ...f, categoryId: f.categoryId || catOpts[0]!.value }));
    if (!form.sellerId && sellerOpts[0]) setForm((f) => ({ ...f, sellerId: f.sellerId || sellerOpts[0]!.value }));
  }, [catOpts, form.categoryId, form.sellerId, sellerOpts]);

  const canSubmit = Boolean(form.title.trim() && form.price.trim() && (form.categoryId || catOpts[0]?.value) && (form.sellerId || sellerOpts[0]?.value));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const categoryId = form.categoryId || catOpts[0]?.value;
    const sellerId = form.sellerId || sellerOpts[0]?.value;
    if (!categoryId || !sellerId) return;
    create.mutate(
      { title: form.title, price: form.price, categoryId, sellerId },
      { onSuccess: () => setForm({ title: "", price: "", categoryId: "", sellerId: "" }) },
    );
  };

  return (
    <>
      {mayManage ? null : <p className="t-meta text-ink-600">Your role can view products but not change them.</p>}
      <fieldset disabled={!mayManage} className="min-w-0 space-y-3">
      <form onSubmit={submit} className="space-y-2 rounded-card bg-surface p-3" aria-label="Add product">
        <h2 className="t-title">Add product</h2>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          <input required aria-label="New product title" placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={`${inputCls} col-span-2`} />
          <input required aria-label="New product price in USD" placeholder="Price USD (45.50)" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className={inputCls} />
          <select aria-label="New product category" value={form.categoryId || catOpts[0]?.value || ""} onChange={(e) => setForm({ ...form, categoryId: e.target.value })} className={inputCls}>
            {catOpts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select aria-label="New product seller" value={form.sellerId || sellerOpts[0]?.value || ""} onChange={(e) => setForm({ ...form, sellerId: e.target.value })} className={inputCls}>
            {sellerOpts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        {create.isError ? <p role="alert" className="t-meta text-mall">{create.error.message}</p> : null}
        <button type="submit" disabled={create.isPending || !canSubmit} className="admin-btn rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white disabled:opacity-60">Add product</button>
      </form>

      <input aria-label="Filter products" placeholder="Filter by title…" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} w-full bg-surface`} />
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      </fieldset>
      {list.data ? (
        <fieldset disabled={!mayManage} className="min-w-0">
        <Table caption="Products" head={["Title", "Price USD", "Compare-at USD", "Stock", "Status", "Category", "Seller", "Free ship", "Coins", "Sold", "Checks"]}>
          {list.data.items.map((p) => (
            <tr key={p.id}>
              <td className="min-w-48"><TextCell label={`title of ${p.title}`} value={p.title} onSave={(v) => save(p.id, { title: v })} /></td>
              <td className="w-28"><TextCell mono label={`price of ${p.title}`} value={p.price} onSave={(v) => save(p.id, { price: v })} /></td>
              <td className="w-28"><TextCell mono label={`compare-at price of ${p.title}`} value={p.compareAt ?? ""} onSave={(v) => save(p.id, { compareAt: v.trim() === "" ? null : v })} /></td>
              <td className="w-20"><TextCell mono label={`stock of ${p.title}`} value={String(p.stock)} onSave={(v) => save(p.id, { stock: typedNumber(v) })} /></td>
              <td className="w-28"><SelectCell label={`status of ${p.title}`} value={p.status} options={STATUS} onSave={(v) => save(p.id, { status: v })} /></td>
              <td className="w-36"><SelectCell label={`category of ${p.title}`} value={p.categoryId} options={catOpts} onSave={(v) => save(p.id, { categoryId: v })} /></td>
              <td className="w-40"><SelectCell label={`seller of ${p.title}`} value={p.sellerId} options={sellerOpts} onSave={(v) => save(p.id, { sellerId: v })} /></td>
              <td className="px-2"><ToggleCell label={`free shipping for ${p.title}`} checked={p.freeShipping} onSave={(v) => save(p.id, { freeShipping: v })} /></td>
              <td className="px-2"><ToggleCell label={`coins for ${p.title}`} checked={p.coinEligible} onSave={(v) => save(p.id, { coinEligible: v })} /></td>
              <td className="t-meta px-2 text-ink-600">{p.soldCount}</td>
              <td className="min-w-32 px-2">
                <CheckBadges checks={p.checks} />
                {mayManage ? <button type="button" aria-label={`Pricing for ${p.title}`} onClick={() => setPricingId(p.id)} className="mt-1 rounded-md border border-hairline px-2 py-1 text-sm">Pricing</button> : null}
              </td>
            </tr>
          ))}
        </Table>
        </fieldset>
      ) : (
        <div className="skeleton h-40 rounded-card" aria-hidden="true" />
      )}
      <Pager data={list.data} noun="products" onPage={list.setPage} />
      {pricingId ? <ProductPricingPanel key={pricingId} id={pricingId} onClose={() => setPricingId(null)} /> : null}
      <p className="t-meta text-ink-400">Prices are base USD amounts. Other currencies are converted for display only.</p>
    </>
  );
}
