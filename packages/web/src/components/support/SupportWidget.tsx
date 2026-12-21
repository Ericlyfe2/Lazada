/**
 * The floating support button. It sits above the phone's tab bar and is left out where it could cover a buying or paying
 * control (checkout, payment pages) and on the Support page itself, which already shows everything.
 */
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { Icon } from "../ui/Icon";
import { ContactOptions } from "./ContactOptions";
import { SupportChat, useMyConversations, useSupportConfig } from "./SupportChat";

const HIDDEN = /^\/(checkout|pay\/|admin|support|login|register|forgot-password|reset-password|verify-email|auth\/)/;
const KEY = "laz.support.open";

export function SupportWidget() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(() => { try { return sessionStorage.getItem(KEY) === "1"; } catch { return false; } });
  const [chat, setChat] = useState(false);
  // once opened, the panel stays mounted while minimised, so the conversation and anything typed are still there
  const [shown, setShown] = useState(open);
  useEffect(() => { if (open) setShown(true); }, [open]);
  const cfg = useSupportConfig().data;
  const mine = useMyConversations(!HIDDEN.test(pathname));
  const unread = (mine.data?.items ?? []).reduce((n, c) => n + c.unread, 0);
  useEffect(() => { try { sessionStorage.setItem(KEY, open ? "1" : "0"); } catch { /* storage blocked */ } }, [open]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  if (HIDDEN.test(pathname)) return null;
  // a product page has its own fixed buy bar on phones; sit above it
  const lift = pathname.startsWith("/p/") ? "bottom-32" : "bottom-20";
  return (
    <>
      {shown ? (
        <section role="dialog" aria-label="Customer support" hidden={!open} className={`fixed right-3 z-50 max-h-[min(36rem,calc(100vh-7rem))] w-[min(26rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-hairline bg-surface shadow-2xl ${lift} md:bottom-6 ${open ? "flex" : ""}`}>
          <header className="flex items-center justify-between bg-pink px-4 py-3 text-white">
            <p className="flex items-center gap-2 t-body font-semibold"><Icon name="headset" size={18} />Lazaada Support</p>
            <button type="button" aria-label="Minimise support" onClick={() => setOpen(false)} className="rounded-full p-1 hover:bg-white/20"><Icon name="minus" size={18} /></button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {chat ? (
              <div className="flex h-[26rem] flex-col">
                <button type="button" onClick={() => setChat(false)} className="mb-2 flex items-center gap-1 self-start t-meta text-ink-600"><Icon name="back" size={14} />Other ways to contact us</button>
                <div className="min-h-0 flex-1"><SupportChat active={open} /></div>
              </div>
            ) : <ContactOptions cfg={cfg} onChat={() => setChat(true)} />}
          </div>
        </section>
      ) : null}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={unread ? `Customer support, ${unread} unread` : "Customer support"}
        data-testid="support-fab"
        className={`fixed right-3 z-50 flex h-12 items-center gap-2 rounded-full bg-pink px-4 text-white shadow-lg transition-transform hover:scale-105 ${lift} md:bottom-6 ${open ? "max-md:hidden" : ""}`}
      >
        <Icon name={open ? "close" : "chat"} size={20} />
        <span className="t-body font-semibold max-sm:sr-only">Help</span>
        {unread ? <span className="absolute -right-1 -top-1 rounded-full bg-ink-900 px-1.5 t-badge text-white">{unread}</span> : null}
      </button>
    </>
  );
}
