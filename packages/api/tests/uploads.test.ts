import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { signUp } from "./signUp.js";

// Made-up storage settings: signing happens locally, nothing is sent anywhere.
vi.stubEnv("S3_ENDPOINT", "https://storage.example.test");
vi.stubEnv("S3_ACCESS_KEY_ID", "test-key-id");
vi.stubEnv("S3_SECRET_ACCESS_KEY", "test-secret");
vi.stubEnv("S3_REGION", "us-east-1");
const { createApp } = await import("../src/createApp.js");
const { prisma } = await import("../src/db/prisma.js");
const { redis } = await import("../src/db/redis.js");

const app = createApp();
const email = `up-seller-${Date.now()}@lazaada.test`;
let token = "";
const upload = (body: object) => request(app).post("/api/v1/seller/uploads").set("Authorization", `Bearer ${token}`).send(body);

beforeAll(async () => {
  token = await signUp(email);
  await request(app).post("/api/v1/seller/apply").set("Authorization", `Bearer ${token}`).send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: "Upload Shop", city: "Accra" }).expect(201);
});
afterAll(async () => {
  await prisma.seller.deleteMany({ where: { owner: { email } } });
  await prisma.user.deleteMany({ where: { email } });
  await prisma.$disconnect();
  redis.disconnect();
  vi.unstubAllEnvs();
});

describe("product photo uploads", () => {
  it("is only for approved shops", async () => {
    await request(app).post("/api/v1/seller/uploads").send({ contentType: "image/png", size: 10 }).expect(401);
    await upload({ contentType: "image/png", size: 10 }).expect(403);
  });

  it("gives an approved seller a short-lived upload link inside their own folder", async () => {
    const shop = await prisma.seller.findFirstOrThrow({ where: { owner: { email } } });
    await prisma.seller.update({ where: { id: shop.id }, data: { status: "APPROVED" } });
    const res = await upload({ contentType: "image/png", size: 1234 }).expect(201);
    const url = new URL(res.body.uploadUrl);
    expect(url.origin).toBe("https://storage.example.test");
    expect(url.pathname).toMatch(new RegExp(`^/product-images/products/${shop.id}/[0-9a-f-]{36}\\.png$`));
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    // type and size are part of the signature, so the link cannot be used for another file kind or a bigger one
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toContain("content-length");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toContain("content-type");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toContain("cache-control");
    expect(res.body.publicUrl).toBe(url.origin + url.pathname);
    // every signed header must be one the browser sends: its own two, or one we hand back
    const sent = ["host", "content-length", ...Object.keys(res.body.headers).map((h) => h.toLowerCase())];
    expect(url.searchParams.get("X-Amz-SignedHeaders")!.split(";").filter((h) => !sent.includes(h))).toEqual([]);
  });

  it("refuses other file types and files over 5 MB", async () => {
    await upload({ contentType: "image/svg+xml", size: 10 }).expect(400);
    await upload({ contentType: "image/png", size: 5 * 1024 * 1024 + 1 }).expect(400);
  });
});
