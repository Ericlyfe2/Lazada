import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { can, type AdminPermission } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";

/** Only hides or disables what the server would refuse anyway. */
export function useCan(permission: AdminPermission): boolean {
  return can(useAuth().user?.adminRole, permission);
}

export function useAdminList<T>(path: string, params = "") {
  return useQuery({ queryKey: ["admin", path, params], queryFn: () => api<{ items: T[] }>(`/admin/${path}${params}`) });
}

export function useAdminMutations(path: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["admin"] });
  return {
    patch: useMutation({ mutationFn: (v: { id: string; body: Record<string, unknown> }) => api(`/admin/${path}/${v.id}`, { method: "PATCH", body: v.body }), onSuccess: done }),
    create: useMutation({ mutationFn: (body: Record<string, unknown>) => api(`/admin/${path}`, { method: "POST", body }), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: string) => api(`/admin/${path}/${id}`, { method: "DELETE" }), onSuccess: done }),
  };
}

export interface Page<T> { items: T[]; total: number; page: number; take: number }

/** One server page of a list. Changing the search or a filter goes back to page one. */
export function usePagedList<T>(path: string, filters: Record<string, string>) {
  const base = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const [at, setAt] = useState({ base, page: 1 });
  const page = at.base === base ? at.page : 1;
  const query = `?${base}${base ? "&" : ""}page=${page}`;
  const list = useQuery({ queryKey: ["admin", path, query], queryFn: () => api<Page<T>>(`/admin/${path}${query}`), placeholderData: keepPreviousData });
  return { ...list, setPage: (next: number) => setAt({ base, page: next }) };
}
