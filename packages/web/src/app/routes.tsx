import { Navigate, createBrowserRouter } from "react-router";
import { AppShell } from "./AppShell";
import { HomePage } from "../features/home/HomePage";
import { MessagesPage, NotFoundPage } from "../features/misc/Misc";

/* Everything except Home loads on demand. */
const lazyPage = (load: () => Promise<{ [k: string]: unknown }>, name: string) => ({
  lazy: async () => ({ Component: (await load())[name] as () => React.JSX.Element }),
});

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    // shown for the moment a lazy page is downloading on first load
    hydrateFallbackElement: <div className="min-h-screen" aria-busy="true" />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "mall", ...lazyPage(() => import("../features/mall/MallPage"), "MallPage") },
      { path: "account", ...lazyPage(() => import("../features/account/AccountPage"), "AccountPage") },
      { path: "messages", element: <MessagesPage /> },
      { path: "search", ...lazyPage(() => import("../features/search/SearchPage"), "SearchPage") },
      { path: "c/:slug", ...lazyPage(() => import("../features/search/SearchPage"), "SearchPage") },
      { path: "p/:slug", ...lazyPage(() => import("../features/product/ProductPage"), "ProductPage") },
      { path: "cart", ...lazyPage(() => import("../features/cart/CartPage"), "CartPage") },
      { path: "checkout", ...lazyPage(() => import("../features/checkout/CheckoutPage"), "CheckoutPage") },
      { path: "orders", ...lazyPage(() => import("../features/orders/OrdersPage"), "OrdersPage") },
      { path: "wishlist", ...lazyPage(() => import("../features/orders/WishlistPage"), "WishlistPage") },
      { path: "sell", ...lazyPage(() => import("../features/seller/SellerPage"), "SellerPage") },
      { path: "login", ...lazyPage(() => import("../features/auth/AuthPage"), "LoginPage") },
      { path: "register", ...lazyPage(() => import("../features/auth/AuthPage"), "RegisterPage") },
      {
        path: "admin",
        ...lazyPage(() => import("../features/admin/AdminLayout"), "AdminLayout"),
        children: [
          { index: true, element: <Navigate to="overview" replace /> },
          { path: "overview", ...lazyPage(() => import("../features/admin/AdminOverview"), "AdminOverview") },
          { path: "orders", ...lazyPage(() => import("../features/admin/AdminOrders"), "AdminOrders") },
          { path: "users", ...lazyPage(() => import("../features/admin/AdminUsers"), "AdminUsers") },
          { path: "products", ...lazyPage(() => import("../features/admin/AdminProducts"), "AdminProducts") },
          { path: "categories", ...lazyPage(() => import("../features/admin/AdminCategories"), "AdminCategories") },
          { path: "sellers", ...lazyPage(() => import("../features/admin/AdminSellers"), "AdminSellers") },
          { path: "fx", ...lazyPage(() => import("../features/admin/AdminFx"), "AdminFx") },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);
