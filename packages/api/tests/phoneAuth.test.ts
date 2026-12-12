import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { signUp, usLocal, usPhone } from "./signUp.js";

/**
 * Sign-up and sign-in with a mobile number: the number is the login, email is optional, and every way of writing one US number is
 * one account, and a number from another country starts with + and its country code.
 */
const app = createApp();
const stamp = String(Date.now()).slice(-7);
const intl = usPhone(stamp, 1);
const local = usLocal(intl); // (AAA) EEE-LLLL
const PASSWORD = "Passw0rd!23";
const body = { firstName: "Ama", lastName: "Mensah", phone: local, password: PASSWORD };
const cookieOf = (res: { headers: Record<string, unknown> }) => ((res.headers["set-cookie"] as string[] | undefined) ?? []).find((c) => c.startsWith("lz_session="))?.split(";")[0] ?? "";

const second = usPhone(stamp, 2);
const phones = [intl, second];
beforeAll(async () => { await prisma.user.deleteMany({ where: { phoneKey: { in: phones } } }); });
afterAll(async () => { await prisma.user.deleteMany({ where: { phoneKey: { in: phones } } }); });

describe("phone sign-up", () => {
  it("creates an account with no email, signs it in and hides the stand-in email", async () => {
    const res = await request(app).post("/api/v1/auth/signup/phone").send(body).expect(201);
    const cookie = cookieOf(res);
    expect(cookie).not.toBe("");
    const me = await request(app).get("/api/v1/me").set("Cookie", cookie).expect(200);
    expect(me.body).toMatchObject({ email: "", phone: intl, firstName: "Ama", lastName: "Mensah" });
    const row = await prisma.user.findUniqueOrThrow({ where: { phoneKey: intl } });
    expect(row.email.endsWith("@phone.lazaada.invalid")).toBe(true);
    expect(row.passwordHash).toMatch(/^scrypt\$/);
    expect(row.passwordHash).not.toContain(PASSWORD);
  });

  it("refuses the same number written the other way", async () => {
    const res = await request(app).post("/api/v1/auth/signup/phone").send({ ...body, phone: intl }).expect(409);
    expect(res.body.error.code).toBe("PHONE_TAKEN");
    await request(app).post("/api/v1/auth/phone/check").send({ phone: local }).expect(409);
    await request(app).post("/api/v1/auth/phone/check").send({ phone: usPhone(stamp, 3) }).expect(200);
  });

  it("refuses numbers that are not US numbers, short numbers and weak passwords", async () => {
    const bad = await request(app).post("/api/v1/auth/signup/phone").send({ ...body, phone: intl.slice(3) }).expect(400); // 9 digits
    expect(JSON.stringify(bad.body)).toContain("10-digit US phone number");
    await request(app).post("/api/v1/auth/signup/phone").send({ ...body, phone: "0241234567" }).expect(400); // the old Ghana format
    await request(app).post("/api/v1/auth/signup/phone").send({ ...body, phone: "5551234567" }).expect(400); // exchange cannot start with 1
    await request(app).post("/api/v1/auth/signup/phone").send({ ...body, phone: "0241" }).expect(400);
    await request(app).post("/api/v1/auth/signup/phone").send({ ...body, phone: usPhone(stamp, 4), password: "short" }).expect(400);
    await request(app).post("/api/v1/auth/signup/phone").send({ ...body, phone: usPhone(stamp, 4), firstName: "" }).expect(400);
    expect(await prisma.user.count({ where: { phoneKey: usPhone(stamp, 4) } })).toBe(0);
  });
});

describe("phone sign-in", () => {
  it("signs in with the number written either way", async () => {
    for (const phone of [local, intl, intl.slice(2), `1-${intl.slice(2, 5)}-${intl.slice(5, 8)}-${intl.slice(8)}`, ` ${intl.slice(2, 5)} ${intl.slice(5)} `]) {
      const res = await request(app).post("/api/v1/auth/login/phone").send({ phone, password: PASSWORD }).expect(200);
      const me = await request(app).get("/api/v1/me").set("Cookie", cookieOf(res)).expect(200);
      expect(me.body.phone).toBe(intl);
    }
  });
  it("refuses a wrong password and an unknown number with the same message", async () => {
    const wrong = await request(app).post("/api/v1/auth/login/phone").send({ phone: local, password: "Nope12345!x" }).expect(401);
    const unknown = await request(app).post("/api/v1/auth/login/phone").send({ phone: "(202) 555-0101", password: PASSWORD }).expect(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    await request(app).post("/api/v1/auth/login/phone").send({ phone: "12345", password: PASSWORD }).expect(400);
  });
  it("cannot be used to sign in to a phone-only account by guessing the stand-in email", async () => {
    // the stand-in address has no Neon Auth account, so nothing can authenticate as it
    const res = await request(app).post("/api/v1/auth/login/phone").send({ phone: "12025550101@phone.lazaada.invalid", password: PASSWORD });
    expect(res.status).toBe(400);
  });
});

describe("an account with an email can add a number and sign in with it", () => {
  it("saves the number from the profile, then logs in by phone through Neon Auth", async () => {
    const email = `phone-${Date.now()}@lazaada.test`;
    const token = await signUp(email);
    const phone = second;
    // the token must belong to a known shop user first
    await request(app).post("/api/v1/auth/session").set("Authorization", `Bearer ${token}`).expect(200);
    const res = await request(app).patch("/api/v1/auth/profile").set("Authorization", `Bearer ${token}`).send({ firstName: "Kofi", lastName: "Boateng", phone: usLocal(second) }).expect(200);
    expect(res.body.phone).toBe(phone);
    // the password the fake Neon Auth account was made with (see signUp.ts)
    const ok = await request(app).post("/api/v1/auth/login/phone").send({ phone: usLocal(second), password: "Test12345!" }).expect(200);
    const me = await request(app).get("/api/v1/me").set("Cookie", cookieOf(ok)).expect(200);
    expect(me.body.email).toBe(email);
    await request(app).post("/api/v1/auth/login/phone").send({ phone, password: "WrongPass1!x" }).expect(401);
    await prisma.user.deleteMany({ where: { email } });
  });
  it("refuses a number that belongs to another account", async () => {
    const email = `phone2-${Date.now()}@lazaada.test`;
    const token = await signUp(email);
    await request(app).post("/api/v1/auth/session").set("Authorization", `Bearer ${token}`).expect(200);
    const res = await request(app).patch("/api/v1/auth/profile").set("Authorization", `Bearer ${token}`).send({ firstName: "A", lastName: "B", phone: local }).expect(409);
    expect(res.body.error.code).toBe("PHONE_TAKEN");
    await prisma.user.deleteMany({ where: { email } });
  });
  it("a phone-only account cannot remove its number", async () => {
    const login = await request(app).post("/api/v1/auth/login/phone").send({ phone: local, password: PASSWORD }).expect(200);
    const res = await request(app).patch("/api/v1/auth/profile").set("Cookie", cookieOf(login)).send({ firstName: "Ama", lastName: "Mensah", phone: "" }).expect(400);
    expect(res.body.error.code).toBe("PHONE_REQUIRED");
  });
});
