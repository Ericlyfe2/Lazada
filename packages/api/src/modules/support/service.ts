/**
 * Support conversations. A message is saved before anything else happens, and every other effect (notifications,
 * WhatsApp delivery) happens after and cannot undo it. A customer reaches only their own conversations; a guest only the
 * one their secret code opens; staff with `support:manage` reach all of them. Nothing here touches money.
 */
import { createHash, randomInt } from "node:crypto";
import { Prisma, type SupportMessage, type SupportTicket, type TicketStatus } from "@prisma/client";
import {
  ATTACHMENT_MAX_BYTES, CATEGORY_LABELS, STATUS_LABELS, can, isPlaceholderEmail,
  type AdminRole, type DeliveryState, type SupportCategory, type SupportConversationDto, type SupportMessageDto, type SupportStatus, type SupportThreadDto,
} from "@lazaada/shared";
import type { z } from "zod";
import type { supportStartSchema, supportUpdateSchema } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { notify, sendEmail } from "../notifications/service.js";
import { getSettings, availability } from "./settings.js";
import { sendWhatsAppReply } from "./whatsapp.js";
import { activeWhatsApp } from "../communications/channels.js";

export type Viewer = { kind: "customer"; userId: string | null; guestTicketId: string | null } | { kind: "staff"; userId: string };

const TYPING_MS = 6_000;
const REOPEN_DAYS = 30;
const PAGE = 25;
const CUSTOMER_KINDS = ["MESSAGE", "AUTO", "SYSTEM"] as const;

export const hashCode = (ticketId: string, code: string): string => createHash("sha256").update(`${ticketId}:${code.toUpperCase()}`).digest("hex");
export function newRecoveryCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I to misread
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
}
const isDuplicate = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** Staff accounts allowed to work on support. */
export async function supportAgents(): Promise<{ id: string; email: string; firstName: string | null; lastName: string | null }[]> {
  const rows = await prisma.user.findMany({ where: { isAdmin: true, deletedAt: null, status: "ACTIVE" }, select: { id: true, email: true, firstName: true, lastName: true, adminRole: true } });
  return rows.filter((r) => can(r.adminRole as AdminRole | null, "support:manage")).map(({ adminRole: _r, ...rest }) => rest);
}
const agentName = (u: { firstName: string | null; email: string } | null | undefined): string | null => (u ? u.firstName ?? u.email.split("@")[0] ?? "Support" : null);

// ---------------------------------------------------------------------------------------------- access

/** The conversation, if this viewer may see it; otherwise "not found", so nobody learns that it exists. */
export async function ticketFor(viewer: Viewer, id: string): Promise<SupportTicket> {
  const t = await prisma.supportTicket.findUnique({ where: { id } });
  const allowed = t && (viewer.kind === "staff" || (viewer.userId !== null && t.userId === viewer.userId) || viewer.guestTicketId === t.id);
  if (!t || !allowed) throw new AppError(404, "CONVERSATION_NOT_FOUND", "Conversation not found");
  return t;
}

// ---------------------------------------------------------------------------------------------- shaping

function stateOf(m: SupportMessage, t: SupportTicket, viewer: Viewer): DeliveryState | null {
  const mine = viewer.kind === "staff" ? m.fromStaff : !m.fromStaff;
  if (!mine || m.kind !== "MESSAGE") return null;
  if (t.channel === "WHATSAPP" && m.fromStaff) {
    if (m.externalStatus === "failed") return "failed";
    return m.externalStatus === "read" ? "read" : m.externalStatus === "delivered" ? "delivered" : "sent";
  }
  const read = viewer.kind === "staff" ? t.customerReadAt : t.staffReadAt;
  const fetched = viewer.kind === "staff" ? t.customerFetchedAt : t.staffFetchedAt;
  if (read && read >= m.createdAt) return "read";
  if (fetched && fetched >= m.createdAt) return "delivered";
  return "sent";
}

type MessageRow = SupportMessage & { attachment: { id: string; fileName: string; contentType: string; size: number } | null };

function toMessage(m: MessageRow, t: SupportTicket, viewer: Viewer, names: Map<string, string>): SupportMessageDto {
  return {
    id: m.id, clientId: m.clientId, kind: m.kind, fromStaff: m.fromStaff,
    author: m.kind === "AUTO" ? "Lazaada Support (automatic)" : m.kind === "SYSTEM" ? "Lazaada" : m.fromStaff ? names.get(m.authorId ?? "") ?? "Support" : t.guestName ?? "Customer",
    body: m.body, at: m.createdAt.toISOString(),
    attachment: m.attachment ? { id: m.attachment.id, name: m.attachment.fileName, contentType: m.attachment.contentType, size: m.attachment.size } : null,
    state: stateOf(m, t, viewer),
    error: m.fromStaff && m.externalStatus === "failed" ? m.externalError : null,
  };
}

