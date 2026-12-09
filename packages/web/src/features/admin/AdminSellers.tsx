import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import type { AdminSeller } from "@lazaada/shared";
import { Link } from "react-router";
import { ErrorCard } from "../../components/ui/States";
import { SelectCell, Table, TextCell, ToggleCell, inputCls, typedNumber } from "./cells";
import { useAdminList, useAdminMutations, useCan } from "./hooks";

/** Counts up from zero when it first shows, unless the person asked for less motion. */
function CountUp({ to }: { to: number }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setN(to);
      return;
    }
    const start = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const t = Math.min(1, (now - start) / 900);
      setN(Math.round(to * (1 - (1 - t) ** 3)));
      if (t < 1) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [to]);
  return <>{n}</>;
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("");

const STATUS = ["PENDING", "APPROVED", "SUSPENDED", "REJECTED"].map((s) => ({ value: s, label: s.toLowerCase() }));

export function AdminSellers() {
  const mayManage = useCan("shops:manage");
  const list = useAdminList<AdminSeller>("sellers");
  const { patch, create } = useAdminMutations("sellers");
  const [form, setForm] = useState({ name: "", city: "", ownerEmail: "", isMall: false });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(form, { onSuccess: () => setForm({ name: "", city: "", ownerEmail: "", isMall: false }) });
  };
  const setStatus = (id: string, status: string) => {
    // a rejection needs a reason; a suspension may have one
    const reason = status === "REJECTED" || status === "SUSPENDED" ? window.prompt(`Why is this shop ${status.toLowerCase()}? The owner will see it.`) : "";
    if (reason === null) return Promise.resolve();
    return patch.mutateAsync({ id, body: { status, ...(reason.trim() ? { reason } : {}) } });
  };
  const items = list.data?.items ?? [];
  const totals = [
    ["Shops", items.length, "pink"],
    ["Approved", items.filter((s) => s.status === "APPROVED").length, "green"],
    ["Waiting", items.filter((s) => s.status === "PENDING").length, "gold"],
    ["LazMall", items.filter((s) => s.isMall).length, "red"],
  ] as const;
  return (
    <>
      {mayManage ? null : <p className="t-meta text-ink-600">Your role can view shops but not change them.</p>}
      {list.data ? (
        <ul className="admin-stats" aria-label="Shop totals">
          {totals.map(([label, n, tone], i) => (
            <li key={label} className="admin-stat" data-tone={tone} style={{ "--i": i } as CSSProperties}>
              <span className="admin-stat-n"><CountUp to={n} /></span>
              <span className="admin-stat-l">{label}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <fieldset disabled={!mayManage} className="min-w-0 space-y-3">
        <form onSubmit={submit} className="admin-form rounded-card bg-surface p-4" aria-label="Add seller">
          <label className="admin-field t-body">Name<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={`${inputCls} mt-1 block w-full`} /></label>
          <label className="admin-field t-body">City<input required value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} className={`${inputCls} mt-1 block w-full`} /></label>
          <label className="admin-field admin-field-wide t-body">Owner's account email<input required type="email" value={form.ownerEmail} onChange={(e) => setForm({ ...form, ownerEmail: e.target.value })} className={`${inputCls} mt-1 block w-full`} /></label>
          <label className="admin-form-mall t-body"><input type="checkbox" className="admin-switch" checked={form.isMall} onChange={(e) => setForm({ ...form, isMall: e.target.checked })} />LazMall</label>
          <button type="submit" disabled={create.isPending} className="admin-btn rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white">{create.isPending ? "Adding…" : "Add seller"}</button>
          {create.isError ? <p role="alert" className="t-meta text-mall" style={{ gridColumn: "1 / -1" }}>{create.error.message}</p> : null}
        </form>
        {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
        {list.data ? (
          <Table caption="Sellers" head={["Name", "Status", "Owner", "City", "Rating", "LazMall", "Products"]}>
            {list.data.items.map((s, i) => (
              <tr key={s.id} style={{ "--i": Math.min(i, 14) } as CSSProperties}>
                <td className="admin-name-cell">
                  <span className="admin-avatar" data-mall={s.isMall} aria-hidden="true">{initials(s.name)}</span>
                  <div className="min-w-0 flex-1">
                    <TextCell label={`name of ${s.name}`} value={s.name} onSave={(v) => patch.mutateAsync({ id: s.id, body: { name: v } })} />
                    <Link to={`/admin/sellers/${s.id}`} aria-label={`Open ${s.name}`} className="t-meta block px-1.5 font-semibold text-pink underline">Open shop page</Link>
                    <details className="t-meta px-1.5 text-ink-600">
                      <summary>Details</summary>
                      <dl>
                        {([["Applied", new Date(s.createdAt).toLocaleDateString()], ["Contact", s.contactName], ["Phone", s.phone], ["Sells", s.description], ["Category", s.category], ["Address", s.address], ["Returns", s.returnPolicy], ["Reason", s.statusReason]] as const)
                          .filter(([, v]) => v)
                          .map(([k, v]) => <div key={k}><dt className="inline font-semibold">{k}: </dt><dd className="inline">{v}</dd></div>)}
                      </dl>
                    </details>
                  </div>
                </td>
                <td className="w-32"><SelectCell label={`status of ${s.name}`} value={s.status} options={STATUS} onSave={(v) => setStatus(s.id, v)} /></td>
                <td className="admin-owner t-meta px-2 text-ink-600">{s.ownerEmail ?? "—"}</td>
                <td><TextCell label={`city of ${s.name}`} value={s.city} onSave={(v) => patch.mutateAsync({ id: s.id, body: { city: v } })} /></td>
                <td className="w-20"><TextCell mono label={`rating of ${s.name}`} value={s.rating.toFixed(1)} onSave={(v) => patch.mutateAsync({ id: s.id, body: { rating: typedNumber(v) } })} /></td>
                <td className="px-2"><ToggleCell label={`LazMall for ${s.name}`} checked={s.isMall} onSave={(v) => patch.mutateAsync({ id: s.id, body: { isMall: v } })} /></td>
                <td className="px-2"><span className="admin-count">{s.productCount}</span></td>
              </tr>
            ))}
          </Table>
        ) : <div className="skeleton h-32 rounded-card" aria-hidden="true" />}
      </fieldset>
    </>
  );
}
