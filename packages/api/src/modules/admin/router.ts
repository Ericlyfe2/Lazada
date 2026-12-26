import { Router } from "express";
import type { Prisma, SellerStatus } from "@prisma/client";
import {
  productImageSchema,
  productPricingSchema,
  uploadSchema,
  adminCategoryCreateSchema,
  adminCategoryPatchSchema,
  adminFxCreateSchema,
  adminListQuerySchema,
  adminProductCreateSchema,
  adminProductPatchSchema,
  adminSellerCreateSchema,
  adminSellerPatchSchema,
  can,
  formatRate,
  parseScaledRate,
  type AdminCategory,
  type AdminFxRate,
  type AdminRole,
  type AdminSeller,
  type AdminSellerDetail,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { requirePermission } from "../../middleware/admin.js";
import { recordRate } from "../currency/service.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { countAdminProducts, createProduct, listAdminProducts, slugify, suffix, updateProduct } from "../catalog/products.js";
import { activity, operationsRouter } from "./operations.js";
import { balance, platformBps, signed } from "../payouts/service.js";
import { dec } from "../catalog/products.js";
import { paymentsRouter } from "./payments.js";
import { invoicesRouter } from "./invoices.js";
import { sourcingRouter } from "../sourcing/router.js";
import { userManagementRouter } from "./userManagement.js";
import { pricingView, savePricing, setProductImage, verifyPricing } from "../catalog/pricing.js";
import { presignPhotoUpload } from "../uploads/storage.js";
import { membersRouter } from "./members.js";
import { supportAdminRouter } from "../support/admin.js";
import { communicationsRouter } from "../communications/router.js";
import { deliveryAdminRouter } from "../delivery/admin.js";
import { vouchersAdminRouter } from "../vouchers/admin.js";

export const adminRouter = Router();
adminRouter.use(operationsRouter, paymentsRouter, invoicesRouter, sourcingRouter, userManagementRouter, membersRouter, supportAdminRouter, communicationsRouter, deliveryAdminRouter, vouchersAdminRouter);

/** Maps Prisma "record not found" / FK errors to stable API errors. */
function notFoundOn(err: unknown, code: string, message: string): never {
  if (typeof err === "object" && err !== null && "code" in err && (err.code === "P2025" || err.code === "P2003")) {
    throw new AppError(404, code, message);
  }
  throw err;
}

// ---------- products ----------
adminRouter.get("/products", requirePermission("products:view"), async (req, res) => {
  const { q, page, take = 50 } = parse(adminListQuerySchema, req.query);
  const [items, total] = await Promise.all([listAdminProducts(q, undefined, page, take), countAdminProducts(q)]);
  res.json({ items, total, page, take });
});

// names only, for roles that manage products without access to shop records
adminRouter.get("/products/sellers", requirePermission("products:view"), async (_req, res) => {
  res.json({ items: await prisma.seller.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }) });
});

adminRouter.post("/products", requirePermission("products:manage"), async (req, res) => {
  res.status(201).json(await createProduct(parse(adminProductCreateSchema, req.body)));
});

adminRouter.patch("/products/:id", requirePermission("products:manage"), async (req, res) => {
  res.json(await updateProduct(param(req, "id"), parse(adminProductPatchSchema, req.body)));
});

// ---------- categories ----------
// Supplier costs are shown only to those who manage products.
adminRouter.get("/products/:id/pricing", requirePermission("products:manage"), async (req, res) => {
  res.json(await pricingView(param(req, "id")));
});
adminRouter.put("/products/:id/pricing", requirePermission("products:manage"), async (req, res) => {
  res.json(await savePricing(param(req, "id"), parse(productPricingSchema, req.body)));
});
adminRouter.post("/products/:id/pricing/verify", requirePermission("products:manage"), async (req, res) => {
  res.json(await verifyPricing(param(req, "id"), requireUser(req)));
});
adminRouter.put("/products/:id/image", requirePermission("products:manage"), async (req, res) => {
  res.json(await setProductImage(param(req, "id"), parse(productImageSchema, req.body)));
});
adminRouter.post("/products/:id/uploads", requirePermission("products:manage"), async (req, res) => {
  const product = await prisma.product.findUnique({ where: { id: param(req, "id") }, select: { sellerId: true } });
  if (!product) throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
  res.status(201).json(await presignPhotoUpload(product.sellerId, parse(uploadSchema, req.body)));
});

