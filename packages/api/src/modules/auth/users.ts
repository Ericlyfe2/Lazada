import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { sendWelcomeEmail } from "../../lib/email.js";

/** Neon Auth gives us one display name; split it into the two fields the shop shows. */
function splitName(name: string | undefined): { firstName: string | null; lastName: string | null } {
  const trimmed = name?.trim();
  if (!trimmed) return { firstName: null, lastName: null };
  const space = trimmed.indexOf(" ");
  return space === -1
    ? { firstName: trimmed, lastName: null }
    : { firstName: trimmed.slice(0, space), lastName: trimmed.slice(space + 1).trim() || null };
}

/** Finds or creates the shop's user row for a Neon Auth account. */
export async function userIdFor(authId: string, email: string, emailVerified: boolean, name?: string): Promise<string> {
  const linked = await prisma.user.findUnique({ where: { authId }, select: { id: true } });
  if (linked) return linked.id;

  const sameEmail = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (sameEmail) {
    // Sign-up does not prove ownership of an address, so never hand over an existing account without it.
    if (!emailVerified) throw new AppError(409, "ACCOUNT_LINK_REQUIRED", "This email belongs to an older account. Verify the email to use it.");
    await prisma.user.update({ where: { id: sameEmail.id }, data: { authId } });
    return sameEmail.id;
  }
  // Facebook sign-in joins accounts by email, so a row for an unproven address would let whoever
  // registered it share the real owner's account.
  if (!emailVerified) throw new AppError(403, "EMAIL_NOT_VERIFIED", "Verify your email before signing in.");
  try {
    const profile = splitName(name);
    const created = await prisma.user.create({ data: { authId, email, ...profile }, select: { id: true, firstName: true, lastName: true } });
    // Never blocks sign-in, and is a no-op unless the email provider is configured.
    void sendWelcomeEmail(email, [created.firstName, created.lastName].filter(Boolean).join(" ") || null);
    return created.id;
  } catch (err) {
    // two first requests at once: the other one created it
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    return (await prisma.user.findUniqueOrThrow({ where: { authId }, select: { id: true } })).id;
  }
}
