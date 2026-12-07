import { Router } from "express";
import { cartAddSchema, cartPatchSchema } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse } from "../../lib/errors.js";
import { addItem, assertStock, buildCartPayload, getOrCreateCart } from "./service.js";

export const cartRouter = Router();

cartRouter.get("/cart", async (req, res) => {
  const cart = await getOrCreateCart(req, res);
  res.json(await buildCartPayload(cart.id, req.currency));
});

cartRouter.post("/cart/items", async (req, res) => {
  const body = parse(cartAddSchema, req.body);
  const cart = await getOrCreateCart(req, res);
  await addItem(cart.id, body);
  res.status(201).json(await buildCartPayload(cart.id, req.currency));
});

cartRouter.patch("/cart/items/:id", async (req, res) => {
  const { qty } = parse(cartPatchSchema, req.body);
  const cart = await getOrCreateCart(req, res);
  const item = await prisma.cartItem.findFirst({ where: { id: param(req, "id"), cartId: cart.id }, include: { variant: true } });
  if (!item) throw new AppError(404, "CART_ITEM_NOT_FOUND", "Cart item not found");
  if (qty > item.qty) assertStock(item.variant.stock, qty); // lowering is always allowed
  await prisma.cartItem.update({ where: { id: item.id }, data: { qty } });
  res.json(await buildCartPayload(cart.id, req.currency));
});

cartRouter.delete("/cart/items/:id", async (req, res) => {
  const cart = await getOrCreateCart(req, res);
  await prisma.cartItem.deleteMany({ where: { id: param(req, "id"), cartId: cart.id } });
  res.json(await buildCartPayload(cart.id, req.currency));
});
