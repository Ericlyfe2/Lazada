import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";

/** Finds or creates the shop's user row for a Neon Auth account. */
export async function userIdFor(authId: string, email: string, emailVerified: boolean): Promise<string> {
  const linked = await prisma.user.findUnique({ where: { authId }, select: { id: true } });
  if (linked) return linked.id;

  const sameEmail = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (sameEmail) {
    // Sign-up does not prove ownership of an address, so never hand over an existing account without it.
    if (!emailVerified) throw new AppError(409, "ACCOUNT_LINK_REQUIRED", "This email belongs to an older account. Verify the email to use it.");
    await prisma.user.update({ where: { id: sameEmail.id }, data: { authId } });
    return sameEmail.id;
  }
  try {
    return (await prisma.user.create({ data: { authId, email }, select: { id: true } })).id;
  } catch (err) {
    // two first requests at once: the other one created it
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    return (await prisma.user.findUniqueOrThrow({ where: { authId }, select: { id: true } })).id;
  }
}
