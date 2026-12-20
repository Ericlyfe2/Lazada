/** Support tickets: a member writes, staff answer. A member only ever reaches their own tickets. */
import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { ticketCreateSchema, ticketReplySchema, type TicketDto } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";

const withMessages = { messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } satisfies Prisma.SupportTicketInclude;
type Row = Prisma.SupportTicketGetPayload<{ include: typeof withMessages }>;

const toTicket = (t: Row): TicketDto => ({
  id: t.id, subject: t.subject, status: t.status, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
  messages: t.messages.map((m) => ({ id: m.id, fromStaff: m.fromStaff, body: m.body, at: m.createdAt.toISOString() })),
});

export async function ticketsOf(userId: string): Promise<TicketDto[]> {
  return (await prisma.supportTicket.findMany({ where: { userId }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 50, include: withMessages })).map(toTicket);
}

/** Adds a message to a ticket that belongs to `userId`; anyone else's ticket is "not found". */
export async function replyToTicket(userId: string, ticketId: string, authorId: string, fromStaff: boolean, body: string): Promise<TicketDto> {
  const owned = await prisma.supportTicket.findFirst({ where: { id: ticketId, userId }, select: { id: true } });
  if (!owned) throw new AppError(404, "TICKET_NOT_FOUND", "Ticket not found");
  const ticket = await prisma.supportTicket.update({
    where: { id: ticketId },
    data: { status: fromStaff ? "ANSWERED" : "OPEN", messages: { create: { authorId, fromStaff, body } } },
    include: withMessages,
  });
  return toTicket(ticket);
}

export async function setTicketStatus(userId: string, ticketId: string, status: "OPEN" | "CLOSED"): Promise<TicketDto> {
  const owned = await prisma.supportTicket.findFirst({ where: { id: ticketId, userId }, select: { id: true } });
  if (!owned) throw new AppError(404, "TICKET_NOT_FOUND", "Ticket not found");
  return toTicket(await prisma.supportTicket.update({ where: { id: ticketId }, data: { status }, include: withMessages }));
}

export const supportRouter = Router();

supportRouter.get("/support/tickets", rateLimit(120, 60_000), async (req, res) => {
  res.json({ items: await ticketsOf(requireUser(req)) });
});

supportRouter.post("/support/tickets", rateLimit(10, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const b = parse(ticketCreateSchema, req.body);
  if ((await prisma.supportTicket.count({ where: { userId, status: { not: "CLOSED" } } })) >= 10) throw new AppError(409, "TOO_MANY_TICKETS", "You already have several open tickets. Reply on one of them.");
  const ticket = await prisma.supportTicket.create({ data: { userId, subject: b.subject, messages: { create: { authorId: userId, body: b.body } } }, include: withMessages });
  res.status(201).json(toTicket(ticket));
});

supportRouter.post("/support/tickets/:id/messages", rateLimit(20, 60_000), async (req, res) => {
  const userId = requireUser(req);
  res.status(201).json(await replyToTicket(userId, param(req, "id"), userId, false, parse(ticketReplySchema, req.body).body));
});
