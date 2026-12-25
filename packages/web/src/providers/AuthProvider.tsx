import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { looksLikeEmail, normalizePhone, type MePayload } from "@lazaada/shared";
import { api, ApiError, setSignedIn } from "../lib/api";
import { authClient, authToken } from "../lib/auth";
import { splitName } from "../lib/authFlow";
import { forgetPrivateData } from "../lib/privateCache";
import { clearGuestViews } from "../lib/guestViews";
import { PASSWORD_MIN_LENGTH } from "../lib/password";

export interface RegisterInput {
  firstName: string;
  lastName: string;
  /** Optional: with no email the account is made with the mobile number alone. */
  email?: string | undefined;
  /** Required, and always starts with + or 0 (see normalizePhone). */
  phone: string;
  password: string;
}

export interface RegisterResult {
  needsVerification: boolean;
  email: string; // empty for an account made with a mobile number alone
  user?: MePayload;
}

/** Thrown when a correct password belongs to an address that has not been verified yet. */
export class NeedsVerificationError extends Error {
  constructor(public readonly email: string) {
    super("Verify your email before signing in.");
    this.name = "NeedsVerificationError";
  }
}

type SdkError = { code?: string; message?: string; status?: number };
type SdkResult<T = unknown> = { data?: T | null; error?: SdkError | null };

interface AuthSdk {
  signIn: {
    email(input: { email: string; password: string; rememberMe?: boolean }): Promise<SdkResult<{ token?: string | null }>>;
    social(input: { provider: string; callbackURL: string }): Promise<SdkResult<{ url?: string; redirect?: boolean }>>;
  };
  signUp: {
    email(input: { email: string; password: string; name: string }): Promise<SdkResult<{ token?: string | null }>>;
  };
  emailOtp: {
    sendVerificationOtp(input: { email: string; type: "email-verification" }): Promise<SdkResult>;
    verifyEmail(input: { email: string; otp: string }): Promise<SdkResult<{ token?: string | null }>>;
    requestPasswordReset(input: { email: string }): Promise<SdkResult>;
    resetPassword(input: { email: string; otp: string; password: string }): Promise<SdkResult>;
  };
  getSession(): Promise<SdkResult<{ user?: { name?: string | null } }>>;
  signOut(input: { fetchOptions: { keepalive: boolean } }): Promise<SdkResult | null | undefined>;
  updateUser(input: { name: string }): Promise<SdkResult>;
}

const PENDING_EMAIL = "lazaada.pendingVerificationEmail";
const PENDING_PHONE = "lazaada.pendingVerificationPhone";

const sdk = async (): Promise<AuthSdk> => (await authClient()) as unknown as AuthSdk;

/** Rejects when there is a Neon Auth session and it could not be ended. Someone who signed in by mobile number has none. */
async function endAuthSession(): Promise<void> {
  const token = authToken().catch(() => null); // asked first: signing out forgets it
  const result = await sdk().then((a) => a.signOut({ fetchOptions: { keepalive: true } })).catch((e: unknown) => ({ error: e as SdkError }));
  const refused = (result?.error?.status ?? 500) < 500; // the session was already over
  if (result?.error && !refused && (await token)) throw new Error("The sign-in service did not end the session");
}

function authMessage(err: unknown, fallback: string): string {
  if (!err) return fallback;
  const raw = err as { code?: string; message?: string };
  const text = `${raw.code ?? ""} ${raw.message ?? ""}`.toLowerCase();
  if (text.includes("already exists") || text.includes("user_already")) return "An account with that email already exists.";
  if (text.includes("invalid email or password") || text.includes("invalid_credentials")) return "Email or password is incorrect.";
  if (text.includes("not verified") || text.includes("email_not_verified")) return "Verify your email before signing in.";
  if (text.includes("user_not_found")) return "That code is invalid or has expired.";
  if (text.includes("otp") || text.includes("invalid code")) return "That code is invalid or has expired.";
  if (text.includes("too many") || text.includes("rate")) return "Too many attempts. Wait a moment and try again.";
  return raw.message || fallback;
}

/** Runs an SDK call and turns thrown AuthApiErrors into messages safe to show. */
async function attempt<T>(fn: () => Promise<SdkResult<T>>, fallback: string): Promise<T | undefined> {
  try {
    const { data, error } = await fn();
    if (error) throw error;
    return data ?? undefined;
  } catch (err) {
    throw new Error(authMessage(err, fallback));
  }
}

