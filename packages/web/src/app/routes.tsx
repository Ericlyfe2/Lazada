import { Navigate, createBrowserRouter } from "react-router";
import { AppShell } from "./AppShell";
import { RouteError } from "./RouteError";
import { GuestOnly, RequireAuth } from "./guards";
import { HomePage } from "../features/home/HomePage";
import { NotFoundPage } from "../features/misc/Misc";

/* Everything except Home loads on demand. */
const lazyPage = (load: () => Promise<{ [k: string]: unknown }>, name: string) => ({
  lazy: async () => ({ Component: (await load())[name] as () => React.JSX.Element }),
});

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    // a crash in the shell itself (an uncaught render error) falls back to a full-page error
    errorElement: <RouteError />,
    // shown for the moment a lazy page is downloading on first load
    hydrateFallbackElement: <div className="min-h-screen" aria-busy="true" />,
    children: [
      // a pathless layout so a crash in any page below renders the error inside the shell, keeping the nav
      {
        errorElement: <RouteError />,
        children: [
      { index: true, element: <HomePage /> },
      { path: "mall", ...lazyPage(() => import("../features/mall/MallPage"), "MallPage") },
      ...["coins", "live", "affiliates", "games"].map((path) => ({ path, ...lazyPage(() => import("../features/account/NotOpenPage"), "NotOpenPage") })),
      { path: "image-search", ...lazyPage(() => import("../features/search/ImageSearchPage"), "ImageSearchPage") },
      { path: "payment-methods", ...lazyPage(() => import("../features/account/MoneyPages"), "PaymentMethodsPage") },
      { path: "account", ...lazyPage(() => import("../features/account/AccountPage"), "AccountPage") },
      { path: "categories", ...lazyPage(() => import("../features/categories/CategoriesPage"), "CategoriesPage") },
      // seller chat was never built; old "Contact support" links and bookmarks land on the working support page
      { path: "messages", element: <Navigate to="/support" replace /> },
      { path: "search", ...lazyPage(() => import("../features/search/SearchPage"), "SearchPage") },
      { path: "c/:slug", ...lazyPage(() => import("../features/search/SearchPage"), "SearchPage") },
      { path: "p/:slug", ...lazyPage(() => import("../features/product/ProductPage"), "ProductPage") },
      { path: "cart", ...lazyPage(() => import("../features/cart/CartPage"), "CartPage") },
      { path: "checkout", ...lazyPage(() => import("../features/checkout/CheckoutPage"), "CheckoutPage") },
      { path: "pay/usdt", ...lazyPage(() => import("../features/checkout/UsdtPayPage"), "UsdtPayPage") },
      { path: "support", ...lazyPage(() => import("../features/account/SupportPage"), "SupportPage") },
      // open to visitors: a voucher is a reason to make an account, and claiming asks for one
      { path: "vouchers", ...lazyPage(() => import("../features/account/VouchersPage"), "VouchersPage") },
      { path: "pay/bank", ...lazyPage(() => import("../features/checkout/BankTransferPage"), "BankTransferPage") },
      {
        // Signed-out visitors are sent to sign in and returned here afterwards.
        element: <RequireAuth />,
        children: [
          { path: "orders", ...lazyPage(() => import("../features/orders/OrdersPage"), "OrdersPage") },
          { path: "pay/return", ...lazyPage(() => import("../features/checkout/PaymentReturnPage"), "PaymentReturnPage") },
          { path: "orders/:id/receipt", ...lazyPage(() => import("../features/orders/ReceiptPage"), "ReceiptPage") },
          { path: "orders/:id/track", ...lazyPage(() => import("../features/delivery/TrackingPage"), "TrackingPage") },
          { path: "deliveries", ...lazyPage(() => import("../features/delivery/CourierPage"), "CourierPage") },
          { path: "wishlist", ...lazyPage(() => import("../features/orders/WishlistPage"), "WishlistPage") },
          { path: "sell", ...lazyPage(() => import("../features/seller/SellerPage"), "SellerPage") },
          { path: "rewards", ...lazyPage(() => import("../features/account/MoneyPages"), "RewardsPage") },
          { path: "wallet", ...lazyPage(() => import("../features/account/WalletPage"), "WalletPage") },
        ],
      },
      { path: "login", element: <GuestOnly />, children: [
        { index: true, ...lazyPage(() => import("../features/auth/AuthPage"), "LoginPage") },
      ] },
      { path: "register", element: <GuestOnly />, children: [
        { index: true, ...lazyPage(() => import("../features/auth/AuthPage"), "RegisterPage") },
      ] },
      { path: "forgot-password", element: <GuestOnly />, children: [
        { index: true, ...lazyPage(() => import("../features/auth/ForgotPasswordPage"), "ForgotPasswordPage") },
      ] },
      { path: "reset-password", element: <GuestOnly />, children: [
        { index: true, ...lazyPage(() => import("../features/auth/ResetPasswordPage"), "ResetPasswordPage") },
      ] },
      { path: "verify-email", element: <GuestOnly />, children: [
        { index: true, ...lazyPage(() => import("../features/auth/VerifyEmailPage"), "VerifyEmailPage") },
      ] },
      { path: "auth/callback", ...lazyPage(() => import("../features/auth/AuthCallbackPage"), "AuthCallbackPage") },
      { path: "about", ...lazyPage(() => import("../features/legal/LegalPages"), "AboutPage") },
      { path: "faq", ...lazyPage(() => import("../features/legal/LegalPages"), "FaqPage") },
      { path: "terms", ...lazyPage(() => import("../features/legal/LegalPages"), "TermsPage") },
      { path: "privacy", ...lazyPage(() => import("../features/legal/LegalPages"), "PrivacyPage") },
      { path: "cookies", ...lazyPage(() => import("../features/legal/LegalPages"), "CookiePolicyPage") },
      { path: "returns", ...lazyPage(() => import("../features/legal/LegalPages"), "ReturnsPage") },
      { path: "shipping", ...lazyPage(() => import("../features/legal/LegalPages"), "ShippingPage") },
      {
        path: "admin",
        ...lazyPage(() => import("../features/admin/AdminLayout"), "AdminLayout"),
        children: [
          { index: true, element: <Navigate to="overview" replace /> },
          { path: "overview", ...lazyPage(() => import("../features/admin/AdminOverview"), "AdminOverview") },
          { path: "orders", ...lazyPage(() => import("../features/admin/AdminOrders"), "AdminOrders") },
          { path: "deliveries", ...lazyPage(() => import("../features/admin/AdminDeliveries"), "AdminDeliveries") },
          { path: "payments", ...lazyPage(() => import("../features/admin/AdminPayments"), "AdminPayments") },
          { path: "invoices", ...lazyPage(() => import("../features/admin/AdminInvoices"), "AdminInvoices") },
          { path: "invoices/:id", ...lazyPage(() => import("../features/admin/AdminInvoiceDetail"), "AdminInvoiceDetail") },
          { path: "finance", ...lazyPage(() => import("../features/admin/AdminFinance"), "AdminFinance") },
          { path: "payouts", ...lazyPage(() => import("../features/admin/AdminPayouts"), "AdminPayouts") },
          { path: "vouchers", ...lazyPage(() => import("../features/admin/AdminVouchers"), "AdminVouchers") },
          { path: "users", ...lazyPage(() => import("../features/admin/AdminUsers"), "AdminUsers") },
          { path: "products", ...lazyPage(() => import("../features/admin/AdminProducts"), "AdminProducts") },
          { path: "categories", ...lazyPage(() => import("../features/admin/AdminCategories"), "AdminCategories") },
          { path: "sellers", ...lazyPage(() => import("../features/admin/AdminSellers"), "AdminSellers") },
          { path: "sellers/:id", ...lazyPage(() => import("../features/admin/AdminSellerDetail"), "AdminSellerDetail") },
          { path: "activity", ...lazyPage(() => import("../features/admin/AdminActivity"), "AdminActivity") },
          { path: "fx", ...lazyPage(() => import("../features/admin/AdminFx"), "AdminFx") },
          { path: "sourcing", ...lazyPage(() => import("../features/admin/sourcing/SourcingOverview"), "SourcingOverview") },
          { path: "sourcing/suppliers", ...lazyPage(() => import("../features/admin/sourcing/SourcingSuppliers"), "SourcingSuppliers") },
          { path: "sourcing/catalogue", ...lazyPage(() => import("../features/admin/sourcing/SourcingCatalogue"), "SourcingCatalogue") },
          { path: "sourcing/review", ...lazyPage(() => import("../features/admin/sourcing/SourcingReview"), "SourcingReview") },
          { path: "sourcing/pricing", ...lazyPage(() => import("../features/admin/sourcing/SourcingPricing"), "SourcingPricing") },
          { path: "sourcing/stock", ...lazyPage(() => import("../features/admin/sourcing/SourcingStock"), "SourcingStock") },
          { path: "sourcing/orders", ...lazyPage(() => import("../features/admin/sourcing/SourcingOrders"), "SourcingOrders") },
          { path: "sourcing/jobs", ...lazyPage(() => import("../features/admin/sourcing/SourcingJobs"), "SourcingJobs") },
          { path: "sourcing/settings", ...lazyPage(() => import("../features/admin/sourcing/SourcingSettings"), "SourcingSettings") },
          { path: "support", ...lazyPage(() => import("../features/admin/support/SupportCentre"), "SupportCentre") },
          { path: "support/settings", ...lazyPage(() => import("../features/admin/support/SupportSettings"), "SupportSettings") },
          { path: "communications", ...lazyPage(() => import("../features/admin/communications/Communications"), "Communications") },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);
