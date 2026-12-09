/**
 * Runs one real Flashcoin node + network health check from THIS machine and prints it. Use it on the server
 * that hosts the API (a laptop proves nothing about the deployed backend). It reads FLASH_* from the environment,
 * stores the result if the database is reachable, and exits 0 only when every node-derived check passes.
 */
import "dotenv/config";
import { checkNodeHealth } from "../modules/flashcoin/service.js";
import { prisma } from "../db/prisma.js";

const health = await checkNodeHealth("CLI");
console.log(JSON.stringify(health, null, 2));
await prisma.$disconnect().catch(() => undefined);
process.exit(Object.values(health.verdicts).every((v) => v.status === "PASS") ? 0 : 1);
