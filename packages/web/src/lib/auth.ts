const url = import.meta.env["VITE_NEON_AUTH_URL"] as string | undefined;

const load = async (authUrl: string) => (await import("@neon/auth")).createAuthClient(authUrl);
let client: ReturnType<typeof load> | undefined;

/** Loaded on demand so guests do not download the auth SDK with the home page. */
export function authClient(): ReturnType<typeof load> {
  if (!url) return Promise.reject(new Error("Sign-in is not configured."));
  return (client ??= load(url));
}

/** The JWT for our API, or null when signed out. The SDK caches it until shortly before it expires. */
export async function authToken(): Promise<string | null> {
  // The SDK puts the JWT in session.token. (Its token() call returns the cached session, with no token field.)
  const { data } = await (await authClient()).getSession();
  return (data as { session?: { token?: string } } | null)?.session?.token ?? null;
}
