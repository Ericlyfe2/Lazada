/** The three ways to reach support, the call-from-browser panel, and alert settings. */
import { useEffect, useRef, useState } from "react";
import type { SupportConfigDto } from "@lazaada/shared";
import { api } from "../../lib/api";
import { disablePush, enablePush, pushState, type PushState } from "../../lib/push";
import { playChime, setSoundPrefs, soundPrefs } from "../../lib/sound";
import { useAuth } from "../../providers/AuthProvider";
import { Icon } from "../ui/Icon";

const tile = "flex items-center gap-3 rounded-card border border-hairline bg-surface p-3 text-left transition-colors hover:border-pink/50 hover:bg-pink-soft";

export function ContactOptions({ cfg, onChat }: { cfg: SupportConfigDto | undefined; onChat: () => void }) {
  const { user } = useAuth();
  const [calling, setCalling] = useState(false);
  return (
    <div className="space-y-2">
      <p className="t-body text-ink-600" data-testid="support-intro">
        Need help with something? Our support team is here to assist you. Choose your preferred way to contact us.
      </p>
      {cfg?.availability.open === false ? <p className="rounded-card bg-amber-50 px-3 py-2 t-meta text-amber-900" data-testid="support-away">{cfg.availability.message}</p> : null}
      <div className="grid gap-2 sm:grid-cols-3">
        <button type="button" onClick={onChat} className={tile} data-testid="option-chat">
          <span className="rounded-full bg-pink p-2 text-white"><Icon name="chat" size={20} /></span>
          <span><span className="block t-body font-semibold">Chat with us</span><span className="block t-meta text-ink-600">Live chat on Lazaada</span></span>
        </button>
        <a href={cfg?.whatsappUrl ?? "https://wa.me/15715041126"} target="_blank" rel="noopener noreferrer" className={tile} data-testid="option-whatsapp">
          <span className="rounded-full bg-green-600 p-2 text-white"><Icon name="whatsapp" size={20} /></span>
          <span><span className="block t-body font-semibold">WhatsApp support</span><span className="block t-meta text-ink-600">Opens WhatsApp</span></span>
        </a>
        <a href={cfg?.telUrl ?? "tel:+15715041126"} className={tile} data-testid="option-call">
          <span className="rounded-full bg-ink-900 p-2 text-white"><Icon name="phone" size={20} /></span>
          <span><span className="block t-body font-semibold">Call customer support</span><span className="block t-meta text-ink-600">{cfg?.phoneDisplay ?? "+1 (571) 504-1126"}</span></span>
        </a>
      </div>
      {cfg?.voice ? (
        user ? (
          calling ? <CallPanel onClose={() => setCalling(false)} /> : (
            <button type="button" onClick={() => setCalling(true)} className="flex items-center gap-2 rounded-pill border border-hairline px-4 py-2 t-body font-semibold" data-testid="call-from-browser">
              <Icon name="headset" size={18} />Call from this browser
            </button>
          )
        ) : <p className="t-meta text-ink-600">Sign in to call support from this browser, or use the phone number above.</p>
      ) : null}
    </div>
  );
}

type CallState = "idle" | "mic" | "connecting" | "ringing" | "connected" | "ended" | "failed";
interface VoiceCall { mute(m: boolean): void; isMuted(): boolean; disconnect(): void; on(e: string, f: (...a: unknown[]) => void): void }

