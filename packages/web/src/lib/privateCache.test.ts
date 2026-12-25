import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, test } from "vitest";
import { forgetPrivateData } from "./privateCache";

test("another account on the same device never sees the last one's data", async () => {
  const qc = new QueryClient();
  const theirs = [["wishlist", "ann", "ids"], ["cart", "ann", "USD"], ["orders", "ann", "USD", "all"], ["wallet", "ann"], ["admin", "users"], ["anything-added-later"]];
  for (const key of theirs) qc.setQueryData(key, "Ann's");
  qc.setQueryData(["product", "USD", "lamp"], "a lamp");
  await forgetPrivateData(qc);
  for (const key of theirs) expect(qc.getQueryData(key), key.join("/")).toBeUndefined();
  expect(qc.getQueryData(["product", "USD", "lamp"])).toBe("a lamp"); // the catalogue is the same for everyone
});

test("an answer still on its way for the last account is thrown away", async () => {
  const qc = new QueryClient();
  let arrive = (_: string) => {};
  const late = qc.fetchQuery({ queryKey: ["cart", "ann", "USD"], queryFn: () => new Promise<string>((r) => { arrive = r; }), retry: false }).catch(() => "cancelled");
  await forgetPrivateData(qc);
  arrive("Ann's cart");
  await late;
  expect(qc.getQueryData(["cart", "ann", "USD"])).toBeUndefined();
});

test("what is on screen is asked for again as the new visitor", async () => {
  const qc = new QueryClient();
  let who = "ann";
  const seen: unknown[] = [];
  const stop = new QueryObserver(qc, { queryKey: ["admin", "me"], queryFn: () => Promise.resolve(who), staleTime: Infinity }).subscribe((r) => seen.push(r.data));
  await expect.poll(() => qc.getQueryData(["admin", "me"])).toBe("ann");
  who = "ben";
  seen.length = 0;
  await forgetPrivateData(qc);
  expect(qc.getQueryData(["admin", "me"])).toBe("ben");
  expect(seen).not.toContain("ann");
  stop();
});
