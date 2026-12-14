import { apiBlob } from "./api";

/** Fetches a file with the signed-in user's access, then hands it to the browser as a download. */
export async function downloadFile(path: string, name: string): Promise<void> {
  const url = URL.createObjectURL(await apiBlob(path));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
