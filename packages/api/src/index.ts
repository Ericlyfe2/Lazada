// Vercel entry point. Vercel's Express builder requires this file to import express and export an app.
// It mounts the real application (built by createApp) under a thin wrapper that also answers /__ping,
// which proves the function itself started even if a later route misbehaves.
import express from "express";
import { createApp } from "./createApp.js";
import { startRedis } from "./db/redis.js";

startRedis();

const app = express();
app.disable("x-powered-by"); // this wrapper answers first, so its own default header must go too
app.get("/__ping", (_req, res) => void res.json({ ok: true, entry: "src/index.ts" }));
app.use(createApp());

export default app;