adminRouter.get("/categories", requirePermission("products:view"), async (_req, res) => {
  const rows = await prisma.category.findMany({ orderBy: [{ sort: "asc" }, { name: "asc" }], include: { _count: { select: { products: true } } } });
  const items: AdminCategory[] = rows.map((c) => ({ id: c.id, name: c.name, slug: c.slug, sort: c.sort, productCount: c._count.products }));
  res.json({ items });
});

adminRouter.post("/categories", requirePermission("products:manage"), async (req, res) => {
  const b = parse(adminCategoryCreateSchema, req.body);
  const slug = b.slug ?? slugify(b.name);
  if (await prisma.category.findUnique({ where: { slug } })) throw new AppError(409, "SLUG_TAKEN", "That slug is already used");
  const c = await prisma.category.create({ data: { name: b.name, slug, sort: b.sort } });
  const item: AdminCategory = { id: c.id, name: c.name, slug: c.slug, sort: c.sort, productCount: 0 };
  res.status(201).json(item);
});

adminRouter.patch("/categories/:id", requirePermission("products:manage"), async (req, res) => {
  const b = parse(adminCategoryPatchSchema, req.body);
  const data: Prisma.CategoryUpdateInput = {};
  if (b.name !== undefined) data.name = b.name;
  if (b.slug !== undefined) data.slug = b.slug;
  if (b.sort !== undefined) data.sort = b.sort;
  try {
    const c = await prisma.category.update({ where: { id: param(req, "id") }, data, include: { _count: { select: { products: true } } } });
    const item: AdminCategory = { id: c.id, name: c.name, slug: c.slug, sort: c.sort, productCount: c._count.products };
    await bumpFeedVersion();
    res.json(item);
  } catch (e) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2002") throw new AppError(409, "SLUG_TAKEN", "That slug is already used");
    notFoundOn(e, "CATEGORY_NOT_FOUND", "Category not found");
  }
});

adminRouter.delete("/categories/:id", requirePermission("products:manage"), async (req, res) => {
  const id = param(req, "id");
  const c = await prisma.category.findUnique({ where: { id }, include: { _count: { select: { products: true, children: true } } } });
  if (!c) throw new AppError(404, "CATEGORY_NOT_FOUND", "Category not found");
  if (c._count.products > 0 || c._count.children > 0) {
    throw new AppError(409, "CATEGORY_NOT_EMPTY", "Move or archive its products and subcategories first");
  }
  await prisma.category.delete({ where: { id } });
  await bumpFeedVersion();
  res.status(204).end();
});

// ---------- sellers ----------
const NEXT_STATUS: Record<SellerStatus, SellerStatus[]> = {
  PENDING: ["APPROVED", "REJECTED"],
  APPROVED: ["SUSPENDED"],
  SUSPENDED: ["APPROVED"],
  REJECTED: ["APPROVED"],
};
const sellerInclude = { _count: { select: { products: true } }, owner: { select: { email: true } } } as const;
const toAdminSeller = (s: Prisma.SellerGetPayload<{ include: typeof sellerInclude }>): AdminSeller => ({
  id: s.id, name: s.name, slug: s.slug, city: s.city, isMall: s.isMall, rating: Number(s.rating.toString()), productCount: s._count.products,
  status: s.status, ownerEmail: s.owner?.email ?? null, statusReason: s.statusReason, contactName: s.contactName, phone: s.phone,
  description: s.description, category: s.category, address: s.address, returnPolicy: s.returnPolicy, createdAt: s.createdAt.toISOString(),
});

adminRouter.get("/sellers", requirePermission("shops:view"), async (_req, res) => {
  // enum order puts PENDING first: shops waiting for a decision
  const rows = await prisma.seller.findMany({ orderBy: [{ status: "asc" }, { name: "asc" }], include: sellerInclude });
  res.json({ items: rows.map(toAdminSeller) });
});

