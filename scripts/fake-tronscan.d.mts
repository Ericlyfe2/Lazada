import type { Server } from "node:http";

export declare const USDT_TRC20_CONTRACT: string;

export interface FakeTx {
  confirmed?: boolean;
  confirmations?: number; timestamp?: number;
  contractRet?: string;
  revert?: boolean;
  transfers?: { to: string; amount_str: string | number | bigint; contract?: string; from?: string }[];
}

export interface FakeTronscan {
  url: string;
  server: Server;
  close(): Promise<void>;
  state: { txs: Map<string, FakeTx>; requests: string[] };
}

export declare function startFakeTronscan(port?: number): Promise<FakeTronscan>;

/** Record `hash` as a confirmed USDT transfer of `amountUnits` (smallest units) to `address`. */
export declare function markPaid(
  state: FakeTronscan["state"],
  hash: string,
  address: string,
  amountUnits: string | number | bigint,
  over?: { confirmed?: boolean; confirmations?: number; timestamp?: number; contractRet?: string; revert?: boolean; contract?: string },
): void;