const attachmentSelect = { attachment: { select: { id: true, fileName: true, contentType: true, size: true } } } as const;

async function authorNames(rows: SupportMessage[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.filter((r) => r.fromStaff && r.authorId).map((r) => r.authorId!))];
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, email: true } });
  return new Map(users.map((u) => [u.id, agentName(u)!]));
}

/** List rows with their unread count and last visible message, in three queries whatever the page size. */
async function toConversations(rows: (SupportTicket & { assignee: { firstName: string | null; email: string } | null })[], viewer: Viewer): Promise<SupportConversationDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const kinds = viewer.kind === "staff" ? Prisma.sql`'MESSAGE','AUTO','SYSTEM','NOTE'` : Prisma.sql`'MESSAGE','AUTO','SYSTEM'`;
  const last = await prisma.$queryRaw<{ ticket_id: string; body: string }[]>`
    SELECT DISTINCT ON (ticket_id) ticket_id, body FROM support_messages
    WHERE ticket_id IN (${Prisma.join(ids)}) AND kind::text IN (${kinds})
    ORDER BY ticket_id, created_at DESC, id DESC`;
  const unread = viewer.kind === "staff"
    ? await prisma.$queryRaw<{ ticket_id: string; n: bigint }[]>`
        SELECT m.ticket_id, COUNT(*) AS n FROM support_messages m JOIN support_tickets t ON t.id = m.ticket_id
        WHERE m.ticket_id IN (${Prisma.join(ids)}) AND m.from_staff = false AND m.kind = 'MESSAGE' AND (t.staff_read_at IS NULL OR m.created_at > t.staff_read_at)
        GROUP BY m.ticket_id`
    : await prisma.$queryRaw<{ ticket_id: string; n: bigint }[]>`
        SELECT m.ticket_id, COUNT(*) AS n FROM support_messages m JOIN support_tickets t ON t.id = m.ticket_id
        WHERE m.ticket_id IN (${Prisma.join(ids)}) AND m.from_staff = true AND m.kind = 'MESSAGE' AND (t.customer_read_at IS NULL OR m.created_at > t.customer_read_at)
        GROUP BY m.ticket_id`;
  return rows.map((t) => ({
    id: t.id, reference: t.reference, subject: t.subject, category: t.category as SupportCategory, status: (t.status === "ANSWERED" ? "WAITING_CUSTOMER" : t.status) as SupportStatus,
    priority: t.priority, channel: t.channel, orderId: t.orderId, createdAt: t.createdAt.toISOString(), lastActivityAt: t.lastActivityAt.toISOString(),
    resolvedAt: t.resolvedAt?.toISOString() ?? null, rating: t.rating,
    unread: Number(unread.find((u) => u.ticket_id === t.id)?.n ?? 0n),
    lastMessage: last.find((l) => l.ticket_id === t.id)?.body.slice(0, 140) ?? null,
    agent: agentName(t.assignee),
  }));
}

const withAssignee = { assignee: { select: { firstName: true, email: true } } } as const;

// ---------------------------------------------------------------------------------------------- reading

export async function listForCustomer(viewer: Viewer & { kind: "customer" }): Promise<SupportConversationDto[]> {
  const or: Prisma.SupportTicketWhereInput[] = [];
  if (viewer.userId) or.push({ userId: viewer.userId });
  if (viewer.guestTicketId) or.push({ id: viewer.guestTicketId });
  if (or.length === 0) return [];
  const rows = await prisma.supportTicket.findMany({ where: { OR: or }, orderBy: [{ lastActivityAt: "desc" }, { id: "asc" }], take: 50, include: withAssignee });
  return toConversations(rows, viewer);
}

