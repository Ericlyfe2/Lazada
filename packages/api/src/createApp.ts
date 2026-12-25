import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import { env, envProblems } from "./config/env.js";
import { mountWeb } from "./lib/web.js";
import { refuseCrossSiteWrites } from "./middleware/crossSite.js";
import { refuseNulBytes } from "./middleware/refuseNulBytes.js";
import { securityHeaders } from "./middleware/securityHeaders.js";
import { currencyMiddleware } from "./middleware/currency.js";
import { requireAdmin } from "./middleware/admin.js";
import { auditAdmin } from "./middleware/audit.js";
import { adminRouter } from "./modules/admin/router.js";
import { optionalAuth } from "./middleware/auth.js";
import { errorHandler, notFound } from "./middleware/error.js";
import { authRouter } from "./modules/auth/router.js";
import { facebookRouter } from "./modules/auth/facebook.js";
import { cartRouter } from "./modules/cart/router.js";
import { communicationsCronHandler } from "./modules/communications/router.js";
import { assertCron, fxRefreshHandler, imageIndexHandler, paymentsMaintenanceHandler, sourcingHandler } from "./modules/currency/cronRouter.js";
import { currencyRouter } from "./modules/currency/router.js";
import { homeRouter } from "./modules/home/router.js";
import { imageSearchRouter } from "./modules/imageSearch/router.js";
import { ordersRouter } from "./modules/orders/router.js";
import { paymentsRouter } from "./modules/payments/router.js";
import { productsRouter } from "./modules/products/router.js";
import { accountRouter } from "./modules/account/router.js";
import { wishlistRouter } from "./modules/wishlist/router.js";
import { sellerRouter } from "./modules/seller/router.js";
import { walletRouter } from "./modules/members/wallet.js";
import { depositsRouter } from "./modules/members/deposits.js";
import { supportRouter } from "./modules/support/router.js";
import { notificationsRouter } from "./modules/notifications/router.js";
import { deliveryRouter } from "./modules/delivery/router.js";
import { vouchersRouter } from "./modules/vouchers/router.js";

export function createApp(): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);
  // On Vercel the socket address is the platform's proxy; it overwrites X-Forwarded-For with the
  // visitor's address, which the rate limits count by. Elsewhere a client could forge that header.
  if (process.env["VERCEL"]) app.set("trust proxy", true);
  if (envProblems.length > 0) {
    // Misconfigured deployment: say which variables are missing instead of crashing every request.
    const body = { error: { code: "CONFIG_MISSING", message: "Server is missing environment variables", missing: envProblems } };
    app.use(["/api", "/health"], (_req, res) => void res.status(503).json(body));
    mountWeb(app);
    return app;
  }
  app.use(cors({ origin: env.CORS_ORIGIN.split(","), credentials: true, exposedHeaders: ["X-Currency-Applied"] }));
  app.use(compression());
  app.use("/api", refuseCrossSiteWrites);
  // Keep the exact bytes of every request body: provider webhook signatures are computed over them.
  app.use(express.json({ limit: "100kb", verify: (req, _res, buf) => ((req as typeof req & { rawBody?: Buffer }).rawBody = Buffer.from(buf)) }));
  app.use("/api", refuseNulBytes);
  app.use(cookieParser(env.JWT_SECRET));
  app.get("/health", (_req, res) => void res.json({ ok: true }));

  app.get("/api/v1/internal/fx-refresh", fxRefreshHandler);
  app.get("/api/v1/internal/payments-maintenance", paymentsMaintenanceHandler);
  app.get("/api/v1/internal/sourcing", sourcingHandler);
  app.get("/api/v1/internal/image-index", imageIndexHandler);
  app.get("/api/v1/internal/communications", communicationsCronHandler(assertCron));

  const api = express.Router();
  api.use(optionalAuth);
  api.use(currencyMiddleware);
  api.use(currencyRouter, productsRouter, imageSearchRouter, homeRouter, authRouter, facebookRouter, cartRouter, ordersRouter, vouchersRouter, accountRouter, wishlistRouter, sellerRouter, paymentsRouter, deliveryRouter, walletRouter, depositsRouter, supportRouter, notificationsRouter);
  api.use("/admin", requireAdmin, auditAdmin, adminRouter);
  app.use("/api/v1", api);

  mountWeb(app);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
