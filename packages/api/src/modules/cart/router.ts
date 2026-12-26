import { Router } from "express";
import { cartAddSchema, cartPatchSchema, cartQuerySchema } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse } from "../../lib/errors.js";
import { heldStock, releaseEmptied } from "./unpaidOrders.js";
import { acceptPrices, addItem, assertStock, buildCartPayload, changeVariant, getOrCreateCart } from "./service.js";

export const cartRouter = Router();

cartRouter.get("/cart", async (req, res) => {
  const { voucherId } = parse(cartQuerySchema, req.query);
  const cart = await getOrCreateCart(req, res);
  res.json(await buildCartPayload(cart.id, req.currency, voucherId ? { id: voucherId, userId: req.userId } : undefined));
});

cartRouter.post("/cart/items", async (req, res) => {
  const body = parse(cartAddSchema, req.body);
  const cart = await getOrCreateCart(req, res);
  await addItem(cart.id, body);
  res.status(201).json(await buildCartPayload(cart.id, req.currency));
});

/** The shopper has seen the changed prices and keeps their cart. */
cartRouter.post("/cart/accept-prices", async (req, res) => {
  const cart = await getOrCreateCart(req, res);
  await acceptPrices(cart.id);
  res.json(await buildCartPayload(cart.id, req.currency));
});

cartRouter.patch("/cart/items/:id", async (req, res) => {
  const { qty, variantId } = parse(cartPatchSchema, req.body);
  const cart = await getOrCreateCart(req, res);
  if (variantId) await changeVariant(cart.id, param(req, "id"), variantId);
  if (qty !== undefined) {
    const item = await prisma.cartItem.findFirst({ where: { id: param(req, "id"), cartId: cart.id }, include: { variant: true } });
    // after a variant switch that merged two lines the old id is gone; the merged line already has its quantity
    if (!item && !variantId) throw new AppError(404, "CART_ITEM_NOT_FOUND", "Cart item not found");
    if (item) {
      if (qty > item.qty) assertStock(item.variant.stock + ((await heldStock(cart.id)).get(item.variantId) ?? 0), qty); // lowering is always allowed
      await prisma.cartItem.update({ where: { id: item.id }, data: { qty } });
    }
  }
  res.json(await buildCartPayload(cart.id, req.currency));
});

cartRouter.delete("/cart/items/:id", async (req, res) => {
  const cart = await getOrCreateCart(req, res);
  await prisma.cartItem.deleteMany({ where: { id: param(req, "id"), cartId: cart.id } });
  await releaseEmptied(cart.id);
  res.json(await buildCartPayload(cart.id, req.currency));
});

/** Empties the whole cart. The browser asks the shopper to confirm first; the server just does it. */
cartRouter.delete("/cart", async (req, res) => {
  const cart = await getOrCreateCart(req, res);
  await prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
  await releaseEmptied(cart.id);
  res.json(await buildCartPayload(cart.id, req.currency));
});
