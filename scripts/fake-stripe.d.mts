import type { Server } from "node:http";
export declare const FAKE_STRIPE_PORT: number;
export declare function startFakeStripe(port?: number): Promise<Server>;
