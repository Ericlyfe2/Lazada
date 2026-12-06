import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";

export function useAdminList<T>(path: string, params = "") {
  return useQuery({ queryKey: ["admin", path, params], queryFn: () => api<{ items: T[] }>(`/admin/${path}${params}`) });
}

export function useAdminMutations(path: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["admin", path] });
  return {
    patch: useMutation({ mutationFn: (v: { id: string; body: Record<string, unknown> }) => api(`/admin/${path}/${v.id}`, { method: "PATCH", body: v.body }), onSuccess: done }),
    create: useMutation({ mutationFn: (body: Record<string, unknown>) => api(`/admin/${path}`, { method: "POST", body }), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: string) => api(`/admin/${path}/${id}`, { method: "DELETE" }), onSuccess: done }),
  };
}
