import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
let admin = "";
let adminId = "";
let supplierId = "";
const SECRET = `sk-test-secret-${stamp}`;
const api = (verb: "get" | "post" | "put" | "patch" | "delete", path: string) => request(app)[verb](`/api/v1/admin/sourcing${path}`).set("Authorization", `Bearer ${admin}`);

beforeAll(async () => {
  process.env["SUPPLIER_CREDENTIAL_KEY"] = "a-long-enough-test-secret-key-1";
  admin = await signUp(`src-admin-${stamp}@lazaada.test`);
  adminId = (await request(app).get("/api/v1/me").set("Authorization", `Bearer ${admin}`).expect(200)).body.id;
  await prisma.user.update({ where: { id: adminId }, data: { isAdmin: true, adminRole: "PRODUCT_MANAGER" } });
});

afterAll(async () => {
  await prisma.supplierFxRate.deleteMany({ where: { source: "test" } });
  if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } });
  await prisma.adminAction.deleteMany({ where: { actorId: adminId } });
  await prisma.user.deleteMany({ where: { id: adminId } });
  delete process.env["SUPPLIER_CREDENTIAL_KEY"];
  await prisma.$disconnect();
  redis.disconnect();
});

describe("admin sourcing API", () => {
  it("registers a supplier as unverified and not publishing, and validates input", async () => {
    await api("post", "/suppliers").send({}).expect(400);
    await api("post", "/suppliers").send({ name: "x", kind: "GHANAIAN", country: "GH", integration: "CSV_FEED" }).expect(400);
    await api("post", "/suppliers").send({ name: `Plain http ${stamp}`, kind: "GHANAIAN", country: "GH", integration: "CSV_FEED", endpointUrl: "http://insecure.example.com/f.csv" }).expect(400);
    const res = await api("post", "/suppliers").send({ name: `Admin Test Supplier ${stamp}`, kind: "INTERNATIONAL", country: "CN", integration: "CJ_DROPSHIPPING", currencies: ["USD"] }).expect(201);
    supplierId = res.body.id;
    expect(res.body).toMatchObject({ verification: "UNVERIFIED", autoPublish: false, autoFulfil: false, hasCredentials: false, connection: "DRAFT" });
    await api("post", "/suppliers").send({ name: `ADMIN test supplier ${stamp}`, kind: "INTERNATIONAL", country: "CN", integration: "CJ_DROPSHIPPING" }).expect(409);
  });
  it("refuses automatic publishing or fulfilment for an unverified supplier", async () => {
    expect((await api("patch", `/suppliers/${supplierId}`).send({ autoPublish: true }).expect(409)).body.error.code).toBe("NOT_VERIFIED");
    expect((await api("patch", `/suppliers/${supplierId}`).send({ autoFulfil: true }).expect(409)).body.error.code).toBe("NOT_VERIFIED");
  });
  it("stores credentials encrypted, never returns them, and never writes them to the audit log", async () => {
    await api("put", `/suppliers/${supplierId}/credentials`).send({ fields: { notAField: "x" } }).expect(400);
    const saved = await api("put", `/suppliers/${supplierId}/credentials`).send({ fields: { apiKey: SECRET } }).expect(200);
    expect(JSON.stringify(saved.body)).not.toContain(SECRET);
    expect(saved.body.hasCredentials).toBe(true);
    expect(saved.body.credentialsHint).toMatch(/apiKey/);
    expect(saved.body.credentialsHint).not.toContain(SECRET);
    for (const path of ["/suppliers", `/suppliers/${supplierId}`]) expect(JSON.stringify((await api("get", path).expect(200)).body)).not.toContain(SECRET);
    const row = await prisma.supplier.findUniqueOrThrow({ where: { id: supplierId } });
    expect(row.credentialsEnc).toBeTruthy();
    expect(row.credentialsEnc).not.toContain(SECRET);
    const audit = JSON.stringify(await prisma.adminAction.findMany({ where: { actorId: adminId } }));
    expect(audit).not.toContain(SECRET);
    expect(audit).toContain("[redacted]");
    const events = JSON.stringify(await prisma.supplierSyncEvent.findMany({ where: { supplierId } }));
    expect(events).not.toContain(SECRET);
    const cleared = await api("delete", `/suppliers/${supplierId}/credentials`).expect(200);
    expect(cleared.body.hasCredentials).toBe(false);
    expect(cleared.body.connection).toBe("AWAITING_CREDENTIALS");
  });
  it("refuses to store credentials when no encryption key is configured", async () => {
    delete process.env["SUPPLIER_CREDENTIAL_KEY"];
    const r = await api("put", `/suppliers/${supplierId}/credentials`).send({ fields: { apiKey: "abcdefgh" } }).expect(503);
    expect(r.body.error.code).toBe("CREDENTIAL_KEY_MISSING");
    process.env["SUPPLIER_CREDENTIAL_KEY"] = "a-long-enough-test-secret-key-1";
  });
  it("tests a connection honestly: missing credentials is reported, not faked", async () => {
    const r = await api("post", `/suppliers/${supplierId}/test`).expect(200);
    expect(r.body.ok).toBe(false);
    expect(r.body.supplier.connection).toBe("AWAITING_CREDENTIALS");
  });
  it("says the Shopify and Dawurobo connectors are built but unverified", async () => {
    const items = (await api("get", "/integrations").expect(200)).body.items as { integration: string; status: string; note: string }[];
    for (const k of ["SHOPIFY", "DAWUROBO"]) {
      expect(items.find((i) => i.integration === k)?.status).toBe("IMPLEMENTED");
      expect(items.find((i) => i.integration === k)?.note).toMatch(/NOT yet run against a live/);
    }
  });
  it("registers a Dawurobo supplier and lets an admin choose, and clear, the units offered for in-stock items", async () => {
    const s = (await api("post", "/suppliers").send({ name: `Dawu ${stamp}`, kind: "GHANAIAN", country: "GH", integration: "DAWUROBO" }).expect(201)).body;
    expect(s.connection).toBe("DRAFT");
    expect(s.credentialFields).toEqual(["apiKey", "signingSecret"]);
    expect((await api("patch", `/suppliers/${s.id}`).send({ settings: { inStockUnits: 5 } }).expect(200)).body.settings.inStockUnits).toBe(5);
    await api("patch", `/suppliers/${s.id}`).send({ settings: { inStockUnits: 0 } }).expect(400);
    expect((await api("patch", `/suppliers/${s.id}`).send({ settings: { inStockUnits: null } }).expect(200)).body.settings.inStockUnits).toBeUndefined();
    await prisma.supplier.delete({ where: { id: s.id } });
  });
  it("pricing preview and fx validation", async () => {
    await api("put", "/fx").send({ currency: "GHS", rate: "banana", source: "test" }).expect(400);
    await api("put", "/fx").send({ currency: "GHS", rate: "5", source: "test" }).expect(400); // US dollars per cedi that high is a typo
    // set the rate this price depends on (the newest wins and the database varies): GHS 1000 is $100, plus $20 shipping, plus 30%
    const source = `preview-test-${stamp}`;
    await api("put", "/fx").send({ currency: "GHS", rate: "0.1", source }).expect((res) => expect(res.status).toBeLessThan(300));
    const r = await api("post", "/pricing/preview").send({ cost: "1000", currency: "GHS", shipping: "20", rule: { minProfitMinor: 0, minMarginBps: 0, roundToMinor: 0, markupBps: 3000 } }).expect(200);
    await prisma.supplierFxRate.deleteMany({ where: { source } });
    expect(r.body.retail).toBe("156.00");
    await api("post", "/pricing/preview").send({ cost: "abc", currency: "GHS" }).expect(400);
  });
  it("global settings require a real change and validate ranges", async () => {
    await api("put", "/settings").send({}).expect(400);
    await api("put", "/settings").send({ stockBuffer: -1 }).expect(400);
    await api("put", "/settings").send({ unknownField: true }).expect(400);
  });
  it("lists overview and integration log without error", async () => {
    const o = (await api("get", "/overview").expect(200)).body;
    expect(o.products.byStatus).toBeTypeOf("object");
    expect(o.credentialsEnabled).toBe(true);
    await api("get", "/events?level=ERROR").expect(200);
    await api("get", "/events?level=NOPE").expect(400);
  });
});
