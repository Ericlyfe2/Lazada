import { useId, useState, type InputHTMLAttributes } from "react";
import { passwordChecks, passwordStrength } from "../../lib/password";

interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | null | undefined;
  hint?: string | undefined;
  showStrength?: boolean | undefined;
}

const inputBase =
  "mt-1 w-full rounded-xl border bg-surface px-3.5 py-3 pr-12 t-body text-ink-900 shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition placeholder:text-ink-400 focus:outline-none focus:ring-4 disabled:bg-surface-alt";

const BARS = ["bg-mall", "bg-mall", "bg-accent-orange", "bg-accent-yellow", "bg-accent-green"];

export function PasswordField({ label, value, onChange, error, hint, showStrength, id, className, ...rest }: PasswordFieldProps) {
  const auto = useId();
  const inputId = id ?? auto;
  const [visible, setVisible] = useState(false);
  const strength = passwordStrength(value);
  const checks = passwordChecks(value);
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;

  return (
    <div>
      <label htmlFor={inputId} className="t-meta font-semibold text-ink-600">
        {label}
      </label>
      <div className="relative">
        <input
          {...rest}
          id={inputId}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`${inputBase} ${error ? "border-mall/60 focus:border-mall focus:ring-mall/10" : "border-hairline focus:border-pink focus:ring-pink/10"} ${className ?? ""}`}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          className="absolute right-1 top-1 flex h-10 w-10 items-center justify-center rounded-lg text-ink-400 transition hover:bg-surface-alt hover:text-ink-600 focus-visible:outline-none"
        >
          {visible ? (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
              <line x1="1" y1="1" x2="23" y2="23" />
            </svg>
          ) : (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          )}
        </button>
      </div>

      {showStrength && value ? (
        <div className="mt-2" data-testid="password-strength">
          <div className="flex items-center gap-1" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <span key={i} className={`h-1.5 flex-1 rounded-full ${i < strength.score ? BARS[strength.score] : "bg-hairline"}`} />
            ))}
          </div>
          <p className={`mt-1 t-meta ${strength.score >= 3 ? "text-accent-green" : "text-ink-600"}`}>
            Password strength: <span className="font-semibold">{strength.label}</span>
            <span className="sr-only">
              {" "}
              ({Object.entries(checks).filter(([, ok]) => ok).length} of 5 checks passed)
            </span>
          </p>
        </div>
      ) : null}

      {error ? (
        <p id={`${inputId}-error`} role="alert" className="mt-1 t-meta text-mall">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="mt-1 t-meta text-ink-400">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
