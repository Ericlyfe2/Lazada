import { createApp } from "./createApp.js";
import { env } from "./config/env.js";
import { startRedis } from "./db/redis.js";
import { scheduleRateJob } from "./jobs/fetchRates.js";

// On Vercel the platform owns the HTTP listener and functions are short-lived,
// so only the app is exported; locally we listen and run the hourly FX job.
const onVercel = Boolean(process.env["VERCEL"]);

startRedis();
const app = createApp();

if (!onVercel) {
  scheduleRateJob();
  app.listen(env.PORT, () => console.log(`Lazaada API on http://localhost:${env.PORT}`));
}

export default app;
