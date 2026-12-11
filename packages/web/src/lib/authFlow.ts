import type { MePayload } from "@lazaada/shared";

/** Only ever redirect inside this site. Rejects //evil.com and absolute URLs. */
export function safeNext(value: string | null | undefined): string | null {
  if (!value) return null;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
  return value;
}

/** Where a signed-in account should land by default. */
export function homeFor(user: MePayload | null): string {
  return user?.isAdmin ? "/admin/overview" : "/account";
}

export function fullName(user: MePayload): string {
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return name || user.email || user.phone || "Your account";
}

export function splitName(name: string | undefined | null): { firstName: string; lastName: string } {
  const trimmed = name?.trim() ?? "";
  if (!trimmed) return { firstName: "", lastName: "" };
  const space = trimmed.indexOf(" ");
  return space === -1
    ? { firstName: trimmed, lastName: "" }
    : { firstName: trimmed.slice(0, space), lastName: trimmed.slice(space + 1).trim() };
}
