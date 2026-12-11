import type { SyntheticEvent } from "react";

const NO_PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#f1f1f1"/><text x="50" y="53" text-anchor="middle" font-family="sans-serif" font-size="9" fill="#666">No photo</text></svg>')}`;

/** `onError` for product pictures: shows a plain "No photo" square instead of the browser's broken-image icon. */
export function noPhoto(e: SyntheticEvent<HTMLImageElement>): void {
  if (e.currentTarget.src !== NO_PHOTO) e.currentTarget.src = NO_PHOTO;
}
