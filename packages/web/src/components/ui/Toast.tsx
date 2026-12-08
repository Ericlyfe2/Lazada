import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type ToastTone = "success" | "error" | "info";
type ToastItem = { id: number; message: string; tone: ToastTone };

const ToastCtx = createContext<(message: string, tone?: ToastTone) => void>(() => undefined);

/** Small accessible toast system; no third-party dependency. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const push = useCallback((message: string, tone: ToastTone = "info") => {
    const id = Date.now() + Math.random();
    setItems((all) => [...all.slice(-2), { id, message, tone }]);
    window.setTimeout(() => setItems((all) => all.filter((t) => t.id !== id)), 5200);
  }, []);

  const value = useMemo(() => push, [push]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-16 z-50 flex flex-col items-center gap-2 px-4 md:bottom-6">
        {items.map((t) => (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            aria-live="polite"
            className={`toast-in pointer-events-auto w-full max-w-sm rounded-card border px-4 py-3 t-body shadow-lg ${
              t.tone === "success"
                ? "border-accent-green/30 bg-surface text-accent-green"
                : t.tone === "error"
                  ? "border-mall/30 bg-surface text-mall"
                  : "border-hairline bg-ink-900 text-white"
            }`}
          >
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast(): (message: string, tone?: ToastTone) => void {
  return useContext(ToastCtx);
}

/** Focus the first invalid field after a failed submit, without scrolling the page away. */
export function useFocusError(error: string | null | undefined): void {
  useEffect(() => {
    if (!error) return;
    const el = document.querySelector<HTMLElement>('[aria-invalid="true"]');
    el?.focus({ preventScroll: true });
  }, [error]);
}