/** A call to the support line through the voice provider. Only offered when the server says it is set up. */
function CallPanel({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<CallState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const call = useRef<VoiceCall | null>(null);
  const ended = useRef(false);
  const device = useRef<{ destroy(): void } | null>(null);

  useEffect(() => {
    if (state !== "connected") return;
    const t = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [state]);
  useEffect(() => () => { call.current?.disconnect(); device.current?.destroy(); }, []);

  const start = async () => {
    setError(null); setSeconds(0);
    try {
      setState("mic");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
    } catch {
      setState("failed");
      setError("Microphone access was refused. Allow the microphone for this site in your browser settings, or call from your phone.");
      return;
    }
    try {
      setState("connecting");
      const { token } = await api<{ token: string }>("/support/voice/token", { method: "POST" });
      const { Device } = await import("@twilio/voice-sdk");
      // ringing state + answerOnBridge on our side: "Connected" and the timer start only when support picks up
      const d = new Device(token, { logLevel: "error", enableRingingState: true } as ConstructorParameters<typeof Device>[1]);
      device.current = d;
      const c = (await d.connect()) as unknown as VoiceCall;
      call.current = c;
      c.on("ringing", () => setState("ringing"));
      let answered = false;
      ended.current = false;
      c.on("accept", () => { answered = true; setState("connected"); });
      c.on("disconnect", () => {
        if (answered || ended.current) setState("ended");
        else { setState("failed"); setError("No one answered. Please try again later, or call from your phone."); }
      });
      c.on("cancel", () => setState("ended"));
      c.on("reject", () => { setState("failed"); setError("The call was not answered."); });
      c.on("error", () => { setState("failed"); setError("The call could not be connected."); });
    } catch (e) {
      setState("failed");
      setError(e instanceof Error && e.message ? e.message : "The call could not be connected.");
    }
  };
  const label: Record<CallState, string> = { idle: "Ready to call", mic: "Waiting for microphone permission…", connecting: "Connecting…", ringing: "Ringing…", connected: "Connected", ended: "Call ended", failed: "Call failed" };
  const live = state === "connecting" || state === "ringing" || state === "connected";
  return (
    <div className="space-y-2 rounded-card border border-hairline p-3" aria-label="Call support">
      <p className="t-body font-semibold" role="status">{label[state]}{state === "connected" ? ` · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : ""}</p>
      {error ? <p role="alert" className="t-meta text-mall">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        {!live ? <button type="button" onClick={() => void start()} className="rounded-pill bg-green-600 px-4 py-2 t-body font-semibold text-white">Call support</button> : null}
        {state === "connected" ? <button type="button" onClick={() => { call.current?.mute(!muted); setMuted(!muted); }} className="rounded-pill border border-hairline px-4 py-2 t-body"><Icon name="mic" size={16} className="mr-1 inline" />{muted ? "Unmute" : "Mute"}</button> : null}
        {live ? <button type="button" onClick={() => { ended.current = true; call.current?.disconnect(); setState("ended"); }} className="rounded-pill bg-red-600 px-4 py-2 t-body font-semibold text-white">End call</button> : null}
        {!live ? <button type="button" onClick={onClose} className="rounded-pill border border-hairline px-4 py-2 t-body">Close</button> : null}
      </div>
    </div>
  );
}

/** Sound on/off, volume, a preview, and browser push for this device. */
export function AlertSettings({ cfg, chime = "reply" }: { cfg: SupportConfigDto | undefined; chime?: "reply" | "incoming" }) {
  const { user } = useAuth();
  const [prefs, setPrefs] = useState(soundPrefs);
  const [push, setPush] = useState<PushState | "loading">("loading");
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { void pushState(cfg?.push.publicKey ?? null).then(setPush); }, [cfg?.push.publicKey]);
  const save = (p: { enabled?: boolean; volume?: number }) => { setSoundPrefs(p); setPrefs(soundPrefs()); };
  const pushText: Record<PushState | "loading", string> = {
    loading: "Checking…",
    unsupported: "This browser cannot show push notifications. You will still see alerts on this site.",
    "not-configured": "Push notifications are not set up on Lazaada yet. You will still see alerts and unread badges here.",
    denied: "Notifications are blocked for this site. Allow them in your browser's site settings to turn them on.",
    off: "Get an alert on this device when support replies, even when Lazaada is closed.",
    on: "On for this device.",
  };
  return (
    <div className="space-y-3" aria-label="Alert settings">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 t-body"><input type="checkbox" checked={prefs.enabled} onChange={(e) => save({ enabled: e.target.checked })} />Play a sound for new messages</label>
        <label className="flex items-center gap-2 t-meta">Volume<input type="range" min={0} max={1} step={0.1} value={prefs.volume} onChange={(e) => save({ volume: Number(e.target.value) })} aria-label="Sound volume" /></label>
        <button type="button" onClick={() => { if (!playChime(chime, true)) setMsg("This browser did not play the sound. Check that the tab and device are not muted."); else setMsg(null); }} className="rounded-pill border border-hairline px-3 py-1 t-meta font-semibold">Preview sound</button>
      </div>
      <p className="t-meta text-ink-600">A phone on silent or Do Not Disturb stays silent; unread badges and notifications still show.</p>
      {user ? (
        <div className="space-y-1">
          <p className="t-meta text-ink-600" data-testid="push-state">{pushText[push]}</p>
          {push === "off" && cfg?.push.publicKey ? (
            <button type="button" onClick={() => void enablePush(cfg.push.publicKey!).then(setPush, (e: Error) => setMsg(e.message))} className="rounded-pill bg-ink-900 px-3 py-1.5 t-meta font-semibold text-white">Turn on notifications</button>
          ) : null}
          {push === "on" ? (
            <div className="flex gap-2">
              <button type="button" onClick={() => void api<{ status: string; error: string | null }>("/notifications/push-test", { method: "POST" }).then((r) => setMsg(r.status === "SENT" ? "Test sent. It should appear in a moment." : `Not sent: ${r.error ?? r.status}`))} className="rounded-pill border border-hairline px-3 py-1 t-meta font-semibold">Send a test</button>
              <button type="button" onClick={() => void disablePush().then(setPush)} className="rounded-pill border border-hairline px-3 py-1 t-meta font-semibold">Turn off</button>
            </div>
          ) : null}
        </div>
      ) : <p className="t-meta text-ink-600">Sign in to get notifications on this device.</p>}
      {msg ? <p role="status" className="t-meta">{msg}</p> : null}
    </div>
  );
}
