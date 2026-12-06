import type { RateContext } from "@lazaada/shared";

export interface CurrencyContext extends RateContext {
  stale: boolean;
}

declare global {
  namespace Express {
    interface Request {
      currency: CurrencyContext;
      userId: string | undefined;
    }
  }
}
