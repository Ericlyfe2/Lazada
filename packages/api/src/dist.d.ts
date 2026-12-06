declare module "*.cjs" {
  import type { Express } from "express";
  const app: Express;
  export default app;
}