/** The conversation and its messages, or only those after `after` (the cursor from the previous answer). */
export async function getThread(viewer: Viewer, id: string, after?: string): Promise<SupportThreadDto> {
  let t = await ticketFor(viewer, id);
  // fetching is "delivered" for the other side's messages
  t = await prisma.supportTicket.update({ where: { id }, data: viewer.kind === "staff" ? { staffFetchedAt: new Date() } : { customerFetchedAt: new Date() } });
  let since: Prisma.SupportMessageWhereInput = {};
  if (after) {
    const [iso, lastId] = after.split("|");
    const at = new Date(iso ?? "");
    if (Number.isNaN(at.getTime()) || !lastId) throw new AppError(400, "VALIDATION_ERROR", "Bad cursor");
    since = { OR: [{ createdAt: { gt: at } }, { createdAt: at, id: { gt: lastId } }] };
  }
  const rows = await prisma.supportMessage.findMany({
    where: { ticketId: id, ...(viewer.kind === "staff" ? {} : { kind: { in: [...CUSTOMER_KINDS] } }), ...since },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 500,
    include: attachmentSelect,
  });
  const names = await authorNames(rows);
  const full = await prisma.supportTicket.findUniqueOrThrow({ where: { id }, include: withAssignee });
  const [conversation] = await toConversations([full], viewer);
  const lastRow = rows.at(-1);
  const otherTypingAt = viewer.kind === "staff" ? t.customerTypingAt : t.staffTypingAt;
  return {
    conversation: conversation!,
    messages: rows.map((m) => toMessage(m, t, viewer, names)),
    otherTyping: otherTypingAt !== null && Date.now() - otherTypingAt.getTime() < TYPING_MS,
    receipts: viewer.kind === "staff"
      ? { delivered: t.customerFetchedAt?.toISOString() ?? null, read: t.customerReadAt?.toISOString() ?? null }
      : { delivered: t.staffFetchedAt?.toISOString() ?? null, read: t.staffReadAt?.toISOString() ?? null },
    cursor: lastRow ? `${lastRow.createdAt.toISOString()}|${lastRow.id}` : after ?? null,
  };
}

export async function markRead(viewer: Viewer, id: string): Promise<void> {
  await ticketFor(viewer, id);
  const now = new Date();
  await prisma.supportTicket.update({ where: { id }, data: viewer.kind === "staff" ? { staffReadAt: now, staffFetchedAt: now } : { customerReadAt: now, customerFetchedAt: now } });
  if (viewer.kind === "staff" || viewer.userId) await prisma.notification.updateMany({ where: { userId: viewer.userId!, ticketId: id, readAt: null }, data: { readAt: now } });
}

export async function setTyping(viewer: Viewer, id: string): Promise<void> {
  await ticketFor(viewer, id);
  await prisma.supportTicket.update({ where: { id }, data: viewer.kind === "staff" ? { staffTypingAt: new Date() } : { customerTypingAt: new Date() } });
}

// ---------------------------------------------------------------------------------------------- writing

async function event(tx: Prisma.TransactionClient, ticketId: string, actorId: string | null, type: string, data?: Prisma.InputJsonObject) {
  await tx.supportEvent.create({ data: { ticketId, actorId, type, ...(data ? { data } : {}) } });
}

type Start = z.infer<typeof supportStartSchema>;

/**
 * Starts a conversation for a signed-in customer (userId) or a guest (input.guest). The same clientId twice is the same start.
 * `guard` runs first in the same transaction; when it throws, nothing is created.
 */
export async function startConversation(userId: string | null, input: Start, guard?: (tx: Prisma.TransactionClient) => Promise<void>): Promise<{ thread: SupportThreadDto; recoveryCode: string | null; ticketId: string }> {
  if (input.website) throw new AppError(400, "VALIDATION_ERROR", "Leave the website field empty");
  if (!userId && !input.guest) throw new AppError(400, "GUEST_DETAILS_REQUIRED", "Enter your name and email, or sign in");
  // a retry of the same start returns the conversation it made
  const again = await prisma.supportMessage.findFirst({ where: { clientId: input.clientId, ticket: userId ? { userId } : { guestEmail: input.guest!.email, userId: null } }, select: { ticketId: true } });
  if (again) {
    const viewer: Viewer = { kind: "customer", userId, guestTicketId: again.ticketId };
    return { thread: await getThread(viewer, again.ticketId), recoveryCode: null, ticketId: again.ticketId };
  }
  const openCount = await prisma.supportTicket.count({ where: { status: { notIn: ["CLOSED", "RESOLVED"] }, ...(userId ? { userId } : { guestEmail: input.guest!.email }) } });
  if (openCount >= 10) throw new AppError(409, "TOO_MANY_OPEN", "You already have several open conversations. Please continue one of them.");
  let orderId: string | null = null;
  if (input.orderId) {
    const order = userId ? await prisma.order.findFirst({ where: { id: input.orderId, userId }, select: { id: true } }) : null;
    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "That order is not on your account");
    orderId = order.id;
  }
  const code = userId ? null : newRecoveryCode();
  const s = await getSettings();
  const avail = await availability();
  const ticket = await prisma.$transaction(async (tx) => {
    await guard?.(tx);
    const t = await tx.supportTicket.create({
      data: {
        userId, subject: input.subject, category: input.category, orderId, status: "WAITING_SUPPORT", lastInboundAt: new Date(),
        ...(input.guest ? { guestName: input.guest.name, guestEmail: input.guest.email } : {}),
        customerReadAt: new Date(),
      },
    });
    if (code) await tx.supportTicket.update({ where: { id: t.id }, data: { guestTokenHash: hashCode(t.id, code) } });
    const at = new Date();
    await tx.supportMessage.create({ data: { ticketId: t.id, authorId: userId, body: input.body, clientId: input.clientId, createdAt: at } });
    const ack = `Thank you for contacting Lazaada Support. Your message has been received. Your reference is ${t.reference}.${avail.open ? ` ${s.responseTime}` : ` ${s.closedMessage}`}`;
    // a millisecond later, so the acknowledgement always sorts after the customer's message
    await tx.supportMessage.create({ data: { ticketId: t.id, kind: "AUTO", fromStaff: true, body: ack, createdAt: new Date(at.getTime() + 1) } });
    await event(tx, t.id, userId, "CREATED", { category: input.category, channel: "CHAT" });
    return t;
  });
  await alertStaff(ticket, "NEW", input.body);
  const viewer: Viewer = { kind: "customer", userId, guestTicketId: ticket.id };
  return { thread: { ...(await getThread(viewer, ticket.id)), ...(code ? { recoveryCode: code } : {}) }, recoveryCode: code, ticketId: ticket.id };
}

