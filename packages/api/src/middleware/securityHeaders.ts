import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import { voiceConfig } from "../modules/support/voice.js";

/**
 * Browser protections sent on every answer, API and page alike. None of these can change how a correct page behaves:
 * they stop a browser guessing a file's type, stop another site framing the shop (clickjacking), keep full addresses
 * out of the Referer header sent to other sites, and switch off device features the shop never uses (location is allowed for this site only, for delivery tracking).
 */
export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    // this site alone may ask for the location (delivery tracking) and, only once calling from the website is set up,
    // the microphone (calling support)
    "Permissions-Policy": `camera=(), microphone=(${voiceConfig() ? "self" : ""}), geolocation=(self), payment=(), usb=()`,
  });
  next();
};

const originOf = (url: string | undefined): string | null => {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
};

/**
 * `'sha256-…'` for every inline script in the page, so those exact scripts run and no other inline script can.
 * Line endings are normalised the way the browser's HTML parser does, so a page saved with Windows line endings still matches.
 */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(m[1] ?? "") || !(m[2] ?? "").trim()) continue; // external scripts are covered by 'self'
    out.push(`'sha256-${createHash("sha256").update((m[2] ?? "").replace(/\r\n?/g, "\n")).digest("base64")}'`);
  }
  return out;
}

/**
 * The Content-Security-Policy for the app page. Scripts: this site's own files plus the page's own inline scripts by
 * hash (no 'unsafe-inline', no eval). Pictures may come from any https host because supplier and seller photos live on
 * several. The browser may call this site, Neon Auth (sign-in) and the photo bucket (direct uploads), and nothing else.
 */
export function contentSecurityPolicy(html: string): string {
  const connect = ["'self'", originOf(env.NEON_AUTH_BASE_URL), originOf(env.S3_ENDPOINT ?? env.AWS_ENDPOINT_URL_S3)].filter((x): x is string => !!x);
  // the browser call to support talks to Twilio's servers directly
  if (voiceConfig()) connect.push("https://*.twilio.com", "wss://*.twilio.com");
  const directives = [
    "default-src 'self'",
    `script-src 'self' ${inlineScriptHashes(html).join(" ")}`.trim(),
    "style-src 'self' 'unsafe-inline'", // React sets style attributes; scripts stay locked down above
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  if (env.NODE_ENV === "production") directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
