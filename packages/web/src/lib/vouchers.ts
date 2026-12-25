import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { VoucherView } from "@lazaada/shared";
import { api } from "./api";
import { useAuth } from "../providers/AuthProvider";
import { useCurrency } from "../providers/CurrencyProvider";

/** The vouchers this person can claim, and the ones they have. What is left changes all day, so every visit asks again. */
export function useVouchers() {
  const { user, ready } = useAuth();
  const { currency } = useCurrency();
  return useQuery({ queryKey: ["vouchers", user?.id ?? "guest", currency], queryFn: () => api<{ items: VoucherView[] }>("/vouchers"), enabled: ready, staleTime: 0 });
}

export function useClaimVoucher() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<VoucherView>(`/vouchers/${id}/claim`, { method: "POST" }),
    // also after a refusal: it was refused because something changed
    onSettled: () => qc.invalidateQueries({ queryKey: ["vouchers"] }),
  });
}
