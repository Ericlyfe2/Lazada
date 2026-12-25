import { IMAGE_SEARCH_TYPES } from "@lazaada/shared";

const LONGEST = 1024; // more than the search looks at, and a phone photo of several megabytes becomes about 150 KB
export const PHOTO_MAX_MB = 20;

/** Why a chosen file cannot be used, or null when it can. The server checks again, from the file's own bytes. */
export function photoProblem(file: { type: string; size: number }): string | null {
  if (!(IMAGE_SEARCH_TYPES as readonly string[]).includes(file.type)) return "Use a JPG, PNG or WebP picture.";
  if (file.size === 0) return "That file is empty. Try another one.";
  if (file.size > PHOTO_MAX_MB * 1024 * 1024) return `That picture is over ${PHOTO_MAX_MB} MB. Use a smaller one.`;
  return null;
}

/** A smaller JPEG of the photo, the right way up. Drawing it again also leaves behind where and when it was taken. */
export async function shrinkPhoto(file: Blob): Promise<Blob> {
  const picture = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => { throw new Error("That picture could not be opened. Try another one."); });
  try {
    const scale = Math.min(1, LONGEST / Math.max(picture.width, picture.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(picture.width * scale));
    canvas.height = Math.max(1, Math.round(picture.height * scale));
    const pen = canvas.getContext("2d");
    if (!pen) throw new Error("Your browser could not prepare the picture.");
    pen.fillStyle = "#ffffff"; // behind a see-through picture, as in the shop's own photos
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const small = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
    if (!small) throw new Error("Your browser could not prepare the picture.");
    return small;
  } finally {
    picture.close();
  }
}
