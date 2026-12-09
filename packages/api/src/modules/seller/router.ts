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

const toShop = (s: Shop): Shop => ({ id: s.id, name: s.name, slug: s.slug, city: s.city, status: s.status, statusReason: s.statusReason });
const shopOf = (userId: string) => prisma.seller.findUnique({ where: { ownerId: userId } });

/** The signed-in user's approved shop. Every route below acts on this and nothing else. */
async function myShopId(req: Request, also?: "SUSPENDED"): Promise<string> {
  const shop = await shopOf(requireUser(req));
  if (!shop || (shop.status !== "APPROVED" && shop.status !== also)) throw new AppError(403, "SHOP_NOT_APPROVED", "You need an approved shop for this");
  return shop.id;
}

sellerRouter.get("/seller/me", async (req, res) => {
  const shop = await shopOf(requireUser(req));
  res.json({ shop: shop ? toShop(shop) : null });
});

sellerRouter.post("/seller/apply", async (req, res) => {
  const userId = requireUser(req);
  const b = parse(sellerApplySchema, req.body);
  const existing = await shopOf(userId);
  if (existing && existing.status !== "REJECTED") throw new AppError(409, "SHOP_EXISTS", "You already have a shop or an application");
  const data = {
    name: b.name, city: b.city, contactName: b.contactName, phone: b.phone, description: b.description,
    category: b.category || null, address: b.address || null, returnPolicy: b.returnPolicy || null,
    status: "PENDING" as const, statusReason: null,
  };
  // a rejected applicant answers on the same shop record
  const shop = existing
    ? await prisma.seller.update({ where: { id: existing.id }, data })
    : await prisma.seller.create({ data: { ...data, slug: `${slugify(b.name)}-${suffix()}`, ownerId: userId } });
  res.status(201).json({ shop: toShop(shop) });
});

sellerRouter.post("/seller/uploads", async (req, res) => {
  const sellerId = await myShopId(req);
  res.status(201).json(await presignPhotoUpload(sellerId, parse(uploadSchema, req.body)));
});

sellerRouter.get("/seller/products", async (req, res) => {
  const sellerId = await myShopId(req, "SUSPENDED");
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
    include: { order: { include: { address: true, payment: true, items: { where: { sellerId } } } } },
  });
  return rows.map((s) => ({
    id: s.id,
    orderId: s.orderId,
    status: s.status,
    // Method and state only. No wallet number, provider reference or other shop's amounts.
    payment: s.order.payment ? { method: s.order.payment.method, status: s.order.payment.status, verified: s.order.payment.verified } : null,
    placedAt: s.order.placedAt.toISOString(),
    total: dec(s.order.items.reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n)),
    items: s.order.items.map((i) => ({ title: i.titleSnapshot, qty: i.qty })),
    address: s.order.address
      ? { name: s.order.address.name, phone: s.order.address.phone, line1: s.order.address.line1, city: s.order.address.city, region: s.order.address.region }
      : null,
  }));
}

sellerRouter.get("/seller/orders", async (req, res) => {
  res.json({ items: await shipments(await myShopId(req, "SUSPENDED")) });
});

sellerRouter.patch("/seller/orders/:id", async (req, res) => {
  const sellerId = await myShopId(req, "SUSPENDED");
  const { status } = parse(shipmentPatchSchema, req.body);
  await setShipmentStatus(param(req, "id"), status, sellerId);
  await bumpFeedVersion();
  res.json((await shipments(sellerId, param(req, "id")))[0]);
});

sellerRouter.get("/seller/earnings", async (req, res) => {
  res.json(await earnings(await myShopId(req, "SUSPENDED")));
});
