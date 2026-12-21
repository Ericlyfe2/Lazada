/**
 * Customer support: the one official contact number, and the shapes the shop, the admin area and the API exchange.
 * Every screen reads the number from here so no page can show a different one.
 */

export const SUPPORT_PHONE_DISPLAY = "+1 (571) 504-1126";
export const SUPPORT_PHONE_E164 = "+15715041126";
export const SUPPORT_TEL_URL = `tel:${SUPPORT_PHONE_E164}`;
export const SUPPORT_WHATSAPP_URL = `https://wa.me/${SUPPORT_PHONE_E164.slice(1)}`;

export const SUPPORT_CATEGORIES = [
  "ACCOUNT", "REGISTRATION", "ORDERS", "PAYMENTS", "REFUNDS", "DELIVERY", "PRODUCTS", "SELLERS", "WALLET", "TECHNICAL", "SECURITY", "OTHER",
] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];
export const CATEGORY_LABELS: Record<SupportCategory, string> = {
  ACCOUNT: "Account and login", REGISTRATION: "Registration", ORDERS: "Orders", PAYMENTS: "Payments", REFUNDS: "Refunds",
  DELIVERY: "Delivery", PRODUCTS: "Product enquiries", SELLERS: "Seller and shop enquiries", WALLET: "Wallet enquiries",
  TECHNICAL: "Technical problems", SECURITY: "Security concerns", OTHER: "Other",
};

export const SUPPORT_STATUSES = ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER", "WAITING_SUPPORT", "RESOLVED", "CLOSED"] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];
export const STATUS_LABELS: Record<SupportStatus, string> = {
  OPEN: "Open", IN_PROGRESS: "In progress", WAITING_CUSTOMER: "Waiting for customer", WAITING_SUPPORT: "Waiting for support", RESOLVED: "Resolved", CLOSED: "Closed",
};

export const SUPPORT_PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type SupportPriority = (typeof SUPPORT_PRIORITIES)[number];

export const SUPPORT_CHANNELS = ["CHAT", "WHATSAPP", "PHONE"] as const;
export type SupportChannel = (typeof SUPPORT_CHANNELS)[number];
export const CHANNEL_LABELS: Record<SupportChannel, string> = { CHAT: "In-platform chat", WHATSAPP: "WhatsApp", PHONE: "Telephone enquiry" };

