import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import "./styles/tokens.css";
import { AuthProvider } from "./providers/AuthProvider";
import { ToastProvider } from "./components/ui/Toast";
import { CurrencyProvider } from "./providers/CurrencyProvider";
import { QueryProvider } from "./providers/QueryProvider";
import { router } from "./app/routes";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
createRoot(root).render(
  <StrictMode>
    <QueryProvider>
      <ToastProvider>
        <AuthProvider>
          <CurrencyProvider>
            <RouterProvider router={router} />
          </CurrencyProvider>
        </AuthProvider>
      </ToastProvider>
    </QueryProvider>
  </StrictMode>,
);
