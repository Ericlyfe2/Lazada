/**
 * Static checks on a supplier image URL (no network). A URL passes only if it is https, has no credentials, no
 * unusual port, is not an IP literal in a private range, and looks like an image path. The actual download, when it
 * happens, goes through `safeFetch`, which re-checks the resolved address (SSRF) and caps the size.
 */
import net from "node:net";
import { isPublicIp } from "./ssrf.js";

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|avif)(\?|$)/i;

export function assertSafeImageUrl(raw: string | undefined | null): string | null {
  if (!raw || raw.length > 1000) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (u.port && u.port !== "443") return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (net.isIP(host) && !isPublicIp(host)) return null;
  // Some CDNs serve images from extension-less paths; accept those only on a recognised image path hint.
  if (!IMAGE_EXT.test(u.pathname + u.search) && !/(image|img|photo|cdn|media|upload|files)/i.test(u.hostname + u.pathname)) return null;
  return u.toString();
}