interface NewMessage { body: string; clientId: string | null; kind?: "MESSAGE" | "NOTE"; attachment?: { name: string; contentType: string; data: Buffer } }

/** Saves a message from the viewer; a repeat of the same clientId returns the first one. */
export async function postMessage(viewer: Viewer, id: string, input: NewMessage): Promise<{ message: SupportMessageDto; replayed: boolean }> {
  const t = await ticketFor(viewer, id);
  const staff = viewer.kind === "staff";
  const note = input.kind === "NOTE";
  if (note && !staff) throw new AppError(403, "FORBIDDEN", "Only staff can add notes");
  if (input.clientId) {
    const existing = await prisma.supportMessage.findUnique({ where: { ticketId_clientId: { ticketId: id, clientId: input.clientId } }, include: attachmentSelect });
    if (existing) return { message: toMessage(existing, t, viewer, await authorNames([existing])), replayed: true };
  }
  if (!staff && t.status === "CLOSED") throw new AppError(409, "CONVERSATION_CLOSED", "This conversation is closed. Reopen it or start a new one.");
  if (staff && !note && t.channel === "WHATSAPP") await assertWhatsAppCanSend(t);
  const now = new Date();
  let row: MessageRow;
  try {
    row = await prisma.$transaction(async (tx) => {
      const m = await tx.supportMessage.create({
        data: {
          ticketId: id, authorId: viewer.userId, fromStaff: staff, kind: note ? "NOTE" : "MESSAGE", body: input.body, clientId: input.clientId,
          ...(staff && !note && t.channel === "WHATSAPP" ? { externalStatus: "pending" } : {}),
          ...(input.attachment ? { attachment: { create: { ticketId: id, fileName: input.attachment.name, contentType: input.attachment.contentType, size: input.attachment.data.length, data: Uint8Array.from(input.attachment.data) } } } : {}),
        },
        include: attachmentSelect,
      });
      if (!note) {
        const data: Prisma.SupportTicketUpdateInput = { lastActivityAt: now };
        if (staff) {
          data.status = "WAITING_CUSTOMER";
          data.staffTypingAt = null;
          data.staffReadAt = now;
          if (!t.firstResponseAt) data.firstResponseAt = now;
          if (!t.assigneeId) { data.assignee = { connect: { id: viewer.userId } }; await event(tx, id, viewer.userId, "ASSIGNED", { to: viewer.userId, by: "first reply" }); }
          if (t.status === "RESOLVED" || t.status === "CLOSED") { data.resolvedAt = null; data.closedAt = null; }
        } else {
          data.status = "WAITING_SUPPORT";
          data.customerTypingAt = null;
          data.customerReadAt = now;
          data.lastInboundAt = now;
          if (t.status === "RESOLVED") { data.resolvedAt = null; await event(tx, id, viewer.userId, "REOPENED", { by: "customer message" }); }
        }
        await tx.supportTicket.update({ where: { id }, data });
      }
      return m;
    });
  } catch (e) {
    if (!isDuplicate(e) || !input.clientId) throw e;
    const existing = await prisma.supportMessage.findUniqueOrThrow({ where: { ticketId_clientId: { ticketId: id, clientId: input.clientId } }, include: attachmentSelect });
    return { message: toMessage(existing, t, viewer, await authorNames([existing])), replayed: true };
  }
  // the message is saved; what follows only tells people about it
  if (!note) {
    if (staff && t.channel === "WHATSAPP") row = { ...(await sendWhatsAppReply(t, row)), attachment: row.attachment };
    if (staff) await alertCustomer(t, input.body, viewer.userId);
    else await alertStaff(t, input.attachment ? "FILE" : "MESSAGE", input.body || `Sent a file: ${input.attachment?.name}`);
  }
  const fresh = await prisma.supportTicket.findUniqueOrThrow({ where: { id } });
  return { message: toMessage(row, fresh, viewer, await authorNames([row])), replayed: false };
}

