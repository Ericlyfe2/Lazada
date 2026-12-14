import type { IncomingHttpHeaders, Server } from "node:http";
export declare const FAKE_PAYPAL_PORT: number;
export interface FakePayPalOrder {
  id: string;
  status: "PAYER_ACTION_REQUIRED" | "APPROVED" | "COMPLETED" | "VOIDED";
  source: "paypal" | "crypto";
  value: string;
  /** Overrides what PayPal says it collected. */
  collected?: string;
  currency?: string;
  invoiceId: string;
  customId: string;
  returnUrl: string;
  cancelUrl: string;
  capture: { id: string; status: string; amount: { currency_code: string; value: string } } | null;
  errors?: unknown[];
}
export interface FakePayPal {
  server: Server;
  url: string;
  /** Delivers a genuine event to the shop. Returns the HTTP status the shop answered with. */
  webhook(type: string, order: FakePayPalOrder): Promise<number | undefined>;
  /** Marks money as collected (or declined, pending, refunded) without the shop asking. */
  take(order: FakePayPalOrder, status: string): void;
  state: {
    orders: Map<string, FakePayPalOrder>;
    created: { body: Record<string, never>; headers: IncomingHttpHeaders }[];
    captures: { id: string; requestId: string | undefined }[];
    tokensIssued: number;
    token: string;
    signatures: Set<string>;
    failCreate: number;
    failRead: number;
    failToken: number;
    failVerify: number;
    failCapture: number;
    captureIssue: string;
    captureStatus: string;
    captureDelayMs: number;
    captureThenDrop: boolean;
    sendWebhooks: boolean;
  };
}
export declare function startFakePayPal(port?: number, options?: { clientId?: string; clientSecret?: string; webhookId?: string; shopUrl?: string; sendWebhooks?: boolean }): Promise<FakePayPal>;
