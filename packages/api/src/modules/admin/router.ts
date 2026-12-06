import { randomBytes } from "node:crypto";
import { Router } from "express";
import type { Prisma } from "@prisma/client";
import {
  adminCategoryCreateSchema,
  adminCategoryPatchSchema,
  adminFxCreateSchema,
  adminProductCreateSchema,
  adminProductPatchSchema,
  adminSellerCreateSchema,
  adminSellerPatchSchema,
  decimalToMinor,
  formatRate,
  minorToDecimalString,
  parseScaledRate,
  EXPONENT,
  type AdminCategory,
  type AdminFxRate,
  type AdminProduct,
  type AdminSeller,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse } from "../../lib/errors.js";
import { recordRate } from "../currency/service.js";
import { bumpFeedVersion } from "../../db/redis.js";

export const adminRouter = Router();

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "item";
const suffix = () => randomBytes(2).toString("hex");
const dec = (minor: bigint) => minorToDecimalString(minor, EXPONENT.GHS);
const toMinor = (s: string) => decimalToMinor(s, "GHS");

function toAdminProduct(p: Prisma.ProductGetPayload<object>): AdminProduct {
  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    price: dec(p.priceMinor),
    compareAt: p.compareAtMinor === null ? null : dec(p.compareAtMinor),
    status: p.status,
    freeShipping: p.freeShipping,
    coinEligible: p.coinEligible,
    soldCount: p.soldCount,
    categoryId: p.categoryId,
    sellerId: p.sellerId,
  };
}

/** Maps Prisma "record not found" / FK errors to stable API errors. */
function notFoundOn(err: unknown, code: string, message: string): never {
  if (typeof err === "object" && err !== null && "code" in err && (err.code === "P2025" || err.code === "P2003")) {
    throw new AppError(404, code, message);
  }
  throw err;
}

// ---------- products ----------
adminRouter.get("/products", async (req, res) => {
  const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
  const rows = await prisma.product.findMany({
    where: q ? { title: { contains: q, mode: "insensitive" } } : {},
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 200,
  });
  res.json({ items: rows.map(toAdminProduct) });
});

adminRouter.post("/products", async (req, res) => {
  const b = parse(adminProductCreateSchema, req.body);
  const slug = `${slugify(b.title)}-${suffix()}`;
  const priceMinor = toMinor(b.price);
  try {
    const p = await prisma.product.create({
      data: {
        title: b.title,
        slug,
        categoryId: b.categoryId,
        sellerId: b.sellerId,
        priceMinor,
        compareAtMinor: b.compareAt ? toMinor(b.compareAt) : null,
        freeShipping: b.freeShipping,
        coinEligible: b.coinEligible,
        images: { create: [{ url: b.imageUrl ?? `https://picsum.photos/seed/${slug}/600/600`, sort: 0 }] },
        variants: { create: [{ name: "Default", sku: `SKU-${slug}`, stock: 50 }] },
      },
    });
    await bumpFeedVersion();
    res.status(201).json(toAdminProduct(p));
  } catch (e) {
    notFoundOn(e, "REFERENCE_NOT_FOUND", "Category or seller not found");
  }
});

adminRouter.patch("/products/:id", async (req, res) => {
  const b = parse(adminProductPatchSchema, req.body);
  const data: Prisma.ProductUncheckedUpdateInput = {};
  if (b.title !== undefined) data.title = b.title;
  if (b.price !== undefined) data.priceMinor = toMinor(b.price);
  if (b.compareAt !== undefined) data.compareAtMinor = b.compareAt === null ? null : toMinor(b.compareAt);
  if (b.status !== undefined) data.status = b.status;
  if (b.freeShipping !== undefined) data.freeShipping = b.freeShipping;
  if (b.coinEligible !== undefined) data.coinEligible = b.coinEligible;
  if (b.categoryId !== undefined) data.categoryId = b.categoryId;
  if (b.sellerId !== undefined) data.sellerId = b.sellerId;
  try {
    const updated = await prisma.product.update({ where: { id: param(req, "id") }, data });
    await bumpFeedVersion();
    res.json(toAdminProduct(updated));
  } catch (e) {
    notFoundOn(e, "PRODUCT_NOT_FOUND", "Product not found");
  }
});