async function assertWhatsAppCanSend(t: SupportTicket): Promise<void> {
  const cfg = await activeWhatsApp();
  if (!cfg) throw new AppError(409, "WHATSAPP_NOT_CONFIGURED", "WhatsApp Business is not connected or is switched off, so this reply cannot reach WhatsApp. Reply from the WhatsApp app instead.");
  if (t.waOptedOut) throw new AppError(409, "WHATSAPP_OPTED_OUT", "This customer opted out of WhatsApp messages.");
  const open = t.lastInboundAt && Date.now() - t.lastInboundAt.getTime() < 24 * 3_600_000;
  if (!open && !cfg.templateName) {
    throw new AppError(409, "WHATSAPP_WINDOW_CLOSED", "WhatsApp only allows free replies within 24 hours of the customer's last message, and no approved template is set up.");
  }
}

/** Customer side: close, reopen, rate. */
export async function customerAction(viewer: Viewer & { kind: "customer" }, id: string, action: "close" | "reopen"): Promise<void> {
  const t = await ticketFor(viewer, id);
  if (action === "close") {
    if (t.status === "CLOSED") return;
    await prisma.$transaction(async (tx) => {
      await tx.supportTicket.update({ where: { id }, data: { status: "CLOSED", closedAt: new Date(), resolvedAt: t.resolvedAt ?? new Date() } });
      await tx.supportMessage.create({ data: { ticketId: id, kind: "SYSTEM", body: "The customer closed this conversation." } });
      await event(tx, id, viewer.userId, "CLOSED", { by: "customer" });
    });
    return;
  }
  if (t.status !== "CLOSED" && t.status !== "RESOLVED") return;
  const since = t.closedAt ?? t.resolvedAt ?? t.updatedAt;
  if (Date.now() - since.getTime() > REOPEN_DAYS * 86_400_000) throw new AppError(409, "TOO_OLD_TO_REOPEN", "This conversation ended more than 30 days ago. Please start a new one.");
  await prisma.$transaction(async (tx) => {
    await tx.supportTicket.update({ where: { id }, data: { status: "WAITING_SUPPORT", closedAt: null, resolvedAt: null, lastActivityAt: new Date() } });
    await tx.supportMessage.create({ data: { ticketId: id, kind: "SYSTEM", body: "The customer reopened this conversation." } });
    await event(tx, id, viewer.userId, "REOPENED", { by: "customer" });
  });
  await alertStaff(t, "MESSAGE", "The customer reopened this conversation.");
}

export async function rate(viewer: Viewer & { kind: "customer" }, id: string, rating: number, comment: string | undefined): Promise<void> {
  const t = await ticketFor(viewer, id);
  if (t.status !== "RESOLVED" && t.status !== "CLOSED") throw new AppError(409, "NOT_RESOLVED", "You can rate a conversation once it is resolved.");
  await prisma.$transaction(async (tx) => {
    await tx.supportTicket.update({ where: { id }, data: { rating, ratingComment: comment ?? null } });
    await event(tx, id, viewer.userId, "RATED", { rating });
  });
}

