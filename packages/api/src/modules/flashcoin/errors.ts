/**
 * Why a call to the Flashcoin node failed. The distinction matters for money: a node that is down or
 * out of sync says nothing about whether a customer's transaction is valid, so those failures must never be
 * turned into "payment rejected".
 */
export type FlashNodeErrorKind =
  | "NOT_CONFIGURED" // no RPC URL or credentials
  | "UNREACHABLE" // refused, reset, DNS failure
  | "TIMEOUT"
  | "AUTH" // 401/403: wrong RPC user or password
  | "MALFORMED" // not JSON, or not the JSON-RPC shape, or a field of the wrong type
  | "RPC_ERROR" // the node answered with an error object
  | "UNSUPPORTED" // method not found / not allowed by this client
  | "WARMING_UP" // node is starting (RPC -28)
  | "WRONG_NETWORK"; // genesis or chain does not match the original network

export class FlashNodeError extends Error {
  constructor(
    readonly kind: FlashNodeErrorKind,
    message: string,
    readonly rpcCode?: number,
  ) {
    super(message);
    this.name = "FlashNodeError";
  }
}

/** A node-side failure (as opposed to an answer about a transaction). */
export const isNodeFailure = (e: unknown): e is FlashNodeError => e instanceof FlashNodeError;