// ---------- categories ----------
adminRouter.get("/categories", async (_req, res) => {
  const rows = await prisma.category.findMany({ orderBy: [{ sort: "asc" }, { name: "asc" }], include: { _count: { select: { products: true } } } });
  const items: AdminCategory[] = rows.map((c) => ({ id: c.id, name: c.name, slug: c.slug, sort: c.sort, productCount: c._count.products }));
  res.json({ items });
});

adminRouter.post("/categories", async (req, res) => {
  const b = parse(adminCategoryCreateSchema, req.body);
  const slug = b.slug ?? slugify(b.name);
  if (await prisma.category.findUnique({ where: { slug } })) throw new AppError(409, "SLUG_TAKEN", "That slug is already used");
  const c = await prisma.category.create({ data: { name: b.name, slug, sort: b.sort } });
  const item: AdminCategory = { id: c.id, name: c.name, slug: c.slug, sort: c.sort, productCount: 0 };
  res.status(201).json(item);
});

adminRouter.patch("/categories/:id", async (req, res) => {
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

adminRouter.delete("/categories/:id", async (req, res) => {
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
const toAdminSeller = (s: Prisma.SellerGetPayload<{ include: { _count: { select: { products: true } } } }>): AdminSeller => ({
  id: s.id, name: s.name, slug: s.slug, city: s.city, isMall: s.isMall, rating: Number(s.rating.toString()), productCount: s._count.products,
});

adminRouter.get("/sellers", async (_req, res) => {
  const rows = await prisma.seller.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { products: true } } } });
  res.json({ items: rows.map(toAdminSeller) });
});

adminRouter.post("/sellers", async (req, res) => {
  const b = parse(adminSellerCreateSchema, req.body);
  const s = await prisma.seller.create({
    data: { name: b.name, city: b.city, isMall: b.isMall, slug: `${slugify(b.name)}-${suffix()}` },
    include: { _count: { select: { products: true } } },
  });
  res.status(201).json(toAdminSeller(s));
});

adminRouter.patch("/sellers/:id", async (req, res) => {
  const b = parse(adminSellerPatchSchema, req.body);
  const data: Prisma.SellerUpdateInput = {};
  if (b.name !== undefined) data.name = b.name;
  if (b.city !== undefined) data.city = b.city;
  if (b.isMall !== undefined) data.isMall = b.isMall;
  if (b.rating !== undefined) data.rating = b.rating.toFixed(1);
  try {
    const updated = await prisma.seller.update({ where: { id: param(req, "id") }, data, include: { _count: { select: { products: true } } } });
    await bumpFeedVersion();
    res.json(toAdminSeller(updated));
  } catch (e) {
    notFoundOn(e, "SELLER_NOT_FOUND", "Seller not found");
  }
});

// ---------- FX rates: append-only ledger ----------
adminRouter.get("/fx-rates", async (_req, res) => {
  const rows = await prisma.fxRate.findMany({ orderBy: { fetchedAt: "desc" }, take: 100 });
  const items: AdminFxRate[] = rows.map((r) => ({
    id: r.id.toString(), quote: r.quote, rate: formatRate(r.rateScaled), source: r.source, fetchedAt: r.fetchedAt.toISOString(),
  }));
  res.json({ items });
});

adminRouter.post("/fx-rates", async (req, res) => {
  const b = parse(adminFxCreateSchema, req.body);
  const scaled = parseScaledRate(b.rate);
  if (scaled <= 0n) throw new AppError(400, "VALIDATION_ERROR", "Rate must be greater than zero");
  await recordRate(b.quote, scaled, "admin");
  res.status(201).json({ quote: b.quote, rate: formatRate(scaled) });
});