/** Staff changes: status, priority, category, assignment. Each one is logged, and the customer sees status changes. */
export async function staffUpdate(actorId: string, id: string, b: z.infer<typeof supportUpdateSchema>): Promise<void> {
  const t = await ticketFor({ kind: "staff", userId: actorId }, id);
  if (b.assigneeId) {
    const ok = (await supportAgents()).some((a) => a.id === b.assigneeId);
    if (!ok) throw new AppError(400, "NOT_AN_AGENT", "That person cannot work on support");
  }
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const data: Prisma.SupportTicketUpdateInput = {};
    if (b.priority && b.priority !== t.priority) { data.priority = b.priority; await event(tx, id, actorId, "PRIORITY", { from: t.priority, to: b.priority }); }
    if (b.category && b.category !== t.category) { data.category = b.category; await event(tx, id, actorId, "CATEGORY", { from: t.category, to: b.category }); }
    if (b.assigneeId !== undefined && b.assigneeId !== t.assigneeId) {
      data.assignee = b.assigneeId ? { connect: { id: b.assigneeId } } : { disconnect: true };
      await event(tx, id, actorId, b.assigneeId ? (t.assigneeId ? "TRANSFERRED" : "ASSIGNED") : "UNASSIGNED", { from: t.assigneeId, to: b.assigneeId });
    }
    if (b.status && b.status !== t.status) {
      data.status = b.status as TicketStatus;
      data.lastActivityAt = now;
      if (b.status === "RESOLVED") data.resolvedAt = now;
      if (b.status === "CLOSED") { data.closedAt = now; data.resolvedAt = t.resolvedAt ?? now; }
      if (b.status !== "RESOLVED" && b.status !== "CLOSED") { data.resolvedAt = null; data.closedAt = null; }
      await event(tx, id, actorId, "STATUS", { from: t.status, to: b.status });
      const told = b.status === "RESOLVED" ? "This conversation was marked as resolved. Reply if you still need help, and please rate the help you received."
        : b.status === "CLOSED" ? "This conversation was closed by our support team."
        : t.status === "RESOLVED" || t.status === "CLOSED" ? "This conversation was reopened by our support team." : null;
      if (told) await tx.supportMessage.create({ data: { ticketId: id, kind: "SYSTEM", body: told } });
    }
    if (Object.keys(data).length) await tx.supportTicket.update({ where: { id }, data });
  });
  if (b.assigneeId && b.assigneeId !== t.assigneeId && b.assigneeId !== actorId) {
    await notify([b.assigneeId], { kind: "SUPPORT_ASSIGNED", title: `Assigned to you: ${t.reference}`, body: t.subject, sender: "Lazaada Support", link: `/admin/support?c=${id}`, ticketId: id });
  }
}

// ---------------------------------------------------------------------------------------------- alerts

async function alertStaff(t: SupportTicket, why: "NEW" | "MESSAGE" | "FILE", preview: string): Promise<void> {
  const s = await getSettings();
  const recipients = t.assigneeId ? [t.assigneeId] : s.notifyAllAgents ? (await supportAgents()).map((a) => a.id) : [];
  const who = t.guestName ?? (t.userId ? (await prisma.user.findUnique({ where: { id: t.userId }, select: { firstName: true, email: true } }).then((u) => agentName(u))) : null) ?? "A customer";
  const title = why === "NEW" ? `New conversation ${t.reference}` : why === "FILE" ? `${who} sent a file (${t.reference})` : `${who} replied (${t.reference})`;
  const urgent = t.priority === "HIGH" || t.priority === "URGENT";
  await notify(recipients, {
    kind: why === "NEW" ? "SUPPORT_NEW" : "SUPPORT_MESSAGE", title: urgent ? `[${t.priority}] ${title}` : title, body: preview, sender: who,
    link: `/admin/support?c=${t.id}`, ticketId: t.id, email: why === "NEW" && s.emailAgents ? { subject: `${title}: ${t.subject}` } : null,
  });
}

async function alertCustomer(t: SupportTicket, preview: string, agentId: string): Promise<void> {
  const s = await getSettings();
  const agent = agentName(await prisma.user.findUnique({ where: { id: agentId }, select: { firstName: true, email: true } })) ?? "Support";
  // someone who is looking at the conversation right now does not need an email about it
  const active = t.customerReadAt && Date.now() - t.customerReadAt.getTime() < 2 * 60_000;
  const subject = `Lazaada Support replied (${t.reference})`;
  if (t.userId) {
    await notify([t.userId], { kind: "SUPPORT_REPLY", title: `${agent} replied`, body: preview, sender: agent, link: `/support?c=${t.id}`, ticketId: t.id, email: s.emailCustomers && !active ? { subject } : null });
  } else if (t.guestEmail && s.emailCustomers && !active && !isPlaceholderEmail(t.guestEmail)) {
    const r = await sendEmail(t.guestEmail, subject, `${agent} replied to your conversation ${t.reference}`, preview, "/support");
    await prisma.supportEvent.create({ data: { ticketId: t.id, type: r.ok ? "EMAIL_SENT" : "EMAIL_FAILED", data: r.ok ? {} : { error: r.error } } });
  }
}

