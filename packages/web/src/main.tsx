import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import "./styles/tokens.css";
import { AuthProvider } from "./providers/AuthProvider";
import { ToastProvider } from "./components/ui/Toast";
import { CurrencyProvider } from "./providers/CurrencyProvider";
import { QueryProvider } from "./providers/QueryProvider";
import { router } from "./app/routes";
import { SiteAnalytics } from "./lib/analytics";
import { SplashScreen } from "./components/ui/SplashScreen";

// A page left open across a deploy still points at script files the new build no longer has.
// Reload once to pick up the new build; if it happens again straight away, show the error instead.
window.addEventListener("vite:preloadError", (event) => {
  const key = "lazaada:chunk-reload";
  const last = Number(sessionStorage.getItem(key) ?? 0);
  if (Date.now() - last < 15_000) return;
  sessionStorage.setItem(key, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
createRoot(root).render(
  <StrictMode>
    <QueryProvider>
      <ToastProvider>
        <AuthProvider>
          <CurrencyProvider>
            <RouterProvider router={router} />
            <SiteAnalytics />
            <SplashScreen />
          </CurrencyProvider>
        </AuthProvider>
      </ToastProvider>
    </QueryProvider>
  </StrictMode>,
);
