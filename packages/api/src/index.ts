import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { startRedis } from "./db/redis.js";
import { scheduleRateJob } from "./jobs/fetchRates.js";

startRedis();
scheduleRateJob();
createApp().listen(env.PORT, () => console.log(`Lazaada API on http://localhost:${env.PORT}`));