/** Unassigned conversations that waited too long are raised to high priority and every agent is told. */
export async function escalate(now = new Date()): Promise<number> {
  const s = await getSettings();
  if (s.escalateAfterMinutes <= 0) return 0;
  const stale = await prisma.supportTicket.findMany({
    where: { assigneeId: null, escalatedAt: null, status: { in: ["OPEN", "WAITING_SUPPORT"] }, priority: { in: ["LOW", "NORMAL"] }, lastActivityAt: { lt: new Date(now.getTime() - s.escalateAfterMinutes * 60_000) } },
    take: 50,
  });
  const agents = (await supportAgents()).map((a) => a.id);
  for (const t of stale) {
    const claimed = await prisma.supportTicket.updateMany({ where: { id: t.id, escalatedAt: null }, data: { priority: "HIGH", escalatedAt: now } });
    if (claimed.count === 0) continue;
    await prisma.supportEvent.create({ data: { ticketId: t.id, type: "ESCALATED", data: { from: t.priority, after: s.escalateAfterMinutes } } });
    await notify(agents, { kind: "SUPPORT_ESCALATED", title: `Waiting too long: ${t.reference}`, body: t.subject, sender: "Lazaada Support", link: `/admin/support?c=${t.id}`, ticketId: t.id });
  }
  return stale.length;
}

// ---------------------------------------------------------------------------------------------- inbox and statistics

export async function inbox(staffId: string, q: { filter: string; channel?: string | undefined; q: string; page: number }) {
  const where: Prisma.SupportTicketWhereInput = {};
  const and: Prisma.SupportTicketWhereInput[] = [];
  if (q.channel) and.push({ channel: q.channel as SupportTicket["channel"] });
  switch (q.filter) {
    case "open": and.push({ status: { notIn: ["RESOLVED", "CLOSED"] } }); break;
    case "mine": and.push({ assigneeId: staffId }); break;
    case "unassigned": and.push({ assigneeId: null, status: { notIn: ["RESOLVED", "CLOSED"] } }); break;
    case "high": and.push({ priority: { in: ["HIGH", "URGENT"] }, status: { notIn: ["RESOLVED", "CLOSED"] } }); break;
    case "waiting_customer": and.push({ status: { in: ["WAITING_CUSTOMER", "ANSWERED"] } }); break;
    case "waiting_support": and.push({ status: "WAITING_SUPPORT" }); break;
    case "resolved": and.push({ status: "RESOLVED" }); break;
    case "closed": and.push({ status: "CLOSED" }); break;
    case "unread": {
      const ids = await prisma.$queryRaw<{ id: string }[]>`
        SELECT DISTINCT t.id FROM support_tickets t JOIN support_messages m ON m.ticket_id = t.id
        WHERE m.from_staff = false AND m.kind = 'MESSAGE' AND (t.staff_read_at IS NULL OR m.created_at > t.staff_read_at)`;
      and.push({ id: { in: ids.map((r) => r.id) } });
      break;
    }
  }
  if (q.q) {
    const term = q.q;
    and.push({
      OR: [
        { reference: { contains: term, mode: "insensitive" } }, { subject: { contains: term, mode: "insensitive" } },
        { guestName: { contains: term, mode: "insensitive" } }, { guestEmail: { contains: term, mode: "insensitive" } }, { waId: { contains: term.replace(/\D/g, "") || term } },
        { userId: term },
        { user: { OR: [{ email: { contains: term, mode: "insensitive" } }, { firstName: { contains: term, mode: "insensitive" } }, { lastName: { contains: term, mode: "insensitive" } }, { username: { contains: term, mode: "insensitive" } }, { walletCode: { contains: term, mode: "insensitive" } }] } },
      ],
    });
  }
  if (and.length) where.AND = and;
  const [total, rows] = await Promise.all([
    prisma.supportTicket.count({ where }),
    prisma.supportTicket.findMany({
      where, orderBy: [{ lastActivityAt: "desc" }, { id: "asc" }], skip: (q.page - 1) * PAGE, take: PAGE,
      include: { ...withAssignee, user: { select: { id: true, email: true, firstName: true, lastName: true, username: true, walletCode: true } } },
    }),
  ]);
  const conversations = await toConversations(rows, { kind: "staff", userId: staffId });
  const items = conversations.map((c, i) => {
    const u = rows[i]!.user;
    return {
      ...c,
      customer: {
        name: [u?.firstName, u?.lastName].filter(Boolean).join(" ") || rows[i]!.guestName || (rows[i]!.waId ? `+${rows[i]!.waId}` : "Customer"),
        email: u && !isPlaceholderEmail(u.email) ? u.email : rows[i]!.guestEmail,
        userId: u?.id ?? null, username: u?.username ?? null, walletCode: u?.walletCode ?? null, phone: rows[i]!.waId ? `+${rows[i]!.waId}` : null,
        guest: !u && rows[i]!.channel === "CHAT",
      },
    };
  });
  return { items, total, page: q.page, take: PAGE };
}

