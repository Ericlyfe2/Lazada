import type { Request } from "express";

/**
 * The visitor's network and device context, for audit and fraud monitoring (never for tracking across sites).
 * The IP comes from Express, which honours the app's `trust proxy` setting, so behind the platform proxy it is
 * the real client address and not the proxy's. Nothing here is a credential.
 */

/** The client IP as Express resolved it, trimmed and length-capped, or null when unknown. */
export function clientIp(req: Request): string | null {
  const ip = (req.ip ?? "").trim();
  return ip ? ip.slice(0, 64) : null;
}

/** The raw User-Agent header, trimmed and length-capped, or null when absent. */
export function userAgentOf(req: Request): string | null {
  const ua = (req.header("user-agent") ?? "").trim();
  return ua ? ua.slice(0, 400) : null;
}

/** A short, human-readable device/browser label from a User-Agent, for the admin view. Best-effort, never throws. */
export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const os =
    /Windows NT 10/.test(ua) ? "Windows" :
    /Windows/.test(ua) ? "Windows" :
    /iPhone|iPad|iPod/.test(ua) ? "iOS" :
    /Android/.test(ua) ? "Android" :
    /Mac OS X|Macintosh/.test(ua) ? "macOS" :
    /Linux/.test(ua) ? "Linux" :
    null;
  const browser =
    /Edg\//.test(ua) ? "Edge" :
    /OPR\/|Opera/.test(ua) ? "Opera" :
    /Chrome\//.test(ua) && !/Chromium/.test(ua) ? "Chrome" :
    /Firefox\//.test(ua) ? "Firefox" :
    /Safari\//.test(ua) && /Version\//.test(ua) ? "Safari" :
    null;
  const parts = [browser, os].filter(Boolean);
  return parts.length ? parts.join(" on ") : "Unknown device";
}
