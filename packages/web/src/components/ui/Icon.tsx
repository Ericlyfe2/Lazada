import type { ReactElement } from "react";

export type IconName =
  | "home" | "mall" | "chat" | "cart" | "user" | "search" | "camera" | "heart" | "star" | "coin" | "ticket"
  | "wallet" | "box" | "truck" | "review" | "return" | "gear" | "chevron" | "plus" | "minus" | "check" | "close"
  | "menu" | "pay" | "gift";

const P: Record<IconName, ReactElement> = {
  home: <path d="M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10" />,
  mall: <path d="M5 8h14l1 12H4L5 8zM9 8a3 3 0 016 0M9 13l2 2 4-4" />,
  chat: <path d="M4 5h16v11H9l-5 4V5zM8 10h8M8 13h5" />,
  cart: <path d="M3 4h3l2 11h11l2-8H7M9 20a1 1 0 100-2 1 1 0 000 2zM18 20a1 1 0 100-2 1 1 0 000 2z" />,
  user: <path d="M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4.5 3.5-7 8-7s8 2.5 8 7" />,
  search: <path d="M11 18a7 7 0 100-14 7 7 0 000 14zM21 21l-5-5" />,
  camera: <path d="M4 8h3l2-3h6l2 3h3v12H4V8zM12 17a4 4 0 100-8 4 4 0 000 8z" />,
  heart: <path d="M12 20s-8-5.5-8-11a4.5 4.5 0 018-2.5A4.5 4.5 0 0120 9c0 5.5-8 11-8 11z" />,
  star: <path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.3l1-6.2L3 9.7l6.2-.9L12 3z" />,
  coin: <path d="M12 21a9 9 0 100-18 9 9 0 000 18zM12 8v8M9 10.5h6" />,
  ticket: <path d="M3 8a2 2 0 002-2h14a2 2 0 002 2v3a2 2 0 000 4v3H3v-3a2 2 0 000-4V8zM10 7v10" />,
  wallet: <path d="M3 7h16v4h2v7H3V7zM3 7l12-3v3M17 14h2" />,
  box: <path d="M4 8l8-4 8 4v9l-8 4-8-4V8zM4 8l8 4 8-4M12 12v9" />,
  truck: <path d="M2 6h11v10H2V6zM13 9h5l3 3v4h-8M6 19a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z" />,
  review: <path d="M4 4h16v13H8l-4 4V4zM8 9h8M8 12h5" />,
  return: <path d="M4 10h11a5 5 0 010 10H8M4 10l4-4M4 10l4 4" />,
  gear: <path d="M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.3l2-1.6-2-3.4-2.4 1a7 7 0 00-2.2-1.3L14 3h-4l-.4 2.5a7 7 0 00-2.2 1.3l-2.4-1-2 3.4 2 1.6A7 7 0 005 12c0 .4 0 .9.1 1.3l-2 1.6 2 3.4 2.4-1a7 7 0 002.2 1.3L10 21h4l.4-2.5a7 7 0 002.2-1.3l2.4 1 2-3.4-2-1.6c.1-.4.1-.9.1-1.2z" />,
  chevron: <path d="M9 5l7 7-7 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  check: <path d="M5 12l5 5 9-10" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  pay: <path d="M3 6h18v12H3V6zM3 10h18M7 15h4" />,
  gift: <path d="M4 10h16v10H4V10zM3 7h18v3H3V7zM12 7v13M12 7c-3 0-4-4-1-4 2 0 1 4 1 4zm0 0c3 0 4-4 1-4-2 0-1 4-1 4z" />,
};

export function Icon({ name, size = 24, filled = false, className }: { name: IconName; size?: number; filled?: boolean; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {P[name]}
    </svg>
  );
}