const secs = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v)));

export async function stats() {
  const by = await prisma.supportTicket.groupBy({ by: ["status"], _count: { _all: true } });
  const n = (...s: TicketStatus[]) => by.filter((b) => s.includes(b.status)).reduce((a, b) => a + b._count._all, 0);
  const [unassigned, unread, timing, ratings] = await Promise.all([
    prisma.supportTicket.count({ where: { assigneeId: null, status: { notIn: ["RESOLVED", "CLOSED"] } } }),
    prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM support_messages m JOIN support_tickets t ON t.id = m.ticket_id
      WHERE m.from_staff = false AND m.kind = 'MESSAGE' AND (t.staff_read_at IS NULL OR m.created_at > t.staff_read_at)`,
    prisma.$queryRaw<{ first: unknown; resolution: unknown }[]>`SELECT
      AVG(EXTRACT(EPOCH FROM (first_response_at - created_at))) FILTER (WHERE first_response_at IS NOT NULL) AS first,
      AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))) FILTER (WHERE resolved_at IS NOT NULL) AS resolution
      FROM support_tickets WHERE created_at > now() - interval '90 days'`,
    prisma.supportTicket.aggregate({ _avg: { rating: true }, _count: { rating: true } }),
  ]);
  const total = by.reduce((a, b) => a + b._count._all, 0);
  return {
    total, open: n("OPEN", "IN_PROGRESS", "WAITING_CUSTOMER", "WAITING_SUPPORT", "ANSWERED"), unassigned,
    active: n("IN_PROGRESS"), waitingSupport: n("WAITING_SUPPORT", "OPEN"), waitingCustomer: n("WAITING_CUSTOMER", "ANSWERED"),
    resolved: n("RESOLVED"), closed: n("CLOSED"), unreadMessages: Number(unread[0]?.n ?? 0n),
    avgFirstResponseSec: secs(timing[0]?.first), avgResolutionSec: secs(timing[0]?.resolution),
    satisfaction: ratings._avg.rating === null ? null : Math.round(ratings._avg.rating * 10) / 10, ratings: ratings._count.rating,
  };
}

/** Read-only facts about the customer for the agent: account, recent orders with payment and delivery state, other conversations. */
export async function customerContext(id: string) {
  const t = await prisma.supportTicket.findUniqueOrThrow({ where: { id } });
  const events = await prisma.supportEvent.findMany({ where: { ticketId: id }, orderBy: { createdAt: "desc" }, take: 30 });
  const actors = await prisma.user.findMany({ where: { id: { in: events.flatMap((e) => (e.actorId ? [e.actorId] : [])) } }, select: { id: true, email: true } });
  const activity = events.map((e) => ({ type: e.type, data: e.data, at: e.createdAt.toISOString(), by: actors.find((a) => a.id === e.actorId)?.email ?? null }));
  if (!t.userId) return { account: null, orders: [], conversations: [], activity, guest: { name: t.guestName, email: t.guestEmail, phone: t.waId ? `+${t.waId}` : null } };
  const [u, orders, others] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: t.userId }, select: { id: true, email: true, firstName: true, lastName: true, username: true, walletCode: true, phone: true, createdAt: true, status: true } }),
    prisma.order.findMany({
      where: { userId: t.userId }, orderBy: { placedAt: "desc" }, take: 5,
      select: { id: true, status: true, placedAt: true, totalMinor: true, payment: { select: { status: true, method: true, verified: true, reference: true } }, shipments: { select: { status: true, delivery: { select: { status: true } } } } },
    }),
    prisma.supportTicket.findMany({ where: { userId: t.userId, id: { not: id } }, orderBy: { lastActivityAt: "desc" }, take: 10, select: { id: true, reference: true, subject: true, status: true } }),
  ]);
  return {
    account: { ...u, email: isPlaceholderEmail(u.email) ? null : u.email, createdAt: u.createdAt.toISOString() },
    orders: orders.map((o) => ({
      id: o.id, status: o.status, placedAt: o.placedAt.toISOString(), total: `$${(Number(o.totalMinor) / 100).toFixed(2)}`,
      payment: o.payment ? { status: o.payment.status, method: o.payment.method, verified: o.payment.verified, reference: o.payment.reference } : null,
      delivery: o.shipments.map((s) => s.delivery?.status ?? s.status),
    })),
    conversations: others.map((c) => ({ ...c, status: STATUS_LABELS[(c.status === "ANSWERED" ? "WAITING_CUSTOMER" : c.status) as SupportStatus] })),
    activity,
    guest: null,
  };
}

export { CATEGORY_LABELS, ATTACHMENT_MAX_BYTES };
