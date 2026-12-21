import type { Prisma } from "@prisma/client";
import { DEFAULT_SUPPORT_SETTINGS, supportSettingsSchema, withinHours, type SupportAvailabilityDto, type SupportSettings } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";

const ONLINE_WINDOW_MS = 3 * 60_000;

export async function getSettings(): Promise<SupportSettings> {
  const row = await prisma.supportSetting.findUnique({ where: { id: 1 } });
  const parsed = supportSettingsSchema.safeParse({ ...DEFAULT_SUPPORT_SETTINGS, ...(row?.data as object | undefined) });
  return parsed.success ? parsed.data : DEFAULT_SUPPORT_SETTINGS;
}

export async function saveSettings(data: SupportSettings, actorId: string): Promise<SupportSettings> {
  const json = data as unknown as Prisma.InputJsonObject;
  await prisma.supportSetting.upsert({ where: { id: 1 }, create: { id: 1, data: json, updatedBy: actorId }, update: { data: json, updatedBy: actorId } });
  return getSettings();
}

/** "Online" needs both: inside business hours, and an agent who had the support inbox open in the last few minutes. */
export async function availability(now = new Date()): Promise<SupportAvailabilityDto> {
  const s = await getSettings();
  const open = withinHours(s, now);
  const agentOnline = open && (await prisma.user.count({ where: { isAdmin: true, deletedAt: null, supportSeenAt: { gte: new Date(now.getTime() - ONLINE_WINDOW_MS) } } })) > 0;
  return { open, agentOnline, message: open ? s.openMessage : s.closedMessage, responseTime: s.responseTime };
}

/** Records that a staff member is looking at the inbox, at most once a minute. */
export async function markStaffSeen(userId: string): Promise<void> {
  const cutoff = new Date(Date.now() - 60_000);
  await prisma.user.updateMany({ where: { id: userId, OR: [{ supportSeenAt: null }, { supportSeenAt: { lt: cutoff } }] }, data: { supportSeenAt: new Date() } });
}
