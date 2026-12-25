import { beforeEach, expect, test, vi } from "vitest";

const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("localStorage", store());
  vi.stubGlobal("sessionStorage", store());
});

test("a guest's list is newest first, has no repeats and stops growing", async () => {
  const { addGuestView, guestViews, clearGuestViews } = await import("./guestViews");
  for (let i = 0; i < 30; i++) addGuestView(`p${i}`);
  addGuestView("p20");
  expect(guestViews()).toHaveLength(24);
  expect(guestViews().slice(0, 3)).toEqual(["p20", "p29", "p28"]);
  clearGuestViews();
  expect(guestViews()).toEqual([]);
});

test("the old list every account on the device shared is removed, and nonsense in storage is ignored", async () => {
  localStorage.setItem("recent", '["someone-elses"]');
  sessionStorage.setItem("lazaada:seen", '{"not":"a list"}');
  const { guestViews } = await import("./guestViews");
  expect(localStorage.getItem("recent")).toBeNull();
  expect(guestViews()).toEqual([]);
});
