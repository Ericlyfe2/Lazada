/** The signed-in person's notifications: an unread count, a list, and a sound when a new one arrives. */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NotificationDto } from "@lazaada/shared";
import { api } from "../../lib/api";
import { playChime, unlockAudioOnFirstGesture } from "../../lib/sound";
import { useAuth } from "../../providers/AuthProvider";
import { Icon } from "../ui/Icon";

export function NotificationBell({ staff = false }: { staff?: boolean }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["notifications", user?.id],
    queryFn: () => api<{ items: NotificationDto[]; unread: number }>("/notifications"),
    enabled: Boolean(user),
    refetchInterval: () => (document.visibilityState === "visible" ? 15_000 : 60_000),
  });
  const seen = useRef<string | null>(null);
  useEffect(() => unlockAudioOnFirstGesture(), []);
  const newest = q.data?.items[0];
  useEffect(() => {
    if (!newest) return;
    if (seen.current && seen.current !== newest.id && !newest.read) playChime(staff ? "incoming" : "reply");
    seen.current = newest.id;
  }, [newest, staff]);
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, "");
    document.title = q.data?.unread ? `(${q.data.unread}) ${base}` : base;
  }, [q.data?.unread]);
  if (!user) return null;
  const read = async (ids?: string[]) => {
    await api("/notifications/read", { method: "POST", body: ids ? { ids } : { all: true } }).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: ["notifications"] });
  };
  const unread = q.data?.unread ?? 0;
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} data-testid="notification-bell"
        className="relative flex h-8 w-8 items-center justify-center rounded-pill border border-hairline bg-surface text-ink-900 hover:border-pink/50 hover:text-pink">
        <Icon name="bell" size={16} />
        {unread ? <span className="absolute -right-1.5 -top-1.5 min-w-4 rounded-full bg-pink px-1 text-center text-[10px] font-bold leading-4 text-white" data-testid="notification-count">{unread > 99 ? "99+" : unread}</span> : null}
      </button>
      {open ? (
        <div role="dialog" aria-label="Notifications" className="fixed inset-x-3 top-12 z-50 overflow-hidden md:absolute md:inset-x-auto md:right-0 md:top-10 md:w-[22rem] rounded-card border border-hairline bg-surface shadow-xl">
          <div className="flex items-center justify-between border-b border-hairline px-3 py-2">
            <p className="t-body font-semibold">Notifications</p>
            {unread ? <button type="button" onClick={() => void read()} className="t-meta text-pink underline">Mark all read</button> : null}
          </div>
          <ul className="max-h-96 divide-y divide-hairline overflow-y-auto">
            {(q.data?.items ?? []).length === 0 ? <li className="p-3 t-meta text-ink-600">Nothing yet.</li> : null}
            {(q.data?.items ?? []).map((n) => (
              <li key={n.id}>
                <Link to={n.link} onClick={() => { setOpen(false); void read([n.id]); }} className={`block px-3 py-2 hover:bg-surface-alt ${n.read ? "" : "bg-pink-soft/60"}`}>
                  <p className="t-body font-semibold">{n.title}</p>
                  <p className="line-clamp-2 t-meta text-ink-600">{n.body}</p>
                  <p className="t-meta text-ink-400">{n.sender}{n.reference ? ` · ${n.reference}` : ""} · {new Date(n.at).toLocaleString()}</p>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
