import type { Server } from "node:http";
export declare const FAKE_PAYSTACK_PORT: number;
export interface FakeTransaction {
  id: number;
  status: string;
  reference: string;
  amount: number;
  requested: number;
  fees: number | null;
  currency: string;
  email: string;
  callbackUrl: string;
  cancelUrl: string;
  createdAt: string;
}
export interface FakePaystack {
  server: Server;
  url: string;
  pay(t: FakeTransaction): void;
  /** Sends an event to the shop. Returns the HTTP status the shop answered with. */
  webhook(t: FakeTransaction, options?: { event?: string; signature?: string | null; headers?: Record<string, string> | ((body: string) => Record<string, string>) }): Promise<number | undefined>;
  state: {
    transactions: Map<string, FakeTransaction>;
    created: Record<string, unknown>[];
    verified: number;
    failInitialize: number;
    failVerify: number;
    failList: number;
    /** The page numbers asked for, in order. */
    listed: number[];
    rateLimitReset: string;
  };
}
export declare function startFakePaystack(port?: number, options?: { secretKey?: string; currencies?: string[]; shopUrl?: string }): Promise<FakePaystack>;
