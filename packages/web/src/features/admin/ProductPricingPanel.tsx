/** Cost, price, picture and checks for one product. Nothing shoppers pay changes until the cost is confirmed. */
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { CHECK_LABELS, decimalToMinor, minorToDecimalString, quotePrice, type ProductCheck, type ProductPricingView } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { Icon } from "../../components/ui/Icon";
import { noPhoto } from "../../lib/imageFallback";
import { inputCls } from "./cells";

export function CheckBadges({ checks }: { checks: ProductCheck[] | null }) {
  if (!checks) return <span className="t-meta text-ink-400">Not tracked</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {checks.map((c) => <span key={c} className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${c === "VERIFIED" ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}`}>{CHECK_LABELS[c]}</span>)}
    </span>
  );
}

const EMPTY = {
  competitorPrice: "", competitorName: "", competitorUrl: "", competitorPageDate: "", competitorCheckedAt: "",
  supplierName: "", supplierUrl: "", supplierCurrency: "USD", supplierCost: "",
  shipping: "0", duties: "0", taxes: "0", localDelivery: "0", other: "0", method: "MARGIN", value: "", reviewNote: "",
};
type Form = typeof EMPTY;

const formOf = (v: ProductPricingView): Form => {
  const p = v.pricing;
  if (!p) return EMPTY;
  return Object.fromEntries(Object.keys(EMPTY).map((k) => [k, (p as unknown as Record<string, string | null>)[k] ?? EMPTY[k as keyof Form]])) as Form;
};
const isMoney = (s: string) => /^\d{1,9}(\.\d{1,2})?$/.test(s);
const usd = (minor: bigint) => `$${minorToDecimalString(minor, 2)}`;

/** The figures as typed, worked out with the same arithmetic the server uses. Dollar suppliers only. */
function preview(f: Form) {
  const amounts = [f.shipping, f.duties, f.taxes, f.localDelivery, f.other].map((x) => x || "0");
  if (f.supplierCurrency !== "USD" || !isMoney(f.supplierCost) || !amounts.every(isMoney)) return null;
  const [shippingMinor, dutiesMinor, taxesMinor, localDeliveryMinor, otherMinor] = amounts.map((x) => decimalToMinor(x, "USD")) as [bigint, bigint, bigint, bigint, bigint];
  return quotePrice(
    { supplierCostMinor: decimalToMinor(f.supplierCost, "USD"), supplierFxScaled: 100_000_000n, shippingMinor, dutiesMinor, taxesMinor, localDeliveryMinor, otherMinor },
    f.method as "MARGIN" | "MARKUP" | "PROFIT",
    isMoney(f.value) ? decimalToMinor(f.value, "USD") : null,
  );
}

const button = "rounded-pill px-4 py-2 t-body font-semibold disabled:opacity-50";

export function ProductPricingPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const view = useQuery({ queryKey: ["admin", "pricing", id], queryFn: () => api<ProductPricingView>(`/admin/products/${id}/pricing`) });
  const v = view.data;
  const [typed, setTyped] = useState<Form | null>(null);
  const form = typed ?? (v ? formOf(v) : EMPTY);
  const [picture, setPicture] = useState<{ url: string; source: string; attribution: string; status: string } | null>(null);
  const pic = picture ?? { url: v?.product.images[0] ?? "", source: v?.pricing?.imageSource ?? "", attribution: v?.product.attribution ?? "", status: v?.pricing?.imageStatus === "EXACT" ? "EXACT" : "GENERIC" };
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (done: string, fn: () => Promise<unknown>) => {
    setBusy(true); setMsg(null); setErr(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["admin"] });
      setMsg(done);
      return true;
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : "Action failed");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const opt = (s: string) => (s.trim() === "" ? null : s.trim());
    void act("Pricing saved.", () => api(`/admin/products/${id}/pricing`, {
      method: "PUT",
      body: {
        ...form,
        competitorPrice: opt(form.competitorPrice), competitorPageDate: opt(form.competitorPageDate), competitorCheckedAt: opt(form.competitorCheckedAt),
        supplierCost: opt(form.supplierCost), value: opt(form.value),
        shipping: form.shipping || "0", duties: form.duties || "0", taxes: form.taxes || "0", localDelivery: form.localDelivery || "0", other: form.other || "0",
      },
    })).then((ok) => ok && setTyped(null));
  };

  const upload = async (file: File) => {
    const link = await api<{ uploadUrl: string; publicUrl: string; headers: Record<string, string> }>(`/admin/products/${id}/uploads`, { method: "POST", body: { contentType: file.type, size: file.size } });
    const res = await fetch(link.uploadUrl, { method: "PUT", headers: link.headers, body: file });
    if (!res.ok) throw new Error("The upload did not go through. Try again.");
    setPicture({ ...pic, url: link.publicUrl, source: pic.url === link.publicUrl ? pic.source : "Our own upload", attribution: "" });
  };

  const input = (key: keyof Form, text: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block t-meta font-semibold">{text}
      <input className={`${inputCls} mt-1 w-full bg-surface font-normal`} value={form[key]} onChange={(e) => setTyped({ ...form, [key]: e.target.value })} {...props} />
    </label>
  );
  const money = { inputMode: "decimal" as const, pattern: "\\d{1,9}(\\.\\d{1,2})?" };
  const live = preview(form);
  const unsaved = typed !== null;

  // on the page body: inside the admin frame it would sit under the phone's bottom bar
  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" role="dialog" aria-modal="true" aria-label="Product pricing">
      <div className="h-full w-full max-w-2xl overflow-y-auto bg-surface shadow-xl">
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-hairline bg-surface px-4 py-3">
          <h3 className="t-title min-w-0 truncate">{v?.product.title ?? "Product"}</h3>
          <button type="button" aria-label="Close" onClick={onClose} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-hairline"><Icon name="close" size={16} /></button>
        </header>
        <div className="space-y-4 p-4">
          {view.isLoading ? <p className="t-body text-ink-600">Loading…</p> : null}
          {view.isError ? <ErrorCard onRetry={() => void view.refetch()} /> : null}
          {msg ? <p role="status" className="rounded-card bg-green-50 px-3 py-2 t-body text-green-800">{msg}</p> : null}
          {err ? <p role="alert" className="rounded-card bg-red-50 px-3 py-2 t-body text-red-800">{err}</p> : null}
          {v ? (
            <>
              <div className="flex flex-wrap items-center gap-2 t-meta text-ink-600">
                <CheckBadges checks={v.checks} />
                <span>{[v.product.brand, v.product.model].filter(Boolean).join(" ")} · {v.product.category} · {v.product.seller} · {v.product.status.toLowerCase()}</span>
                <span className="font-semibold text-ink-900">Shoppers pay ${v.product.price}</span>
                {v.atCurrentPrice ? <span>(profit ${v.atCurrentPrice.profit}, {(v.atCurrentPrice.marginBps / 100).toFixed(2)}% margin)</span> : null}
              </div>

              <form aria-label="Cost and price" className="space-y-3" onSubmit={save}>
                <fieldset className="space-y-2 rounded-card border border-hairline p-3">
                  <legend className="t-meta px-1 font-semibold">Competitor price (reference only, never used as your cost)</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {input("competitorPrice", "Competitor price (USD)", money)}
                    {input("competitorName", "Competitor", { maxLength: 160 })}
                    {input("competitorUrl", "Competitor page", { type: "url" })}
                    {input("competitorPageDate", "Date on their page", { type: "date" })}
                    {input("competitorCheckedAt", "Date you checked it", { type: "date" })}
                  </div>
                </fieldset>
                <fieldset className="space-y-2 rounded-card border border-hairline p-3">
                  <legend className="t-meta px-1 font-semibold">Your supplier and costs</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {input("supplierName", "Supplier", { maxLength: 160 })}
                    {input("supplierUrl", "Supplier product page", { type: "url" })}
                    <label className="block t-meta font-semibold">Supplier currency
                      <select className={`${inputCls} mt-1 w-full bg-surface font-normal`} value={form.supplierCurrency} onChange={(e) => setTyped({ ...form, supplierCurrency: e.target.value })}>
                        {["USD", "GHS", "GBP", "EUR", "CNY"].map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </label>
                    {input("supplierCost", `Supplier cost (${form.supplierCurrency})`, money)}
                    {input("shipping", "International shipping (USD)", money)}
                    {input("duties", "Import duties (USD)", money)}
                    {input("taxes", "Taxes (USD)", money)}
                    {input("localDelivery", "Local delivery (USD)", money)}
                    {input("other", "Other expenses (USD)", money)}
                    <label className="block t-meta font-semibold">Price by
                      <select className={`${inputCls} mt-1 w-full bg-surface font-normal`} value={form.method} onChange={(e) => setTyped({ ...form, method: e.target.value })}>
                        <option value="MARGIN">Profit margin (% of price)</option>
                        <option value="MARKUP">Markup (% of landed cost)</option>
                        <option value="PROFIT">Fixed profit (USD)</option>
                      </select>
                    </label>
                    {input("value", form.method === "PROFIT" ? "Profit (USD)" : form.method === "MARKUP" ? "Markup (%)" : "Profit margin (%)", money)}
                  </div>
                  <div className="rounded-card bg-surface-alt p-3 t-body" data-testid="price-preview">
                    {live ? (
                      <p>Landed cost <strong>{usd(live.landedMinor)}</strong> → selling price <strong>{usd(live.sellingMinor)}</strong>, profit <strong>{usd(live.profitMinor)}</strong> ({(live.marginBps / 100).toFixed(2)}% margin, {(live.markupBps / 100).toFixed(2)}% markup)</p>
                    ) : !unsaved && v.quote ? (
                      <p>Landed cost <strong>${v.quote.landed}</strong> → selling price <strong>${v.quote.selling}</strong>, profit <strong>${v.quote.profit}</strong> ({(v.quote.marginBps / 100).toFixed(2)}% margin)</p>
                    ) : form.supplierCost === "" ? (
                      <p className="text-ink-600">Cost unverified: selling price pending. Enter what your supplier really charges.</p>
                    ) : (
                      <p className="text-ink-600">{form.supplierCurrency === "USD" ? "Enter the margin, markup or profit to see the price." : "Save to see the figures in dollars."}</p>
                    )}
                  </div>
                </fieldset>
                {input("reviewNote", "Review note (anything inconsistent; clear it once resolved)", { maxLength: 500 })}
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={busy || !unsaved} className={`${button} bg-ink-900 text-white`}>Save pricing</button>
                  <button type="button" disabled={busy || unsaved || !v.pricing || Boolean(v.pricing.costVerifiedAt)} className={`${button} bg-pink text-white`} onClick={() => void act("Cost confirmed. Shoppers now pay the calculated price.", () => api(`/admin/products/${id}/pricing/verify`, { method: "POST" }))}>Confirm cost and set price</button>
                  {v.pricing?.costVerifiedAt ? <span className="self-center t-meta text-ink-600">Confirmed {new Date(v.pricing.costVerifiedAt).toLocaleDateString()}</span> : null}
                </div>
              </form>

              <form
                aria-label="Product picture"
                className="space-y-2 rounded-card border border-hairline p-3"
                onSubmit={(e) => { e.preventDefault(); void act("Picture saved.", () => api(`/admin/products/${id}/image`, { method: "PUT", body: pic })).then((ok) => ok && setPicture(null)); }}
              >
                <h4 className="t-body font-semibold">Picture</h4>
                <div className="flex flex-wrap gap-3">
                  {pic.url ? <img src={pic.url} onError={noPhoto} alt={`Current picture of ${v.product.title}`} className="h-28 w-28 rounded-card border border-hairline object-contain" /> : null}
                  <div className="min-w-48 flex-1 space-y-2">
                    <label className="block t-meta font-semibold">Upload a photo (JPG, PNG or WebP, up to 5 MB)
                      <input type="file" accept="image/jpeg,image/png,image/webp" className="mt-1 block w-full t-meta font-normal" disabled={busy}
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) void act("Photo uploaded. Save the picture to use it.", () => upload(f)); }} />
                    </label>
                    <label className="block t-meta font-semibold">Or a photo address
                      <input type="url" required className={`${inputCls} mt-1 w-full bg-surface font-normal`} value={pic.url} onChange={(e) => setPicture({ ...pic, url: e.target.value })} />
                    </label>
                  </div>
                </div>
                <label className="block t-meta font-semibold">Where it came from
                  <input required minLength={3} maxLength={300} className={`${inputCls} mt-1 w-full bg-surface font-normal`} value={pic.source} onChange={(e) => setPicture({ ...pic, source: e.target.value })} />
                </label>
                <label className="block t-meta font-semibold">Photo credit (shown to shoppers)
                  <input maxLength={300} className={`${inputCls} mt-1 w-full bg-surface font-normal`} value={pic.attribution} onChange={(e) => setPicture({ ...pic, attribution: e.target.value })} />
                </label>
                <label className="block t-meta font-semibold">What it shows
                  <select className={`${inputCls} mt-1 w-full bg-surface font-normal`} value={pic.status} onChange={(e) => setPicture({ ...pic, status: e.target.value })}>
                    <option value="EXACT">This exact model</option>
                    <option value="GENERIC">An illustration or a similar item (labelled for shoppers)</option>
                  </select>
                </label>
                <button type="submit" disabled={busy} className={`${button} border border-hairline`}>Save picture</button>
              </form>

              <div className="flex flex-wrap items-center gap-2">
                {([["ACTIVE", "Publish"], ["DRAFT", "Unpublish"], ["ARCHIVED", "Archive"]] as const).map(([status, text]) => (
                  <button key={status} type="button" disabled={busy || v.product.status === status} className={`${button} border border-hairline`}
                    onClick={() => void act(status === "ACTIVE" ? "Product is on sale." : status === "DRAFT" ? "Product is hidden as a draft." : "Product archived.", () => api(`/admin/products/${id}`, { method: "PATCH", body: { status } }))}>{text}</button>
                ))}
                {v.product.status === "ARCHIVED" ? <span className="t-meta text-ink-600">Archived. Unpublish to restore it as a draft.</span> : null}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
