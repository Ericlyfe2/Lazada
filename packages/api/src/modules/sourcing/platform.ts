import type { Seller } from "@prisma/client";
import { prisma } from "../../db/prisma.js";

export const PLATFORM_SLUG = "lazaada-marketplace";

/**
 * Sourced products need a shop (Product.sellerId is required). They go to Lazaada's own platform shop, which has NO
 * owner account: no seller can ever log in as it, edit its products or see supplier data. Not a fake user, not a random seller.
 */
export async function ensurePlatformSeller(): Promise<Seller> {
  const found = await prisma.seller.findUnique({ where: { slug: PLATFORM_SLUG } });
  // It keeps 100% of its sales (commission 100%), so nothing is ever owed to it
  if (found) return found.isPlatform && found.commissionBps === 10_000 ? found : prisma.seller.update({ where: { id: found.id }, data: { isPlatform: true, commissionBps: 10_000 } });
  return prisma.seller.create({
    data: { name: "Lazaada", slug: PLATFORM_SLUG, city: "United States", isMall: true, isPlatform: true, status: "APPROVED", ownerId: null, commissionBps: 10_000, description: "Products sourced and fulfilled by Lazaada." },
  });
}
