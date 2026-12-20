/** What staff may do on one member's account, beyond status and recovery (see userManagement.ts). */
import { Router, type Request } from "express";
import { memberNoteSchema, memberPermissionsSchema, ticketReplySchema, ticketStatusSchema, walletAdjustSchema, walletDecisionSchema } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { requirePermission } from "../../middleware/admin.js";
import { adjustWallet, decideRequest, toRequest, toTx, walletSummary } from "../members/wallet.js";
import { replyToTicket, setTicketStatus, ticketsOf } from "../members/support.js";

export const membersRouter = Router();

async function member(req: Request): Promise<string> {
  const id = param(req, "id");
  if (!(await prisma.user.findUnique({ where: { id }, select: { id: true } }))) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  return id;
}

membersRouter.patch("/users/:id/permissions", requirePermission("customers:manage"), async (req, res) => {
  const b = parse(memberPermissionsSchema, req.body);
  const id = await member(req);
  const user = await prisma.user.update({
    where: { id },
    data: { ...(b.canDeposit === undefined ? {} : { canDeposit: b.canDeposit }), ...(b.canWithdraw === undefined ? {} : { canWithdraw: b.canWithdraw }) },
    select: { canDeposit: true, canWithdraw: true },
  });
  res.json(user);
});

// Internal notes: only staff who may change accounts can read or write them.
const noteOf = async (userId: string) => {
  const n = await prisma.userAdminNote.findUnique({ where: { userId } });
  return { note: n?.body ?? "", updatedAt: n?.updatedAt.toISOString() ?? null };
};
membersRouter.get("/users/:id/note", requirePermission("customers:manage"), async (req, res) => {
  res.json(await noteOf(await member(req)));
});
membersRouter.put("/users/:id/note", requirePermission("customers:manage"), async (req, res) => {
  const { note } = parse(memberNoteSchema, req.body);
  const id = await member(req);
  const updatedBy = requireUser(req);
  await prisma.userAdminNote.upsert({ where: { userId: id }, create: { userId: id, body: note, updatedBy }, update: { body: note, updatedBy } });
  res.json(await noteOf(id));
});

membersRouter.get("/users/:id/wallet", requirePermission("customers:view"), async (req, res) => {
  const id = await member(req);
  const [summary, transactions, requests] = await Promise.all([
    walletSummary(id),
    prisma.walletTransaction.findMany({ where: { userId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200 }),
    prisma.walletRequest.findMany({ where: { userId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 }),
  ]);
  const staff = await prisma.user.findMany({ where: { id: { in: [...new Set(transactions.map((t) => t.actorId))] } }, select: { id: true, email: true } });
  res.json({ summary, transactions: transactions.map((t) => toTx(t, staff.find((s) => s.id === t.actorId)?.email ?? t.actorId)), requests: requests.map(toRequest) });
});

membersRouter.post("/users/:id/wallet/adjustments", requirePermission("wallet:manage"), async (req, res) => {
  const b = parse(walletAdjustSchema, req.body);
  const id = await member(req);
  const { transaction, replayed } = await adjustWallet(id, requireUser(req), b);
  res.status(replayed ? 200 : 201).json({ transaction: toTx(transaction, null), replayed, summary: await walletSummary(id) });
});

membersRouter.post("/users/:id/wallet/requests/:requestId/decision", requirePermission("wallet:manage"), async (req, res) => {
  const b = parse(walletDecisionSchema, req.body);
  const id = await member(req);
  const request = await decideRequest(id, param(req, "requestId"), requireUser(req), b.approve, b.note || null);
  res.json({ request: toRequest(request), summary: await walletSummary(id) });
});

membersRouter.get("/users/:id/tickets", requirePermission("customers:view"), async (req, res) => {
  res.json({ items: await ticketsOf(await member(req)) });
});
membersRouter.post("/users/:id/tickets/:ticketId/messages", requirePermission("support:manage"), async (req, res) => {
  const { body } = parse(ticketReplySchema, req.body);
  res.status(201).json(await replyToTicket(await member(req), param(req, "ticketId"), requireUser(req), true, body));
});
membersRouter.patch("/users/:id/tickets/:ticketId", requirePermission("support:manage"), async (req, res) => {
  const { status } = parse(ticketStatusSchema, req.body);
  res.json(await setTicketStatus(await member(req), param(req, "ticketId"), status));
});
