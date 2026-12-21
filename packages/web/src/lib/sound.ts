/**
 * Notification sounds, made with the Web Audio API so no audio file is downloaded. Browsers only allow sound after the
 * person has clicked or typed on the page, and a phone on silent or Do Not Disturb stays silent: that is the device's
 * choice and nothing here tries to get around it. Unread badges and push alerts carry the news when sound cannot.
 */
const KEY_ON = "laz.sound.enabled";
const KEY_VOL = "laz.sound.volume";

export type Chime = "reply" | "incoming";

export function soundPrefs(): { enabled: boolean; volume: number } {
  try {
    const v = Number(localStorage.getItem(KEY_VOL));
    return { enabled: localStorage.getItem(KEY_ON) !== "0", volume: Number.isFinite(v) && localStorage.getItem(KEY_VOL) !== null ? Math.min(1, Math.max(0, v)) : 0.6 };
  } catch {
    return { enabled: true, volume: 0.6 };
  }
}

export function setSoundPrefs(p: { enabled?: boolean; volume?: number }): void {
  try {
    if (p.enabled !== undefined) localStorage.setItem(KEY_ON, p.enabled ? "1" : "0");
    if (p.volume !== undefined) localStorage.setItem(KEY_VOL, String(p.volume));
  } catch { /* storage blocked: the choice lasts until the page is closed */ }
}

let ctx: AudioContext | null = null;
let unlocked = false;

/** Browsers start audio suspended until a click; this wakes it on the first one. */
export function unlockAudioOnFirstGesture(): void {
  if (unlocked || typeof window === "undefined") return;
  const wake = () => {
    unlocked = true;
    try { ctx ??= new AudioContext(); void ctx.resume(); } catch { /* no audio on this device */ }
    window.removeEventListener("pointerdown", wake);
    window.removeEventListener("keydown", wake);
  };
  window.addEventListener("pointerdown", wake);
  window.addEventListener("keydown", wake);
}

/** Plays a short chime: a rising pair for a reply from support, a falling pair for staff when a customer writes. */
export function playChime(kind: Chime, force = false): boolean {
  const { enabled, volume } = soundPrefs();
  if ((!enabled && !force) || volume <= 0) return false;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    if (ctx.state !== "running" && !force) return false;
    const notes = kind === "reply" ? [660, 990] : [880, 587];
    notes.forEach((freq, i) => {
      const osc = ctx!.createOscillator();
      const gain = ctx!.createGain();
      const t = ctx!.currentTime + i * 0.16;
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.35 * volume + 0.0001, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      osc.connect(gain).connect(ctx!.destination);
      osc.start(t);
      osc.stop(t + 0.3);
    });
    return true;
  } catch {
    return false;
  }
}