export const INBOX_FILTERS = ["all", "unread", "open", "mine", "unassigned", "high", "waiting_customer", "waiting_support", "resolved", "closed"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

/** What attachments may be: checked again on the server by the file's own bytes. */
export const ATTACHMENT_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"] as const;
export const ATTACHMENT_MAX_BYTES = 3 * 1024 * 1024;

/**
 * "sent": saved by the server. "delivered": the other side's screen has fetched it. "read": the other side opened the
 * conversation after it arrived. For WhatsApp the provider's own statuses are used instead.
 */
export type DeliveryState = "sent" | "delivered" | "read" | "failed";

export interface SupportAttachmentDto { id: string; name: string; contentType: string; size: number }

export interface SupportMessageDto {
  id: string;
  clientId: string | null;
  /** MESSAGE: written by a person. AUTO: an automatic acknowledgement. SYSTEM: a status change. NOTE: staff only. */
  kind: "MESSAGE" | "AUTO" | "SYSTEM" | "NOTE";
  fromStaff: boolean;
  /** The agent's first name for staff messages, "You"-agnostic: screens decide how to label their own side. */
  author: string;
  body: string;
  at: string;
  attachment: SupportAttachmentDto | null;
  /** Set on the messages the viewer sent. */
  state: DeliveryState | null;
  /** For WhatsApp messages: the provider's error, when it refused or failed to deliver. */
  error: string | null;
}

export interface SupportConversationDto {
  id: string;
  reference: string;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  priority: SupportPriority;
  channel: SupportChannel;
  orderId: string | null;
  createdAt: string;
  lastActivityAt: string;
  resolvedAt: string | null;
  rating: number | null;
  /** Messages the viewer has not seen. */
  unread: number;
  lastMessage: string | null;
  /** The name of the agent looking after it, if any. */
  agent: string | null;
}

export interface SupportThreadDto {
  conversation: SupportConversationDto;
  messages: SupportMessageDto[];
  /** The other side was typing in the last few seconds. */
  otherTyping: boolean;
  /** When the other side last fetched and last read this conversation, to work out the state of older messages. */
  receipts: { delivered: string | null; read: string | null };
  /** A visitor who is not signed in can come back to the conversation with this code; shown once, when it starts. */
  recoveryCode?: string;
  /** Pass back as `after` to receive only newer messages. */
  cursor: string | null;
}

export interface SupportAvailabilityDto {
  /** Within business hours, not a holiday, and switched on. */
  open: boolean;
  /** An agent has had the support inbox open in the last few minutes. Never true while closed. */
  agentOnline: boolean;
  message: string;
  responseTime: string;
}

export interface SupportConfigDto {
  phoneDisplay: string;
  telUrl: string;
  whatsappUrl: string;
  availability: SupportAvailabilityDto;
  voice: boolean;
  push: { configured: boolean; publicKey: string | null };
}

export interface NotificationDto {
  id: string;
  title: string;
  body: string;
  sender: string;
  link: string;
  reference: string | null;
  at: string;
  read: boolean;
}

export interface SupportSettings {
  enabled: boolean;
  timeZone: string;
  /** Weekday 0 (Sunday) to 6, each with "HH:MM" opening and closing, or null when closed all day. */
  hours: ({ open: string; close: string } | null)[];
  /** "YYYY-MM-DD" dates in timeZone when support is closed all day. */
  holidays: string[];
  responseTime: string;
  openMessage: string;
  closedMessage: string;
  /** Alert every agent about unassigned conversations (otherwise only the inbox shows them). */
  notifyAllAgents: boolean;
  /** Email agents when a conversation arrives, when email is set up. */
  emailAgents: boolean;
  /** Email customers when an agent replies, when email is set up. */
  emailCustomers: boolean;
  /** Minutes an unassigned conversation may wait before it is raised to high priority. 0 turns escalation off. */
  escalateAfterMinutes: number;
  /** Minutes to wait before each automatic retry of a failed push, email or WhatsApp message; its length is the retry count. */
  retryMinutes: number[];
}

export const DEFAULT_SUPPORT_SETTINGS: SupportSettings = {
  enabled: true,
  timeZone: "America/New_York",
  hours: [null, { open: "09:00", close: "18:00" }, { open: "09:00", close: "18:00" }, { open: "09:00", close: "18:00" }, { open: "09:00", close: "18:00" }, { open: "09:00", close: "18:00" }, null],
  holidays: [],
  responseTime: "We usually reply within a few hours.",
  openMessage: "Need help with something? Our support team is here to assist you. Choose your preferred way to contact us.",
  closedMessage: "Our support team is currently unavailable. Send us a message and we will get back to you.",
  notifyAllAgents: true,
  emailAgents: true,
  emailCustomers: true,
  escalateAfterMinutes: 120,
  retryMinutes: [1, 5, 15, 30, 60],
};

/** The four outside communication systems managed in Admin > Communications. */
export const COMM_CHANNELS = ["WHATSAPP", "VOICE", "PUSH", "RETRIES"] as const;
export type CommChannel = (typeof COMM_CHANNELS)[number];
export const COMM_CHANNEL_LABELS: Record<CommChannel, string> = {
  WHATSAPP: "WhatsApp Business", VOICE: "Website voice calling", PUSH: "Browser push notifications", RETRIES: "Scheduled retries",
};

export interface CommChannelDto {
  channel: CommChannel;
  label: string;
  /** Every required server setting is present (names only are ever reported). */
  configured: boolean;
  missing: string[];
  enabled: boolean;
  /** Switching on is allowed only within this many minutes of a successful provider check. */
  canEnable: boolean;
  verifiedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  details: Record<string, string | number | boolean | null>;
  stats: Record<string, number>;
}

export interface CommRunDto { id: string; trigger: string; startedAt: string; finishedAt: string | null; ok: boolean | null; summary: Record<string, unknown> | null; error: string | null }

export interface CommJobDto {
  id: string;
  source: "NOTIFICATION" | "WHATSAPP";
  channel: string;
  status: string;
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  reference: string;
  to: string;
  createdAt: string;
  updatedAt: string;
  canRetry: boolean;
  canCancel: boolean;
}

/** Is `at` inside the business hours of `s`? Uses the configured time zone, not the server's. */
export function withinHours(s: SupportSettings, at: Date): boolean {
  if (!s.enabled) return false;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: s.timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false })
      .formatToParts(at).map((p) => [p.type, p.value]),
  );
  const day = `${parts["year"]}-${parts["month"]}-${parts["day"]}`;
  if (s.holidays.includes(day)) return false;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts["weekday"] ?? "");
  const today = s.hours[weekday];
  if (!today) return false;
  const now = `${(parts["hour"] === "24" ? "00" : parts["hour"])}:${parts["minute"]}`;
  return now >= today.open && now < today.close;
}
