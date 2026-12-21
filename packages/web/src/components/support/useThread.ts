/**
 * One support conversation kept up to date by asking the server for anything newer every few seconds (every 3 s while
 * it is on screen, every 15 s in a background tab). The site runs on serverless hosting, which cannot hold a connection
 * open, so this is how "live" works here. Messages are only shown as sent once the server has saved them; a message that
 * could not be sent stays on screen marked "Not sent" with a retry, and a retry can never save it twice.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SupportConversationDto, SupportMessageDto, SupportThreadDto } from "@lazaada/shared";
import { api } from "../../lib/api";
import { playChime, type Chime } from "../../lib/sound";

export interface Pending { clientId: string; body: string; at: string; failed: string | null; path: string }

export function useThread(base: string, id: string | null, opts: { side: "customer" | "staff"; active: boolean }) {
  const [conversation, setConversation] = useState<SupportConversationDto | null>(null);
  const [messages, setMessages] = useState<SupportMessageDto[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [otherTyping, setOtherTyping] = useState(false);
  const [receipts, setReceipts] = useState<SupportThreadDto["receipts"]>({ delivered: null, read: null });
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(true);
  const cursor = useRef<string | null>(null);
  const loaded = useRef(false);
  const lastTyping = useRef(0);
  const chime: Chime = opts.side === "staff" ? "incoming" : "reply";

  const merge = useCallback((t: SupportThreadDto, full: boolean) => {
    setConversation(t.conversation);
    setOtherTyping(t.otherTyping);
    setReceipts(t.receipts);
    cursor.current = t.cursor;
    setMessages((old) => {
      const byId = new Map((full ? [] : old).map((m) => [m.id, m]));
      for (const m of t.messages) byId.set(m.id, m);
      return [...byId.values()].sort((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1));
    });
    const arrived = new Set(t.messages.map((m) => m.clientId).filter(Boolean));
    if (arrived.size) setPending((p) => p.filter((x) => !arrived.has(x.clientId)));
    const fromOther = t.messages.some((m) => (opts.side === "staff" ? !m.fromStaff : m.fromStaff) && m.kind !== "NOTE");
    if (loaded.current && !full && fromOther) playChime(chime);
    loaded.current = true;
  }, [opts.side, chime]);

  const load = useCallback(async (full = false) => {
    if (!id) return;
    try {
      const after = full || !cursor.current ? "" : `?after=${encodeURIComponent(cursor.current)}`;
      merge(await api<SupportThreadDto>(`${base}/${id}${after}`), full || !cursor.current);
      setConnected(true);
      setError(null);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 404 || status === 403) setError("This conversation could not be opened.");
      else setConnected(false);
    }
  }, [base, id, merge]);

  // first load, then keep asking; faster while visible, and straight away when the connection comes back
  useEffect(() => {
    cursor.current = null;
    loaded.current = false;
    setMessages([]);
    setPending([]);
    setConversation(null);
    if (!id) return;
    void load(true);
    let timer = 0;
    let ticks = 0;
    const tick = () => {
      ticks++;
      // a full refresh now and then picks up changes to older messages (WhatsApp delivery reports)
      void load(opts.side === "staff" && ticks % 10 === 0);
      timer = window.setTimeout(tick, document.visibilityState === "visible" && opts.active ? 3_000 : 15_000);
    };
    timer = window.setTimeout(tick, 3_000);
    const online = () => void load();
    window.addEventListener("online", online);
    const offline = () => setConnected(false);
    window.addEventListener("offline", offline);
    return () => { window.clearTimeout(timer); window.removeEventListener("online", online); window.removeEventListener("offline", offline); };
  }, [id, load, opts.active, opts.side]);

  // reading: when the conversation is on screen and something new from the other side is there
  const unread = conversation?.unread ?? 0;
  useEffect(() => {
    if (!id || !opts.active || unread === 0 || document.visibilityState !== "visible") return;
    void api(`${base}/${id}/read`, { method: "POST" }).then(() => setConversation((c) => (c ? { ...c, unread: 0 } : c))).catch(() => undefined);
  }, [base, id, opts.active, unread, messages.length]);

  const send = useCallback(async (body: string, clientId: string = crypto.randomUUID(), path = "messages") => {
    if (!id) return false;
    setPending((p) => (p.some((x) => x.clientId === clientId) ? p.map((x) => (x.clientId === clientId ? { ...x, failed: null } : x)) : [...p, { clientId, body, at: new Date().toISOString(), failed: null, path }]));
    try {
      const m = await api<SupportMessageDto>(`${base}/${id}/${path}`, { method: "POST", body: { body, clientId } });
      setMessages((old) => (old.some((x) => x.id === m.id) ? old : [...old, m]));
      setPending((p) => p.filter((x) => x.clientId !== clientId));
      void load();
      return true;
    } catch (e) {
      const status = (e as { status?: number }).status;
      const why = e instanceof Error && e.message && status && status < 500 ? e.message : "Not sent. Check your connection and try again.";
      setPending((p) => p.map((x) => (x.clientId === clientId ? { ...x, failed: why } : x)));
      return false;
    }
  }, [base, id, load]);

  const upload = useCallback(async (file: File) => {
    if (!id) return;
    const clientId = crypto.randomUUID();
    setPending((p) => [...p, { clientId, body: `Sending ${file.name}…`, at: new Date().toISOString(), failed: null, path: "upload" }]);
    try {
      await api(`${base}/${id}/attachments?name=${encodeURIComponent(file.name)}&clientId=${clientId}`, { method: "POST", file });
      await load();
    } catch (e) {
      setPending((p) => p.map((x) => (x.clientId === clientId ? { ...x, failed: e instanceof Error ? e.message : "Upload failed" } : x)));
    }
  }, [base, id, load]);

  const dismiss = useCallback((clientId: string) => setPending((p) => p.filter((x) => x.clientId !== clientId)), []);

  const typing = useCallback(() => {
    if (!id || Date.now() - lastTyping.current < 3_000) return;
    lastTyping.current = Date.now();
    void api(`${base}/${id}/typing`, { method: "POST" }).catch(() => undefined);
  }, [base, id]);

  // read receipts reach older messages too: the other side's last read and fetch times say how far they got
  const shown = messages.map((m) => {
    if (!m.state || m.state === "failed" || conversation?.channel === "WHATSAPP") return m;
    const state = receipts.read && receipts.read >= m.at ? "read" : receipts.delivered && receipts.delivered >= m.at ? "delivered" : m.state;
    return { ...m, state };
  });

  return { conversation, messages: shown, pending, otherTyping, error, connected, send, upload, dismiss, typing, reload: load, setConversation };
}
