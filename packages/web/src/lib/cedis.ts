import { minorToDecimalString } from "@lazaada/shared";

/** A cedi amount held in pesewas, as "GH₵ 1,234.50". */
export function cedis(minor: number): string {
  const [whole = "0", part = "00"] = minorToDecimalString(BigInt(Math.abs(minor)), 2).split(".");
  return `${minor < 0 ? "−" : ""}GH₵ ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${part}`;
}
