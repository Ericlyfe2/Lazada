import { FAKE_AUTH_URL } from "../../../scripts/fake-neon-auth.mjs";

/** Creates an account in the fake Neon Auth and returns its access token. */
export async function signUp(email: string): Promise<string> {
  const res = await fetch(`${FAKE_AUTH_URL}/sign-up/email`, { method: "POST", body: JSON.stringify({ email, password: "Test12345!", name: "Test" }) });
  const cookie = res.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${FAKE_AUTH_URL}/token`, { headers: { cookie } })).json()) as { token: string };
  return token;
}
