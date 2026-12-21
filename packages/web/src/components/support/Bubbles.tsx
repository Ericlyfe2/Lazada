/** The message list shared by the customer chat and the admin workspace. */
import { useEffect, useRef, useState } from "react";
import type { SupportMessageDto } from "@lazaada/shared";
import { apiBlob } from "../../lib/api";
import type { Pending } from "./useThread";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const when = (iso: string) => {
  const d = new Date(iso);
  return new Date().toDateString() === d.toDateString() ? time.format(d) : `${day.format(d)}, ${time.format(d)}`;
};
const STATE: Record<string, string> = { sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not delivered" };

/** Attachments need the person's sign-in, which an <img src> cannot send, so they are fetched and shown from memory. */
function Attachment({ base, a }: { base: string; a: NonNullable<SupportMessageDto["attachment"]> }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const image = a.contentType.startsWith("image/");
  useEffect(() => {
    if (!image) return;
    let made: string | null = null;
    apiBlob(`${base}/attachments/${a.id}`).then((b) => setUrl((made = URL.createObjectURL(b))), () => setFailed(true));
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [a.id, base, image]);
  const open = async () => {
    try {
      const b = await apiBlob(`${base}/attachments/${a.id}`);
      const link = URL.createObjectURL(b);
      const el = document.createElement("a");
      el.href = link;
      el.download = a.name;
      el.click();
      setTimeout(() => URL.revokeObjectURL(link), 10_000);
    } catch { setFailed(true); }
  };
  if (image && url) return <img src={url} alt={a.name} className="mt-1 max-h-60 rounded-lg object-contain" />;
  return (
    <button type="button" onClick={() => void open()} className="mt-1 block max-w-full truncate rounded-lg border border-current/20 px-2 py-1 text-left text-xs underline">
      {failed ? `Could not open ${a.name}` : `${a.name} (${Math.ceil(a.size / 1024)} KB)`}
    </button>
  );
}

export function Bubbles({ base, messages, pending, side, otherTyping, onRetry, onDismiss, onRetryWhatsApp }: {
  base: string; messages: SupportMessageDto[]; pending: Pending[]; side: "customer" | "staff"; otherTyping: boolean;
  onRetry: (p: Pending) => void; onDismiss: (clientId: string) => void; onRetryWhatsApp?: (id: string) => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  const count = messages.length + pending.length;
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [count, otherTyping]);
  return (
    <div className="space-y-2" aria-live="polite" aria-relevant="additions">
      {messages.map((m) => {
        if (m.kind === "SYSTEM") return <p key={m.id} className="text-center text-xs text-ink-600">{m.body} · {when(m.at)}</p>;
        const mine = side === "staff" ? m.fromStaff : !m.fromStaff && m.kind === "MESSAGE";
        const note = m.kind === "NOTE";
        const auto = m.kind === "AUTO";
        return (
          <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`} data-testid={`msg-${m.kind.toLowerCase()}`}>
            <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm ${note ? "border border-dashed border-amber-400 bg-amber-50 text-amber-950" : auto ? "border border-hairline bg-surface-alt text-ink-900" : mine ? "bg-pink text-white" : "bg-surface text-ink-900 ring-1 ring-hairline"}`}>
              <p className={`mb-0.5 text-[11px] font-semibold ${mine && !note ? "text-white/80" : "text-ink-600"}`}>
                {note ? "Internal note (customers never see this)" : m.author}
              </p>
              <p className="whitespace-pre-wrap break-words">{m.body}</p>
              {m.attachment ? <Attachment base={base} a={m.attachment} /> : null}
              <p className={`mt-0.5 text-right text-[11px] ${mine && !note ? "text-white/80" : "text-ink-600"}`}>
                {when(m.at)}{m.state ? <> · <span data-testid="msg-state">{STATE[m.state]}</span></> : null}
              </p>
              {m.error ? (
                <p className="mt-1 rounded bg-white/90 px-2 py-1 text-xs text-red-800">
                  {m.error}
                  {m.state === "failed" && onRetryWhatsApp ? <button type="button" className="ml-2 underline" onClick={() => onRetryWhatsApp(m.id)}>Send again</button> : null}
                </p>
              ) : null}
            </div>
          </div>
        );
      })}
      {pending.map((p) => (
        <div key={p.clientId} className="flex justify-end">
          <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${p.failed ? "bg-red-50 text-red-900 ring-1 ring-red-200" : "bg-pink/60 text-white"}`}>
            <p className="whitespace-pre-wrap break-words">{p.body}</p>
            <p className="mt-0.5 text-right text-[11px]" role={p.failed ? "alert" : undefined}>
              {p.failed ? <>Not sent: {p.failed} {p.path !== "upload" ? <button type="button" className="ml-1 font-semibold underline" onClick={() => onRetry(p)}>Retry</button> : null} <button type="button" className="ml-1 underline" onClick={() => onDismiss(p.clientId)}>Remove</button></> : "Sending…"}
            </p>
          </div>
        </div>
      ))}
      {otherTyping ? <p className="text-xs italic text-ink-600" data-testid="typing">{side === "staff" ? "The customer is typing…" : "Support is typing…"}</p> : null}
      <div ref={end} />
    </div>
  );
}
