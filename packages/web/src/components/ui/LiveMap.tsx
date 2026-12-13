import { useState } from "react";
import type { Point } from "@lazaada/shared";
import { Icon } from "./Icon";

export interface Marker extends Point { kind: "rider" | "home"; label: string }

const TILE = 256;
/** Web Mercator: where a point falls, in pixels, on the whole world drawn at this zoom. */
function project(p: Point, z: number): { x: number; y: number } {
  const size = TILE * 2 ** z;
  const lat = (Math.max(-85, Math.min(85, p.lat)) * Math.PI) / 180;
  return { x: ((p.lng + 180) / 360) * size, y: ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * size };
}

/** The closest zoom that still shows every marker. */
function fit(points: Point[]): number {
  for (let z = 16; z > 2; z--) {
    const at = points.map((p) => project(p, z));
    const spread = (key: "x" | "y") => Math.max(...at.map((a) => a[key])) - Math.min(...at.map((a) => a[key]));
    if (spread("x") <= 220 && spread("y") <= 160) return z;
  }
  return 2;
}

/**
 * A small street map from OpenStreetMap's picture tiles: no map library and no key. It follows the markers as they
 * move; the buttons zoom in and out around them.
 */
export function LiveMap({ markers, label }: { markers: Marker[]; label: string }) {
  const [extra, setExtra] = useState(0);
  if (markers.length === 0) return null;
  const z = Math.max(2, Math.min(18, fit(markers) + extra));
  const at = markers.map((m) => ({ ...m, ...project(m, z) }));
  const mid = (key: "x" | "y") => (Math.max(...at.map((a) => a[key])) + Math.min(...at.map((a) => a[key]))) / 2;
  const centre = { x: mid("x"), y: mid("y") };
  const across = 2 ** z;
  const place = (x: number, y: number) => ({ left: `calc(50% + ${Math.round(x - centre.x)}px)`, top: `calc(50% + ${Math.round(y - centre.y)}px)` });

  const tiles: { key: string; src: string; x: number; y: number }[] = [];
  // wide enough for the widest the card gets (about 700px) and its 256px height
  for (let tx = Math.floor((centre.x - 420) / TILE); tx <= Math.floor((centre.x + 420) / TILE); tx++) {
    for (let ty = Math.floor((centre.y - 140) / TILE); ty <= Math.floor((centre.y + 140) / TILE); ty++) {
      if (ty < 0 || ty >= across) continue;
      tiles.push({ key: `${z}/${tx}/${ty}`, src: `https://tile.openstreetmap.org/${z}/${((tx % across) + across) % across}/${ty}.png`, x: tx * TILE, y: ty * TILE });
    }
  }
  const zoom = "flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-surface text-ink-900 shadow";

  return (
    <div role="group" aria-label={label} className="relative h-64 overflow-hidden rounded-card bg-[#e8eef0]">
      {tiles.map((t) => <img key={t.key} src={t.src} alt="" width={TILE} height={TILE} draggable={false} className="absolute max-w-none select-none" style={place(t.x, t.y)} />)}
      {at.map((m) => (
        <span key={m.kind} className="absolute z-10 -translate-x-1/2 -translate-y-1/2 transition-all duration-700" style={place(m.x, m.y)}>
          <span role="img" aria-label={m.label} title={m.label} className={`flex h-10 w-10 items-center justify-center rounded-full border-2 border-white text-white shadow-lg ${m.kind === "rider" ? "bg-pink" : "bg-ink-900"}`}>
            <Icon name={m.kind === "rider" ? "truck" : "home"} size={20} />
          </span>
        </span>
      ))}
      <div className="absolute right-2 top-2 z-20 flex flex-col gap-1">
        <button type="button" aria-label="Zoom in" onClick={() => setExtra((v) => Math.min(v + 1, 6))} className={zoom}><Icon name="plus" size={16} /></button>
        <button type="button" aria-label="Zoom out" onClick={() => setExtra((v) => Math.max(v - 1, -8))} className={zoom}><Icon name="minus" size={16} /></button>
      </div>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" className="absolute bottom-0 right-0 z-20 bg-surface/85 px-1.5 text-[10px] text-ink-600">© OpenStreetMap contributors</a>
    </div>
  );
}
