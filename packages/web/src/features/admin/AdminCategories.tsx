import { useState, type FormEvent } from "react";
import type { AdminCategory } from "@lazaada/shared";
import { ErrorCard } from "../../components/ui/States";
import { Table, TextCell, inputCls, typedNumber } from "./cells";
import { useAdminList, useAdminMutations, useCan } from "./hooks";

export function AdminCategories() {
  const mayManage = useCan("products:manage");
  const list = useAdminList<AdminCategory>("categories");
  const { patch, create, remove } = useAdminMutations("categories");
  const [name, setName] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({ name }, { onSuccess: () => setName("") });
  };
  return (
    <>
      {mayManage ? null : <p className="t-meta text-ink-600">Your role can view categories but not change them.</p>}
      <fieldset disabled={!mayManage} className="min-w-0 space-y-3">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2 rounded-card bg-surface p-3" aria-label="Add category">
        <label className="t-body">New category
          <input required value={name} onChange={(e) => setName(e.target.value)} className={`${inputCls} mt-1 block`} />
        </label>
        <button type="submit" disabled={create.isPending} className="admin-btn rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white">Add category</button>
        {create.isError ? <p role="alert" className="t-meta w-full text-mall">{create.error.message}</p> : null}
      </form>
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {remove.isError ? <p role="alert" className="t-body text-mall">{remove.error.message}</p> : null}
      {list.data ? (
        <Table caption="Categories" head={["Name", "Slug", "Order", "Products", ""]}>
          {list.data.items.map((c) => (
            <tr key={c.id}>
              <td><TextCell label={`name of ${c.name}`} value={c.name} onSave={(v) => patch.mutateAsync({ id: c.id, body: { name: v } })} /></td>
              <td><TextCell label={`slug of ${c.name}`} value={c.slug} onSave={(v) => patch.mutateAsync({ id: c.id, body: { slug: v } })} /></td>
              <td className="w-20"><TextCell mono label={`order of ${c.name}`} value={String(c.sort)} onSave={(v) => patch.mutateAsync({ id: c.id, body: { sort: typedNumber(v) } })} /></td>
              <td className="t-meta px-2 text-ink-600">{c.productCount}</td>
              <td className="px-2"><button type="button" aria-label={`Delete ${c.name}`} onClick={() => { if (window.confirm(`Delete the category ${c.name}?`)) remove.mutate(c.id); }} className="t-meta text-mall">Delete</button></td>
            </tr>
          ))}
        </Table>
      ) : <div className="skeleton h-32 rounded-card" aria-hidden="true" />}
      </fieldset>
    </>
  );
}
