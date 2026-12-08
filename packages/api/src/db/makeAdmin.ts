import "../config/env.js";
import { prisma } from "./prisma.js";

// Sign up in the app first, then: pnpm make-admin you@example.com
const email = process.argv[2]?.toLowerCase();
const { count } = email
  ? await prisma.user.updateMany({ where: { email, authId: { not: null } }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } })
  : { count: 0 };
console.log(count ? `${email} is now a super admin.` : "No signed-up account with that email. Sign up and sign in first.");
await prisma.$disconnect();
process.exit(count ? 0 : 1);
