import { isPlaceholderEmail } from "@lazaada/shared";
import { env } from "../config/env.js";

/**
 * Optional welcome email through Resend. Verification and password-reset mail is sent by
 * Neon Auth itself; this only covers the "thanks for joining" notice. Without credentials
 * it is a silent no-op, and it never blocks or fails a sign-up.
 */
export async function sendWelcomeEmail(to: string, name: string | null): Promise<void> {
  if (isPlaceholderEmail(to)) return;
  const key = env.RESEND_API_KEY;
  const from = env.EMAIL_FROM;
  if (!key || !from) return;
  const greeting = name ? `Hi ${name},` : "Hi there,";
  const html = `<!doctype html><html><body style="margin:0;background:#f6f6f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden">
        <tr><td style="background:linear-gradient(135deg,#ff5da2,#d5005f);padding:28px 28px 22px;color:#ffffff">
          <p style="margin:0 0 8px;font-size:22px;font-weight:800;letter-spacing:-0.02em">Lazaada</p>
          <p style="margin:0;font-size:15px;opacity:.9">Ghana&apos;s marketplace</p>
        </td></tr>
        <tr><td style="padding:28px">
          <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3">Welcome to Lazaada</h1>
          <p style="margin:0 0 16px;font-size:15px;line-height:1.6">${greeting}</p>
          <p style="margin:0 0 20px;font-size:15px;line-height:1.6">Your account is ready. Track orders, save products to your wishlist, and open a shop whenever you are ready.</p>
          <p style="margin:0 0 24px"><a href="${env.WEB_ORIGIN ?? env.CORS_ORIGIN.split(",")[0]}/account" style="display:inline-block;background:#f5006e;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:999px">Go to your account</a></p>
          <p style="margin:0;font-size:13px;line-height:1.6;color:#6b6b70">If you did not create this account, reply to this email and we will help.</p>
        </td></tr>
        <tr><td style="padding:16px 28px 24px;border-top:1px solid #ececef;font-size:12px;color:#8a8a90">
          Lazaada &middot; Prices settle in Ghana cedis
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        from,
        to: [to],
        subject: "Welcome to Lazaada",
        html,
        text: `${greeting}\n\nYour Lazaada account is ready. Track orders, save products to your wishlist, and open a shop whenever you are ready.\n\nGo to your account: ${env.WEB_ORIGIN ?? env.CORS_ORIGIN.split(",")[0]}/account`,
      }),
    });
    // A rejected message is logged without the address or the key, and never breaks sign-up.
    if (!res.ok) console.warn(`Welcome email was not accepted (HTTP ${res.status}).`);
  } catch {
    console.warn("Welcome email could not be sent.");
  }
}

const escapeHtml = (v: string): string => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Tells the customer a payment was confirmed, with a link to the receipt. Optional like every email here: with no
 * Resend credentials it does nothing, and it never throws into the payment that triggered it. The caller is
 * responsible for sending it once (see `notifyPaymentConfirmed`).
 */
export async function sendPaymentConfirmationEmail(input: { to: string; orderNumber: string; amount: string; methodLabel: string; orderId: string }): Promise<void> {
  if (isPlaceholderEmail(input.to)) return;
  const key = env.RESEND_API_KEY;
  const from = env.EMAIL_FROM;
  if (!key || !from) return;
  const base = env.WEB_ORIGIN ?? env.CORS_ORIGIN.split(",")[0];
  const receipt = `${base}/orders/${encodeURIComponent(input.orderId)}/receipt`;
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a">
<h1 style="font-size:20px">Payment received</h1>
<p>We received ${escapeHtml(input.amount)} for order ${escapeHtml(input.orderNumber)} by ${escapeHtml(input.methodLabel)}.</p>
<p><a href="${escapeHtml(receipt)}">View your receipt</a></p>
<p style="color:#6b6b70;font-size:13px">If you did not make this payment, reply to this email.</p>
</body></html>`;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: `Payment received for order ${input.orderNumber}`,
        html,
        text: `We received ${input.amount} for order ${input.orderNumber} by ${input.methodLabel}.\n\nView your receipt: ${receipt}`,
      }),
    });
    if (!res.ok) console.warn(`Payment email was not accepted (HTTP ${res.status}).`);
  } catch {
    console.warn("Payment email could not be sent.");
  }
}


/** Admin-initiated password recovery email. Throws when delivery is not configured/possible. */
export async function sendPasswordResetEmail(to: string, link: string, expiresAt: Date): Promise<void> {
  if (isPlaceholderEmail(to)) throw new Error('Missing email');
  const key = env.RESEND_API_KEY;
  const from = env.EMAIL_FROM;
  if (!key || !from) throw new Error('Email is not configured');
  const html = `<!doctype html><html><body style="margin:0;background:#f6f6f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden">
    <tr><td style="background:linear-gradient(135deg,#ff5da2,#d5005f);padding:28px 28px 22px;color:#ffffff">
      <p style="margin:0 0 8px;font-size:12px;letter-spacing:1.6px;text-transform:uppercase;opacity:.9">Lazaada account security</p>
      <h1 style="margin:0;font-size:28px;line-height:1.2;font-weight:800">Reset your password</h1>
    </td></tr>
    <tr><td style="padding:28px">
      <p style="margin:0 0 14px;font-size:16px;line-height:1.6">An administrator requested a password reset for your Lazaada account.</p>
      <p style="margin:0 0 20px;font-size:16px;line-height:1.6">Use the secure button below to choose a new password. This single-use link expires at ${expiresAt.toUTCString()}.</p>
      <p style="margin:0 0 24px"><a href="${link}" style="display:inline-block;background:#e4006a;color:#ffffff;text-decoration:none;padding:14px 22px;border-radius:999px;font-weight:700">Reset password</a></p>
      <p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#555">If the button does not work, copy this link:</p>
      <p style="margin:0;font-size:13px;line-height:1.6;word-break:break-all;color:#555">${link}</p>
      <p style="margin:20px 0 0;font-size:13px;line-height:1.6;color:#555">If you did not expect this, you can ignore this email.</p>
    </td></tr>
  </table></td></tr></table></body></html>`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from, to, subject: 'Reset your Lazaada password', html }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error('Email delivery failed');
}