interface AuthState {
  user: MePayload | null;
  ready: boolean;
  /** `identifier` is an email address or a mobile number. */
  login: (identifier: string, password: string, rememberMe?: boolean) => Promise<MePayload>;
  register: (input: RegisterInput) => Promise<RegisterResult>;
  verifyEmail: (email: string, otp: string) => Promise<MePayload>;
  resendVerification: (email: string) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<void>;
  resetPassword: (email: string, otp: string, password: string) => Promise<void>;
  social: (provider: "google" | "facebook", next?: string | null) => Promise<void>;
  completeSignIn: () => Promise<MePayload>;
  saveProfile: (input: { firstName: string; lastName: string; phone?: string }) => Promise<MePayload>;
  /** Rejects, with the person still signed in, when the shop cannot be reached. */
  logout: () => Promise<void>;
  setUser: (u: MePayload) => void;
}
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [user, setUser] = useState<MePayload | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (localStorage.getItem("hasSession") !== "1") {
        if (alive) setReady(true);
        return;
      }
      setSignedIn(true);
      try {
        const me = await api<MePayload>("/me");
        if (alive) setUser(me);
      } catch (err) {
        // Only "you are not signed in" ends the session. A busy server (429), an outage or a dropped
        // connection must not: the next load tries again instead of making the person sign in afresh.
        if (err instanceof ApiError && err.status === 401) {
          setSignedIn(false); // session ended: browse as a guest
          localStorage.removeItem("hasSession");
        }
      }
      if (alive) setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  // An API call answered 401 mid-session (expired token or cleared cookie): drop the user so
  // RequireAuth redirects to sign-in instead of leaving a half-signed-in shell.
  useEffect(() => {
    const onExpired = () => {
      flushSync(() => { setUser(null); setReady(true); });
      void forgetPrivateData(qc);
    };
    // Someone signed in or out in another tab. This tab still holds the last person's name, lists and sign-in token, so it
    // starts again instead of showing one account under the other's name.
    const onOtherTab = (e: StorageEvent) => { if (e.key === "hasSession") window.location.reload(); };
    window.addEventListener("lazaada:session-expired", onExpired);
    window.addEventListener("storage", onOtherTab);
    return () => {
      window.removeEventListener("lazaada:session-expired", onExpired);
      window.removeEventListener("storage", onOtherTab);
    };
  }, [qc]);

  /** Exchanges the Neon session for a shop profile; called after every successful sign-in path. */
  const bootstrap = useCallback(async (): Promise<MePayload> => {
    setSignedIn(true);
    try {
      const me = await api<MePayload>("/auth/session", { method: "POST" });
      localStorage.setItem("hasSession", "1");
      flushSync(() => setUser(me));
      clearGuestViews();
      await forgetPrivateData(qc);
      await qc.invalidateQueries({ queryKey: ["home"] }); // its Flash Sale is chosen per visitor
      return me;
    } catch (err) {
      setSignedIn(false);
      localStorage.removeItem("hasSession");
      throw err;
    }
  }, [qc]);

  /** Neon stores a single display name; mirror it into first/last for Google sign-ups. */
  const fillProviderName = useCallback(async (me: MePayload): Promise<MePayload> => {
    if (me.firstName) return me;
    const { data } = await (await sdk()).getSession().catch(() => ({ data: null }));
    const parts = splitName(data?.user?.name);
    if (!parts.firstName) return me;
    try {
      const saved = await api<MePayload>("/auth/profile", {
        method: "PATCH",
        body: { firstName: parts.firstName, lastName: parts.lastName || parts.firstName, phone: "" },
      });
      setUser(saved);
      return saved;
    } catch {
      return me;
    }
  }, []);

  const saveProfile = useCallback(async (input: { firstName: string; lastName: string; phone?: string }): Promise<MePayload> => {
    const saved = await api<MePayload>("/auth/profile", {
      method: "PATCH",
      body: { firstName: input.firstName, lastName: input.lastName, phone: input.phone ?? "" },
    });
    setUser(saved);
    // Keep the provider's display name in step; a failure here must not undo the saved profile.
    await (await sdk()).updateUser({ name: `${input.firstName} ${input.lastName}`.trim() }).catch(() => undefined);
    return saved;
  }, []);

  const login = useCallback(
    async (identifier: string, password: string, rememberMe = false): Promise<MePayload> => {
      if (!looksLikeEmail(identifier)) {
        const phone = normalizePhone(identifier);
        if (!phone.ok) throw new Error(phone.message);
        // the shop checks the number and password itself and sets the sign-in cookie
        await api("/auth/login/phone", { method: "POST", body: { phone: phone.key, password } });
        return bootstrap();
      }
      const email = identifier.trim();
      try {
        const { error } = await (await sdk()).signIn.email({ email, password, rememberMe });
        if (error) throw error;
      } catch (err) {
        const raw = err as { code?: string; message?: string };
        // The live project says "Email verification required", not "not verified".
        if (/not.?verified|not.?confirmed|verification.?required/i.test(`${raw.code ?? ""} ${raw.message ?? ""}`)) {
          throw new NeedsVerificationError(email);
        }
        throw new Error(authMessage(err, "Sign-in failed."));
      }
      return bootstrap();
    },
    [bootstrap],
  );

  const register = useCallback(
    async (input: RegisterInput): Promise<RegisterResult> => {
      if (input.password.length < PASSWORD_MIN_LENGTH) throw new Error(`Use at least ${PASSWORD_MIN_LENGTH} characters.`);
      const phone = normalizePhone(input.phone);
      if (!phone.ok) throw new Error(phone.message);
      const email = (input.email ?? "").trim().toLowerCase();
      if (!email) {
        await api("/auth/signup/phone", { method: "POST", body: { firstName: input.firstName.trim(), lastName: input.lastName.trim(), phone: phone.key, password: input.password } });
        const user = await bootstrap();
        return { needsVerification: false, email: "", user };
      }
      await api("/auth/phone/check", { method: "POST", body: { phone: phone.key } }); // refuses a number that is taken, before any email account exists
      const data = await attempt(
        () =>
          sdk().then((s) =>
            s.signUp.email({
              email,
              password: input.password,
              name: `${input.firstName.trim()} ${input.lastName.trim()}`.trim(),
            }),
          ),
        "Could not create your account.",
      );

      if (!data?.token) {
        // Verification is required: Neon has emailed a code, but has not opened a session.
        localStorage.setItem(PENDING_EMAIL, email);
        localStorage.setItem(PENDING_PHONE, phone.key); // saved once the email is verified and there is a session
        return { needsVerification: true, email };
      }

      const me = await bootstrap();
      const saved = await saveProfile({ firstName: input.firstName.trim(), lastName: input.lastName.trim(), phone: phone.key }).catch(() => me);
      localStorage.removeItem(PENDING_EMAIL);
      localStorage.removeItem(PENDING_PHONE);
      return { needsVerification: false, email, user: saved };
    },
    [bootstrap, saveProfile],
  );

  const verifyEmail = useCallback(
    async (email: string, otp: string): Promise<MePayload> => {
      await attempt(
        () => sdk().then((s) => s.emailOtp.verifyEmail({ email: email.trim().toLowerCase(), otp: otp.trim() })),
        "That code is invalid or has expired.",
      );
      const me = await fillProviderName(await bootstrap());
      localStorage.removeItem(PENDING_EMAIL);
      const phone = localStorage.getItem(PENDING_PHONE);
      localStorage.removeItem(PENDING_PHONE);
      if (phone && !me.phone && me.firstName) return saveProfile({ firstName: me.firstName, lastName: me.lastName ?? me.firstName, phone }).catch(() => me);
      return me;
    },
    [bootstrap, fillProviderName, saveProfile],
  );

  const resendVerification = useCallback(async (email: string): Promise<void> => {
    await attempt(
      () => sdk().then((s) => s.emailOtp.sendVerificationOtp({ email: email.trim().toLowerCase(), type: "email-verification" })),
      "Could not send a new code.",
    );
  }, []);

  const requestPasswordReset = useCallback(async (email: string): Promise<void> => {
    await attempt(
      () => sdk().then((s) => s.emailOtp.requestPasswordReset({ email: email.trim().toLowerCase() })),
      "Could not send a reset code.",
    );
  }, []);

  const resetPassword = useCallback(async (email: string, otp: string, password: string): Promise<void> => {
    await attempt(
      () => sdk().then((s) => s.emailOtp.resetPassword({ email: email.trim().toLowerCase(), otp: otp.trim(), password })),
      "Could not reset your password.",
    );
  }, []);

  const social = useCallback(async (provider: "google" | "facebook", next?: string | null): Promise<void> => {
    const label = provider === "google" ? "Google" : "Facebook";
    const suffix = next ? `?next=${encodeURIComponent(next)}` : "";
    if (provider === "facebook") {
      // Facebook runs through our API, which sets an httpOnly session cookie and redirects back.
      const { url } = await api<{ url: string }>("/auth/facebook/start", { method: "POST", body: { next } });
      window.location.assign(url);
      return;
    }
    await attempt(
      () =>
        sdk().then((s) =>
          s.signIn.social({
            provider,
            callbackURL: `${window.location.origin}/auth/callback${suffix}`,
          }),
        ),
      `Could not start ${label} sign-in.`,
    );
  }, []);

  const completeSignIn = useCallback(async (): Promise<MePayload> => fillProviderName(await bootstrap()), [bootstrap, fillProviderName]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      ready,
      setUser,
      login,
      register,
      verifyEmail,
      resendVerification,
      requestPasswordReset,
      resetPassword,
      social,
      completeSignIn,
      saveProfile,
      logout: async () => {
        // The shop's own session (mobile number and Facebook sign-ins) and Neon Auth's (email and Google). Both are sent at once
        // and outlive the page, so closing the tab right after the click still signs out. If either stays open the person must
        // not be told that it is closed. The shop's needs only its cookie: a sign-in token that ran out would be refused.
        const ended = await Promise.allSettled([api("/auth/logout", { method: "POST", keepalive: true, noToken: true }), endAuthSession()]);
        const failed = ended.find((r) => r.status === "rejected");
        if (failed) throw failed.reason;
        setSignedIn(false);
        localStorage.removeItem("hasSession");
        // Render signed-out first, so queries that need a sign-in are switched off before the rest is fetched again
        // (otherwise they fetch once more with no session and log a 401).
        flushSync(() => setUser(null));
        await forgetPrivateData(qc);
        await qc.invalidateQueries({ queryKey: ["home"] });
      },
    }),
    [
      user, ready, login, register, verifyEmail, resendVerification, requestPasswordReset,
      resetPassword, social, completeSignIn, saveProfile, qc,
    ],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}

export { PENDING_EMAIL };
