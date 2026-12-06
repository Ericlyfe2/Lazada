import { useEffect, useState } from "react";

/** Ticks toward a server-sent endsAt, offset by (serverNow - clientNow) so a wrong device clock cannot skew it. */
export function CountdownTimer({ endsAt, serverNow, onEnd }: { endsAt: string; serverNow: string; onEnd?: () => void }) {
  const [offset] = useState(() => new Date(serverNow).getTime() - Date.now());
  const [left, setLeft] = useState(() => Math.max(0, new Date(endsAt).getTime() - (Date.now() + offset)));
  useEffect(() => {
    const end = new Date(endsAt).getTime();
    let fired = false;
    const tick = () => {
      const remaining = Math.max(0, end - (Date.now() + offset));
      setLeft(remaining);
      if (remaining === 0 && !fired) {
        fired = true;
        onEnd?.();
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [endsAt, offset, onEnd]);
  const s = Math.floor(left / 1000);
  const parts = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0"));
  return (
    <span className="inline-flex items-center gap-0.5" role="timer" aria-label={`Ends in ${parts[0]} hours ${parts[1]} minutes ${parts[2]} seconds`}>
      {parts.map((p, i) => (
        <span key={i} className="flex items-center gap-0.5">
          <span className="t-meta rounded-badge bg-ink-900 px-1 py-0.5 font-semibold text-white tabular-nums">{p}</span>
          {i < 2 ? <span className="t-meta font-bold text-accent-orange">:</span> : null}
        </span>
      ))}
    </span>
  );
}
