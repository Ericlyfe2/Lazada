import { useEffect } from "react";

const SITE = "Lazaada";

/** Sets the browser tab title for this page ("Blue shirt · Lazaada"); with no title the plain site name shows. */
export function useDocumentTitle(title?: string | null): void {
  useEffect(() => {
    document.title = title ? `${title} · ${SITE}` : SITE;
    return () => {
      document.title = SITE;
    };
  }, [title]);
}
