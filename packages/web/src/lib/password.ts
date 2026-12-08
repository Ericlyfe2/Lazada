/** Password policy shared by the sign-up and reset forms. */
export const PASSWORD_MIN_LENGTH = 10;

const COMMON = new Set([
  "password", "password1", "password123", "12345678", "123456789", "1234567890",
  "qwertyuiop", "letmein123", "welcome123", "admin12345", "iloveyou1", "lazaada123",
]);

export interface PasswordChecks {
  length: boolean;
  lower: boolean;
  upper: boolean;
  digit: boolean;
  symbol: boolean;
}

export function passwordChecks(value: string): PasswordChecks {
  return {
    length: value.length >= PASSWORD_MIN_LENGTH,
    lower: /[a-z]/.test(value),
    upper: /[A-Z]/.test(value),
    digit: /[0-9]/.test(value),
    symbol: /[^A-Za-z0-9]/.test(value),
  };
}

export interface PasswordStrength {
  score: 0 | 1 | 2 | 3 | 4;
  label: "Too short" | "Weak" | "Fair" | "Strong" | "Excellent";
  checks: PasswordChecks;
}

export function passwordStrength(value: string): PasswordStrength {
  const checks = passwordChecks(value);
  if (value.length < PASSWORD_MIN_LENGTH) {
    return { score: value.length === 0 ? 0 : 1, label: "Too short", checks };
  }
  let score = 1;
  if (checks.lower && checks.upper) score += 1;
  if (checks.digit) score += 1;
  if (checks.symbol || value.length >= 14) score += 1;
  if (COMMON.has(value.toLowerCase())) score = 1;
  const clamped = Math.min(4, Math.max(0, score)) as 0 | 1 | 2 | 3 | 4;
  const label = (["Too short", "Weak", "Fair", "Strong", "Excellent"] as const)[clamped];
  return { score: clamped, label, checks };
}

/** Returns a user-facing problem, or null when the password is acceptable. */
export function passwordProblem(value: string, confirm?: string): string | null {
  if (value.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (COMMON.has(value.toLowerCase())) return "That password is too common. Choose something unique.";
  const c = passwordChecks(value);
  if (!c.lower || !c.upper) return "Include both upper and lower case letters.";
  if (!c.digit) return "Include at least one number.";
  if (confirm !== undefined && value !== confirm) return "Passwords do not match.";
  return null;
}
