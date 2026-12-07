import type { Server } from "node:http";
export declare const FAKE_PORT: number;
export declare const FAKE_AUTH_URL: string;
export declare function startFakeNeonAuth(port?: number): Promise<Server>;