adminRouter.get("/sellers/:id", requirePermission("shops:view"), async (req, res) => {
  const id = param(req, "id");
  const seller = await prisma.seller.findUnique({ where: { id }, include: sellerInclude });
  if (!seller) throw new AppError(404, "SELLER_NOT_FOUND", "Seller not found");
  const role = res.locals["adminRole"] as AdminRole | null;
  const [byStatus, orders, commissionPercent, money, history] = await Promise.all([
    prisma.product.groupBy({ by: ["status"], where: { sellerId: id }, _count: true }),
    prisma.shipment.count({ where: { sellerId: id } }),
    can(role, "finance:view") ? platformBps().then((platform) => (seller.commissionBps ?? platform) / 100) : null,
    can(role, "payouts:view") ? balance(prisma, id).then((b) => ({ owed: signed(b.owedMinor), waiting: dec(b.waitingMinor) })) : null,
    // matched on the path, so entries written before the log had record ids are found too
    can(role, "activity:view") ? activity(50, { action: { contains: `/sellers/${id}` } }) : null,
  ]);
  const body: AdminSellerDetail = {
    shop: toAdminSeller(seller), products: Object.fromEntries(byStatus.map((g) => [g.status, g._count])), orders, commissionPercent, money, history,
  };
  res.json(body);
});

adminRouter.post("/sellers", requirePermission("shops:manage"), async (req, res) => {
  const b = parse(adminSellerCreateSchema, req.body);
  const owner = await prisma.user.findUnique({ where: { email: b.ownerEmail }, select: { id: true, shop: { select: { id: true } } } });
  if (!owner) throw new AppError(404, "USER_NOT_FOUND", "No account uses that email");
  if (owner.shop) throw new AppError(409, "SHOP_EXISTS", "That account already has a shop or an application");
  const s = await prisma.seller.create({
    data: { ownerId: owner.id, name: b.name, city: b.city, isMall: b.isMall, slug: `${slugify(b.name)}-${suffix()}` },
    include: sellerInclude,
  });
  res.status(201).json(toAdminSeller(s));
});

adminRouter.patch("/sellers/:id", requirePermission("shops:manage"), async (req, res) => {
  const b = parse(adminSellerPatchSchema, req.body);
  const data: Prisma.SellerUpdateInput = {};
  if (b.name !== undefined) data.name = b.name;
  if (b.city !== undefined) data.city = b.city;
  if (b.isMall !== undefined) data.isMall = b.isMall;
  if (b.rating !== undefined) data.rating = b.rating.toFixed(1);
  let decidedFrom: SellerStatus | undefined;
  if (b.status !== undefined) {
    const current = await prisma.seller.findUnique({ where: { id: param(req, "id") }, select: { status: true } });
    if (current && current.status !== b.status) {
      if (!NEXT_STATUS[current.status].includes(b.status)) {
        throw new AppError(409, "STATUS_NOT_ALLOWED", `A ${current.status.toLowerCase()} shop cannot become ${b.status.toLowerCase()}`);
      }
      if (b.status === "REJECTED" && !b.reason) throw new AppError(400, "VALIDATION_ERROR", "Say why the shop is rejected");
      decidedFrom = current.status;
      data.status = b.status;
      data.statusReason = b.status === "APPROVED" ? null : (b.reason ?? null);
    }
  }
  try {
    // a status change applies only to the status it was decided on, so two admins cannot both decide
    const where = { id: param(req, "id"), ...(decidedFrom ? { status: decidedFrom } : {}) };
    const updated = await prisma.seller.update({ where, data, include: sellerInclude });
    await bumpFeedVersion();
    res.json(toAdminSeller(updated));
  } catch (e) {
    if (decidedFrom && typeof e === "object" && e !== null && "code" in e && e.code === "P2025") {
      throw new AppError(409, "STATUS_NOT_ALLOWED", "This shop was just updated; reload and try again");
    }
    notFoundOn(e, "SELLER_NOT_FOUND", "Seller not found");
  }
});

// ---------- FX rates: append-only ledger ----------
adminRouter.get("/fx-rates", requirePermission("finance:view"), async (_req, res) => {
  const rows = await prisma.fxRate.findMany({ orderBy: [{ fetchedAt: "desc" }, { id: "desc" }], take: 100 });
  const items: AdminFxRate[] = rows.map((r) => ({
    id: r.id.toString(), quote: r.quote, rate: formatRate(r.rateScaled), source: r.source, fetchedAt: r.fetchedAt.toISOString(),
  }));
  res.json({ items });
});

adminRouter.post("/fx-rates", requirePermission("settings:manage"), async (req, res) => {
  const b = parse(adminFxCreateSchema, req.body);
  const scaled = parseScaledRate(b.rate);
  if (scaled <= 0n) throw new AppError(400, "VALIDATION_ERROR", "Rate must be greater than zero");
  await recordRate(b.quote, scaled, "admin");
  res.status(201).json({ quote: b.quote, rate: formatRate(scaled) });
});
