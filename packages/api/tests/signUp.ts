import { FAKE_AUTH_URL } from "../../../scripts/fake-neon-auth.mjs";

/**
 * A valid, unique US number for a test run. `stamp` is 7 digits; `slot` (0-9) gives each number in a file its own
 * area code. Area code and exchange both start with 2, as North American numbers must. Returns the stored form, +1AAAEEELLLL.
 */
export function usPhone(stamp: string, slot: number): string {
  const d = stamp.padEnd(7, "0");
  return `+1` + `2${slot}${d[0]}` + `2${d[1]}${d[2]}` + d.slice(3, 7);
}
/** The same number typed the way a shopper would: (AAA) EEE-LLLL. */
export const usLocal = (key: string): string => `(${key.slice(2, 5)}) ${key.slice(5, 8)}-${key.slice(8)}`;

/** Creates an account in the fake Neon Auth and returns its access token. */
export async function signUp(email: string): Promise<string> {
  const res = await fetch(`${FAKE_AUTH_URL}/sign-up/email`, { method: "POST", body: JSON.stringify({ email, password: "Test12345!", name: "Test" }) });
  const cookie = res.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${FAKE_AUTH_URL}/token`, { headers: { cookie } })).json()) as { token: string };
  return token;
}
