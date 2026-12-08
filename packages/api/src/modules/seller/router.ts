import { Router, type Request } from "express";
import { sellerApplySchema, sellerProductCreateSchema, sellerProductPatchSchema, shipmentPatchSchema, uploadSchema, type ShipmentView, type Shop } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { createProduct, dec, listAdminProducts, slugify, suffix, updateProduct } from "../catalog/products.js";
import { setShipmentStatus } from "../orders/fulfilment.js";
import { earnings } from "../payouts/service.js";
import { presignPhotoUpload } from "../uploads/storage.js";

export const sellerRouter = Router();

const toShop = (s: Shop): Shop => ({ id: s.id, name: s.name, slug: s.slug, city: s.city, status: s.status });
const shopOf = (userId: string) => prisma.seller.findUnique({ where: { ownerId: userId } });

/** The signed-in user's approved shop. Every route below acts on this and nothing else. */
async function myShopId(req: Request): Promise<string> {
  const shop = await shopOf(requireUser(req));
  if (shop?.status !== "APPROVED") throw new AppError(403, "SHOP_NOT_APPROVED", "You need an approved shop for this");
  return shop.id;
}

sellerRouter.get("/seller/me", async (req, res) => {
  const shop = await shopOf(requireUser(req));
  res.json({ shop: shop ? toShop(shop) : null });
});

sellerRouter.post("/seller/apply", async (req, res) => {
  const userId = requireUser(req);
  const b = parse(sellerApplySchema, req.body);
  if (await shopOf(userId)) throw new AppError(409, "SHOP_EXISTS", "You already have a shop or an application");
  const shop = await prisma.seller.create({ data: { ...b, slug: `${slugify(b.name)}-${suffix()}`, ownerId: userId, status: "PENDING" } });
  res.status(201).json({ shop: toShop(shop) });
});

sellerRouter.post("/seller/uploads", async (req, res) => {
  const sellerId = await myShopId(req);
  res.status(201).json(await presignPhotoUpload(sellerId, parse(uploadSchema, req.body)));
});

sellerRouter.get("/seller/products", async (req, res) => {
  const sellerId = await myShopId(req);
  const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
  res.json({ items: await listAdminProducts(q, sellerId) });
});

sellerRouter.post("/seller/products", async (req, res) => {
  const sellerId = await myShopId(req);
  const b = parse(sellerProductCreateSchema, req.body);
  res.status(201).json(await createProduct({ ...b, sellerId }));
});

sellerRouter.patch("/seller/products/:id", async (req, res) => {
  const sellerId = await myShopId(req);
  res.json(await updateProduct(param(req, "id"), parse(sellerProductPatchSchema, req.body), sellerId));
});

async function shipments(sellerId: string, id?: string): Promise<ShipmentView[]> {
  const rows = await prisma.shipment.findMany({
    where: { sellerId, ...(id ? { id } : {}) },
    orderBy: { order: { placedAt: "desc" } },
    take: 100,
    include: { order: { include: { address: true, items: { where: { sellerId } } } } },
  });
  return rows.map((s) => ({
    id: s.id,
    orderId: s.orderId,
    status: s.status,
    placedAt: s.order.placedAt.toISOString(),
    total: dec(s.order.items.reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n)),
    items: s.order.items.map((i) => ({ title: i.titleSnapshot, qty: i.qty })),
    address: s.order.address
      ? { name: s.order.address.name, phone: s.order.address.phone, line1: s.order.address.line1, city: s.order.address.city, region: s.order.address.region }
      : null,
  }));
}

sellerRouter.get("/seller/orders", async (req, res) => {
  res.json({ items: await shipments(await myShopId(req)) });
});

sellerRouter.patch("/seller/orders/:id", async (req, res) => {
  const sellerId = await myShopId(req);
  const { status } = parse(shipmentPatchSchema, req.body);
  await setShipmentStatus(param(req, "id"), status, sellerId);
  await bumpFeedVersion();
  res.json((await shipments(sellerId, param(req, "id")))[0]);
});

sellerRouter.get("/seller/earnings", async (req, res) => {
  res.json(await earnings(await myShopId(req)));
});
