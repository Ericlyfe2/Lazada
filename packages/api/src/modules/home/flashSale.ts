import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { prisma } from "../../db/prisma.js";
import { env } from "../../config/env.js";
import { cardInclude } from "../products/mapper.js";

/**
 * The Flash Sale shows each browser something new on every load. A cookie keeps that browser's own shuffled order
 * (a random seed) and how far through it they are, so nothing repeats until every deal has been shown.
 */
const COOKIE = "flash";
const SIZE = 3;

function readPlace(req: Request): { seed: string; offset: number } | null {
  const raw = (req.cookies as Record<string, unknown> | undefined)?.[COOKIE];
  const m = typeof raw === "string" ? /^([a-z0-9]{1,32})\.(\d{1,7})$/.exec(raw) : null;
  return m ? { seed: m[1]!, offset: Number(m[2]) } : null;
}

const shuffled = (ids: string[], seed: string): string[] =>
  ids
    .map((id) => ({ id, key: createHash("sha1").update(`${seed}:${id}`).digest("hex") }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((x) => x.id);

export async function flashSaleProducts(req: Request, res: Response) {
  const rows = await prisma.product.findMany({
    where: { status: "ACTIVE", seller: { status: "APPROVED" }, compareAtMinor: { not: null }, variants: { some: { stock: { gt: 0 } } } },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  const all = rows.map((r) => r.id);

  let { seed, offset } = readPlace(req) ?? { seed: randomBytes(8).toString("hex"), offset: 0 };
  let order = shuffled(all, seed);
  if (offset > 0 && offset + SIZE > order.length) {
    // Everything has been shown: a new order, moving what was just on screen to the back of it.
    const justSeen = new Set(order.slice(Math.max(0, Math.min(offset, order.length) - SIZE), offset));
    seed = randomBytes(8).toString("hex");
    offset = 0;
    order = shuffled(all, seed);
    order = [...order.filter((id) => !justSeen.has(id)), ...order.filter((id) => justSeen.has(id))];
  }
  const picked = order.slice(offset, offset + SIZE);
  res.cookie(COOKIE, `${seed}.${offset + SIZE}`, { httpOnly: true, sameSite: "lax", secure: env.NODE_ENV === "production", maxAge: 180 * 86_400_000 });

  const products = await prisma.product.findMany({ where: { id: { in: picked } }, include: cardInclude });
  return picked.flatMap((id) => products.filter((p) => p.id === id));
}
