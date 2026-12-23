import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { AdminCategory, AdminProduct, AdminSeller } from "@lazaada/shared";
import { Icon } from "../../components/ui/Icon";
import { ErrorCard } from "../../components/ui/States";
import { usePhone } from "../../lib/useMediaQuery";
import { Pager, SelectCell, Table, TextCell, ToggleCell, inputCls, typedNumber } from "./cells";
import { PHONE_PRODUCTS_PER_PAGE, openProductId, statusTone, stockState, type Tone } from "./compact";
import { useAdminList, useAdminMutations, useCan, usePagedList } from "./hooks";
import { CheckBadges, ProductPricingPanel } from "./ProductPricingPanel";

const STATUS = ["ACTIVE", "DRAFT", "ARCHIVED"].map((s) => ({ value: s, label: s.toLowerCase() }));

const TONE: Record<Tone, string> = {
  good: "bg-accent-green/10 text-accent-green",
  warn: "bg-accent-orange/10 text-accent-orange",
  bad: "bg-mall/10 text-mall",
  muted: "bg-surface-alt text-ink-600",
};

type Opt = { value: string; label: string };
type Save = (id: string, body: Record<string, unknown>) => Promise<unknown>;

export function AdminProducts() {
  const [q, setQ] = useState("");
  const phone = usePhone();
  // a phone shows fewer, shorter cards; switching size goes back to page one, like any other filter change
  const list = usePagedList<AdminProduct>("products", { q: q.trim(), take: phone ? String(PHONE_PRODUCTS_PER_PAGE) : "" });
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(false);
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
      {
        onSuccess: () => {
          setForm({ title: "", price: "", categoryId: "", sellerId: "" });
          setAdding(false);
          setAdded(true);
        },
      },
    );
  };

  // on a phone the form folds away behind a button, and view-only roles do not get it at all
  const showForm = !phone || (mayManage && adding);

  return (
    <>
      {mayManage ? null : <p className="t-meta text-ink-600">Your role can view products but not change them.</p>}
      {phone && mayManage && !adding ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-expanded={false} onClick={() => { setAdding(true); setAdded(false); }} className="admin-btn rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white">New product</button>
          {added ? <p role="status" className="t-meta text-accent-green">Product added.</p> : null}
        </div>
      ) : null}
      <fieldset disabled={!mayManage} className="min-w-0 space-y-3">
      {showForm ? (
      <form onSubmit={submit} className="space-y-2 rounded-card bg-surface p-3" aria-label="Add product">
        <div className="flex items-center justify-between gap-2">
          <h2 className="t-title">Add product</h2>
          {phone ? <button type="button" onClick={() => setAdding(false)} className="t-meta rounded-pill border border-hairline px-3 py-1">Cancel</button> : null}
        </div>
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
      ) : null}
      </fieldset>

      {/* outside the fieldset: view-only roles can still search */}
      <input aria-label="Filter products" placeholder="Filter by title…" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} w-full bg-surface`} />
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data && phone ? (
        // a new search or page starts with its own choice of open card
        <ProductCards key={`${q.trim()}|${list.data.page}`} items={list.data.items} mayManage={mayManage} save={save} catOpts={catOpts} sellerOpts={sellerOpts} onPricing={setPricingId} />
      ) : list.data ? (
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

function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`t-meta rounded-pill px-2 py-0.5 font-semibold ${TONE[tone]}`}>{children}</span>;
}

/**
 * Phone list: one short line per product (title, price, status, stock). Tapping it opens the same editors the table
 * has, under the same labels, one product at a time so the page stays short.
 */
function ProductCards({ items, mayManage, save, catOpts, sellerOpts, onPricing }: {
  items: AdminProduct[]; mayManage: boolean; save: Save; catOpts: Opt[]; sellerOpts: Opt[]; onPricing: (id: string) => void;
}) {
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const open = openProductId(items, chosen);
  if (items.length === 0) return <p className="t-body rounded-card bg-surface p-3 text-ink-600">No products match.</p>;
  return (
    <ul aria-label="Products" className="space-y-2">
      {items.map((p) => {
        const expanded = open === p.id;
        const stock = stockState(p.stock);
        const panel = `product-${p.id}`;
        return (
          <li key={p.id} className="overflow-hidden rounded-card border border-hairline bg-surface">
            <button type="button" aria-expanded={expanded} aria-controls={panel} aria-label={`${expanded ? "Close" : "Open"} ${p.title}`}
              onClick={() => setChosen(expanded ? null : p.id)} className="flex w-full items-center gap-3 p-3 text-left">
              <span className="min-w-0 flex-1">
                <span className="t-body block truncate font-semibold">{p.title}</span>
                <span className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="t-body font-semibold tabular-nums text-pink">${p.price}</span>
                  <Pill tone={statusTone(p.status)}>{p.status.toLowerCase()}</Pill>
                  <Pill tone={stock.tone}>{stock.label}</Pill>
                </span>
              </span>
              <span aria-hidden="true" className={`shrink-0 text-ink-400 transition-transform ${expanded ? "-rotate-90" : "rotate-90"}`}><Icon name="chevron" size={18} /></span>
            </button>
            {expanded ? (
              <fieldset id={panel} disabled={!mayManage} className="min-w-0 space-y-2 border-t border-hairline p-3">
                <legend className="sr-only">Edit {p.title}</legend>
                <Row label="Title"><TextCell label={`title of ${p.title}`} value={p.title} onSave={(v) => save(p.id, { title: v })} /></Row>
                <div className="grid grid-cols-3 gap-2">
                  <Row label="Price USD"><TextCell mono label={`price of ${p.title}`} value={p.price} onSave={(v) => save(p.id, { price: v })} /></Row>
                  <Row label="Compare-at"><TextCell mono label={`compare-at price of ${p.title}`} value={p.compareAt ?? ""} onSave={(v) => save(p.id, { compareAt: v.trim() === "" ? null : v })} /></Row>
                  <Row label="Stock"><TextCell mono label={`stock of ${p.title}`} value={String(p.stock)} onSave={(v) => save(p.id, { stock: typedNumber(v) })} /></Row>
                </div>
                <Row label="Status"><SelectCell label={`status of ${p.title}`} value={p.status} options={STATUS} onSave={(v) => save(p.id, { status: v })} /></Row>
                <Row label="Category"><SelectCell label={`category of ${p.title}`} value={p.categoryId} options={catOpts} onSave={(v) => save(p.id, { categoryId: v })} /></Row>
                <Row label="Seller"><SelectCell label={`seller of ${p.title}`} value={p.sellerId} options={sellerOpts} onSave={(v) => save(p.id, { sellerId: v })} /></Row>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                  <span className="t-meta flex items-center gap-2 text-ink-600"><span aria-hidden="true">Free ship</span> <ToggleCell label={`free shipping for ${p.title}`} checked={p.freeShipping} onSave={(v) => save(p.id, { freeShipping: v })} /></span>
                  <span className="t-meta flex items-center gap-2 text-ink-600"><span aria-hidden="true">Coins</span> <ToggleCell label={`coins for ${p.title}`} checked={p.coinEligible} onSave={(v) => save(p.id, { coinEligible: v })} /></span>
                  <span className="t-meta text-ink-600">{p.soldCount} sold</span>
                </div>
                <CheckBadges checks={p.checks} />
                {mayManage ? <button type="button" aria-label={`Pricing for ${p.title}`} onClick={() => onPricing(p.id)} className="rounded-md border border-hairline px-3 py-1.5 text-sm">Pricing</button> : null}
              </fieldset>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <span className="t-meta block font-semibold text-ink-600">{label}</span>
      {children}
    </div>
  );
}
