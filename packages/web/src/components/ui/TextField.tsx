import { useId, type InputHTMLAttributes } from "react";

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string | null | undefined;
  hint?: string | undefined;
}

const base =
  "mt-1 w-full rounded-xl border bg-surface px-3.5 py-3 t-body text-ink-900 shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition placeholder:text-ink-400 focus:outline-none focus:ring-4 disabled:bg-surface-alt disabled:text-ink-400";

export function TextField({ label, error, hint, id, className, ...rest }: TextFieldProps) {
  const auto = useId();
  const inputId = id ?? auto;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
  return (
    <div className="block">
      <label htmlFor={inputId} className="t-meta font-semibold text-ink-600">
        {label}
      </label>
      <input
        {...rest}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={`${base} ${error ? "border-mall/60 focus:border-mall focus:ring-mall/10" : "border-hairline focus:border-pink focus:ring-pink/10"} ${className ?? ""}`}
      />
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
