import { Icon } from "./Icon";

const ITEMS = [
  { icon: "coin", left: "6%", d: "7s", delay: "0s", c: "#f5a623", rot: "30deg", size: 26 },
  { icon: "ticket", left: "20%", d: "9s", delay: "1.5s", c: "#ff0f6e", rot: "-25deg", size: 24 },
  { icon: "wallet", left: "36%", d: "8s", delay: "3s", c: "#ff5a93", rot: "20deg", size: 24 },
  { icon: "coin", left: "52%", d: "7.5s", delay: "0.8s", c: "#f5a623", rot: "-35deg", size: 22 },
  { icon: "ticket", left: "68%", d: "9.5s", delay: "2.4s", c: "#ff0f6e", rot: "28deg", size: 26 },
  { icon: "coin", left: "82%", d: "8.5s", delay: "4s", c: "#f5a623", rot: "-20deg", size: 28 },
  { icon: "wallet", left: "92%", d: "7s", delay: "5s", c: "#ff5a93", rot: "22deg", size: 22 },
] as const;

/** Decorative animated backdrop. Place inside a `.fx-hero` container. */
export function HeroFx() {
  return (
    <div className="fx-layer" aria-hidden="true">
      <span className="fx-blob" style={{ width: 150, height: 150, left: -40, top: -30, background: "#ff9fc0" }} />
      <span className="fx-blob" style={{ width: 130, height: 130, right: -30, top: 20, background: "#ffd36b", animationDelay: "-3s" }} />
      <span className="fx-blob" style={{ width: 110, height: 110, left: "40%", top: 60, background: "#ffb3cf", animationDelay: "-6s" }} />
      {ITEMS.map((it, i) => (
        <span
          key={i}
          className="fx-float"
          style={{ left: it.left, ["--d" as string]: it.d, ["--delay" as string]: it.delay, ["--fx-c" as string]: it.c, ["--rot" as string]: it.rot }}
        >
          <Icon name={it.icon} size={it.size} />
        </span>
      ))}
      <span className="fx-shine" />
    </div>
  );
}
