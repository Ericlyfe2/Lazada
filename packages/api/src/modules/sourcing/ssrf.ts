import { promises as dns } from "node:dns";
import net from "node:net";
import { AppError } from "../../lib/errors.js";

/**
 * Outbound requests to supplier-supplied URLs (feeds, images, endpoints) are an SSRF risk: a hostile feed could point
 * at the cloud metadata service or an internal address. Every such request goes through `assertPublicUrl`, which
 * accepts https only, refuses credentials in the URL and refuses any host that resolves to a private, loopback,
 * link-local or otherwise non-public address. Redirects are not followed automatically; each hop is re-checked.
 */
export function isPublicIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a = 0, b = 0] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
    if (a === 169 && b === 254) return false; // link-local, includes the cloud metadata address
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === "::" || v === "::1") return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped?.[1]) return isPublicIp(mapped[1]);
    if (/^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith("ff")) return false;
    return true;
  }
  return false;
}

export type Resolver = (host: string) => Promise<string[]>;
const defaultResolver: Resolver = async (host) => (await dns.lookup(host, { all: true })).map((a) => a.address);

export async function assertPublicUrl(raw: string, resolve: Resolver = defaultResolver): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError(400, "URL_INVALID", "Not a valid URL");
  }
  if (url.protocol !== "https:") throw new AppError(400, "URL_NOT_HTTPS", "Only https URLs are allowed");
  if (url.username || url.password) throw new AppError(400, "URL_HAS_CREDENTIALS", "URLs must not contain a user name or password");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (addrs.length === 0) throw new AppError(400, "URL_UNRESOLVABLE", "The host does not resolve");
  if (!addrs.every(isPublicIp)) throw new AppError(400, "URL_NOT_PUBLIC", "The URL points at a private or internal address");
  return url;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  method?: string;
  body?: string;
  resolve?: Resolver | undefined;
  fetchImpl?: typeof fetch | undefined;
  maxRedirects?: number;
}

/** GET/POST to a public https URL with a timeout, a size cap and re-validated redirects. Returns bytes and metadata. */
export async function safeFetch(raw: string, o: SafeFetchOptions = {}): Promise<{ status: number; headers: Headers; body: Buffer; url: string }> {
  const doFetch = o.fetchImpl ?? fetch;
  const max = o.maxBytes ?? 5 * 1024 * 1024;
  let current = raw;
  for (let hop = 0; hop <= (o.maxRedirects ?? 3); hop += 1) {
    const url = await assertPublicUrl(current, o.resolve);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 15_000);
    try {
      const init: RequestInit = { method: o.method ?? "GET", redirect: "manual", signal: ctl.signal };
      if (o.headers) init.headers = o.headers;
      if (o.body !== undefined) init.body = o.body;
      const res = await doFetch(url, init);
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = new URL(res.headers.get("location") ?? "", url).toString();
        continue;
      }
      const len = Number(res.headers.get("content-length") ?? "0");
      if (len > max) throw new AppError(413, "RESPONSE_TOO_LARGE", "The response is larger than allowed");
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > max) throw new AppError(413, "RESPONSE_TOO_LARGE", "The response is larger than allowed");
      return { status: res.status, headers: res.headers, body: buf, url: url.toString() };
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError(502, ctl.signal.aborted ? "SUPPLIER_TIMEOUT" : "SUPPLIER_UNREACHABLE", ctl.signal.aborted ? "The supplier did not answer in time" : "The supplier could not be reached");
    } finally {
      clearTimeout(timer);
    }
  }
  throw new AppError(502, "TOO_MANY_REDIRECTS", "Too many redirects");
}
