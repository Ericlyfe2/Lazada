import { useMemo } from "react";
import qrcode from "qrcode-generator";

/**
 * A QR code rendered from `value`, as a crisp data-URL image. Generation is synchronous and local
 * (no network, no third-party service), so the value never leaves the page.
 */
export function QrCode({ value, size = 180, label }: { value: string; size?: number; label?: string }) {
  const src = useMemo(() => {
    const qr = qrcode(0, "M"); // type 0 = auto-fit, error correction M
    qr.addData(value);
    qr.make();
    return qr.createDataURL(6, 2); // cellSize, margin (in modules)
  }, [value]);
  return (
    <img
      src={src}
      alt={label ?? "QR code"}
      width={size}
      height={size}
      className="rounded-lg bg-white p-2 shadow-sm ring-1 ring-hairline"
      style={{ width: size, height: size, imageRendering: "pixelated" }}
    />
  );
}
