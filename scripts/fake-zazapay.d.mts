import type { Server } from "node:http";
export declare const FAKE_ZAZAPAY_PORT: number;
export declare const GHS_RATE: number;
export interface FakeZazaPayment {
  id: string;
  reference: string;
  asset: string;
  chain: string;
  price: number;
  /** Coins to send. */
  pay: number;
  currency: string;
  received: number;
  status: "pending" | "underpaid" | "confirmed";
  address: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}
export interface FakeZazapay {
  server: Server;
  url: string;
  close(): Promise<void>;
  find(ref: string): FakeZazaPayment | undefined;
  /** A customer's transfer arrives. */
  receive(ref: string, amount: number): FakeZazaPayment;
  lookupView(p: FakeZazaPayment): Record<string, unknown>;
  /** Sends a signed event to the shop and returns the HTTP status it answered with. */
  webhook(event: string, data: unknown, options?: { timestamp?: number; signature?: string; shopUrl?: string }): Promise<number>;
  state: {
    payments: Map<string, FakeZazaPayment>;
    byKey: Map<string, FakeZazaPayment>;
    created: Record<string, unknown>[];
    keys: (string | undefined)[];
    /** HTTP statuses for the next create calls. 502 still creates the payment, like a lost answer. */
    failCreate: number[];
    lookups: number;
    failLookup: number;
    ghsRate: number;
  };
}
export declare function startFakeZazapay(port?: number, options?: { apiKey?: string; webhookSecret?: string; shopUrl?: string }): Promise<FakeZazapay>;
