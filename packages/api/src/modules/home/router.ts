import { Router } from "express";
import { toMoney, productsQuerySchema, type CategoryNode, type HomePayload, type MallPayload } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { parse } from "../../lib/errors.js";
import { cardInclude, toCard, toSeller } from "../products/mapper.js";
import { listProducts } from "../products/service.js";
import { storefront } from "../storefront/service.js";
import { flashSaleProducts } from "./flashSale.js";

export const homeRouter = Router();

const FLASH_WINDOW_MS = 3 * 60 * 60 * 1000;

async function topCategories(): Promise<CategoryNode[]> {
  // a category with nothing to sell is not offered on the home page
  const onSale = { status: "ACTIVE" as const, seller: { status: "APPROVED" as const } };
  const rows = await prisma.category.findMany({ where: { parentId: null, OR: [{ products: { some: onSale } }, { children: { some: { products: { some: onSale } } } }] }, orderBy: [{ sort: "asc" }] });
  return rows.map((c) => ({ id: c.id, name: c.name, slug: c.slug, iconUrl: c.iconUrl, children: [] }));
}

homeRouter.get("/home", async (req, res) => {
  const ctx = req.currency;
  const now = Date.now();
  const endsAt = new Date((Math.floor(now / FLASH_WINDOW_MS) + 1) * FLASH_WINDOW_MS);

  const discounted = await prisma.product.findMany({
    where: { status: "ACTIVE", seller: { status: "APPROVED" }, compareAtMinor: { not: null } },
    orderBy: [{ soldCount: "desc" }, { id: "asc" }],
    take: 2,
    include: cardInclude,
  });
  const cards = discounted.map((r) => toCard(r, ctx));
  const flash = (await flashSaleProducts(req, res)).map((r) => toCard(r, ctx));
  const feed = await listProducts(parse(productsQuerySchema, req.query), ctx);

  const payload: HomePayload = {
    serverNow: new Date(now).toISOString(),
    trending: ["sketchbook", "phone case", "wireless earbuds", "backpack", "sneakers"],
    categories: await topCategories(),
    promos: { products: cards, voucher: toMoney(5000n, ctx) },
    flashSale: { endsAt: endsAt.toISOString(), items: flash },
    feed,
    rateStale: ctx.stale,
  };
  res.json(payload);
});

homeRouter.get("/storefront", async (req, res) => {
  res.json({ ...(await storefront(req.currency)), rateStale: req.currency.stale });
});

homeRouter.get("/mall", async (req, res) => {
  const ctx = req.currency;
  const brands = await prisma.seller.findMany({ where: { isMall: true, status: "APPROVED" }, orderBy: { name: "asc" } });
  const mallProducts = await prisma.product.findMany({
    where: { status: "ACTIVE", seller: { isMall: true, status: "APPROVED" } },
    orderBy: [{ soldCount: "desc" }, { id: "asc" }],
    take: 12,
    include: cardInclude,
  });
  const cards = mallProducts.map((r) => toCard(r, ctx));
  const trendCards = async (slug: string) =>
    (
      await prisma.product.findMany({
        where: { status: "ACTIVE", seller: { status: "APPROVED" }, category: { slug } },
        orderBy: [{ soldCount: "desc" }, { id: "asc" }],
        take: 2,
        include: cardInclude,
      })
    ).map((r) => toCard(r, ctx));
  const [kitchen, bags] = await Promise.all([trendCards("kitchen"), trendCards("bags")]);
  const discounted = cards.filter((c) => c.discountPct !== null);
  const banners = (discounted.length >= 3 ? discounted : cards).slice(0, 3);

  const payload: MallPayload = {
    brands: brands.map(toSeller),
    banners,
    trustBar: ["Secure payment", "All prices in US dollars"],
    trends: [
      { title: "Easy Cooking", hashtags: ["#KitchenEssentials", "#CookEveryDay"], items: kitchen },
      { title: "Stylish Carry", hashtags: ["#BagsOfTheSeason", "#DailyFashion"], items: bags },
    ],
    tabs: [
      { key: "special", label: "Special For You", categorySlug: null },
      { key: "phones", label: "Phones & Tablets", categorySlug: "phones-tablets" },
      { key: "beauty", label: "Beauty", categorySlug: "beauty" },
      { key: "appliances", label: "Appliances", categorySlug: "appliances" },
    ],
    rateStale: ctx.stale,
  };
  res.json(payload);
});
