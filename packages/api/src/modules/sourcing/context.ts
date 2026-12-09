import type { Supplier } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { decryptCredentials } from "./crypto.js";
import type { AdapterContext } from "./types.js";

/** What an adapter is given for one supplier: its public settings, its decrypted credentials and, for feed suppliers, a lazy reader for an uploaded file. */
export function buildContext(s: Supplier, now: Date): AdapterContext {
  return {
    supplier: { id: s.id, name: s.name, endpointUrl: s.endpointUrl, settings: (s.settings ?? {}) as Record<string, unknown>, destinations: s.destinations },
    credentials: decryptCredentials(s.credentialsEnc), now,
    loadUpload: async () => {
      const u = await prisma.supplierFeedUpload.findUnique({ where: { supplierId: s.id } });
      return u ? { format: u.format as "csv" | "json" | "xml", text: Buffer.from(u.content).toString("utf8") } : null;
    },
  };
}
