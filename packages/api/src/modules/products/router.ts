import { Router } from "express";
import { productsQuerySchema, type CategoryNode } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse } from "../../lib/errors.js";
import { getProductDetail, listProducts, listProductsCached, relatedProducts } from "./service.js";
import { toSeller } from "./mapper.js";

export const productsRouter = Router();

productsRouter.get("/products", async (req, res) => {
  const query = parse(productsQuerySchema, req.query);
  const { page, hit } = await listProductsCached(query, req.currency);
  res.setHeader("X-Cache", hit ? "HIT" : "MISS");
  res.json({ ...page, rateStale: req.currency.stale });
});

productsRouter.get("/products/:slug", async (req, res) => {
  const detail = await getProductDetail(param(req, "slug"), req.currency);
  res.json({ ...detail, rateStale: req.currency.stale });
});

productsRouter.get("/products/:slug/related", async (req, res) => {
  const data = await relatedProducts(param(req, "slug"), req.currency);
  res.json({ ...data, rateStale: req.currency.stale });
});

productsRouter.get("/categories", async (_req, res) => {
  const rows = await prisma.category.findMany({ orderBy: [{ sort: "asc" }, { name: "asc" }] });
  const byParent = new Map<string | null, typeof rows>();
  for (const r of rows) byParent.set(r.parentId, [...(byParent.get(r.parentId) ?? []), r]);
  const build = (parentId: string | null): CategoryNode[] =>
    (byParent.get(parentId) ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
      iconUrl: c.iconUrl,
      children: build(c.id),
    }));
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.json({ categories: build(null) });
});

productsRouter.get("/sellers/:slug", async (req, res) => {
  const seller = await prisma.seller.findUnique({ where: { slug: param(req, "slug") } });
  if (seller?.status !== "APPROVED") throw new AppError(404, "SELLER_NOT_FOUND", "Seller not found");
  const page = await listProducts(parse(productsQuerySchema, { ...req.query, seller: seller.slug }), req.currency);
  res.json({
    seller: { ...toSeller(seller), rating: Number(seller.rating.toString()), logoUrl: seller.logoUrl },
    products: page,
    rateStale: req.currency.stale,
  });
});
