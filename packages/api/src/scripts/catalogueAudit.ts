/** Prints the catalogue quality audit as JSON. Read only. Run: pnpm --filter @lazaada/api catalogue:audit */
import { prisma } from "../db/prisma.js";
import { catalogueAudit } from "../modules/sourcing/audit.js";

console.log(JSON.stringify(await catalogueAudit(), null, 2));
await prisma.$disconnect();
process.exit(0);
