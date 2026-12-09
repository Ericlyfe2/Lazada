/**
 * Exact money handling for supplier data. Supplier prices arrive as text or JSON numbers in many currencies; they
 * are converted to integer minor units (1/100) from the text itself, never through a floating-point multiply.
 */
export const SUPPORTED_SUPPLIER_CURRENCIES = ["GHS", "USD", "EUR", "GBP", "CNY"] as const;
export type SupplierCurrency = (typeof SUPPORTED_SUPPLIER_CURRENCIES)[number];
export const isSupplierCurrency = (c: string): c is SupplierCurrency => (SUPPORTED_SUPPLIER_CURRENCIES as readonly string[]).includes(c);

/** "12.5" -> 1250n. Rounds half up past two decimals. Refuses signs, exponents, thousands separators and junk. */
export function decimalToMinor(input: string | number): bigint | null {
  const text = typeof input === "number" ? (Number.isFinite(input) ? input.toString() : "") : input.trim();
  if (/e/i.test(text)) return null; // 1e21 prints as an exponent; a price that large is not real
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(text);
  if (!m) return null;
  const frac = (m[2] ?? "").padEnd(3, "0");
  let minor = BigInt(m[1] ?? "0") * 100n + BigInt(frac.slice(0, 2));
  if (frac.charCodeAt(2) >= 53) minor += 1n; // third decimal 5-9 rounds up
  return minor;
}

export function minorToDecimal(minor: bigint): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  return `${neg ? "-" : ""}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

export const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
