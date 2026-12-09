/**
 * One CSV cell. Quotes are doubled, and a value a spreadsheet would run as a formula (it starts with = + - @ or a
 * control character) gets a leading apostrophe so opening the export can never execute anything.
 */
export function csvCell(value: string | number | bigint | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvLine(cells: (string | number | bigint | boolean | null | undefined)[]): string {
  return cells.map(csvCell).join(",");
}

/** `kofi.mensah@example.com` -> `ko***@example.com`. Exports never carry a full customer address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`;
}
