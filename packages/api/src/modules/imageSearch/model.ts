import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import type { InferenceSession } from "onnxruntime-web";
import { AppError } from "../../lib/errors.js";
import { sniffImage } from "../sourcing/mirror.js";

/**
 * Turns a picture into numbers that can be compared: pictures of similar things get similar numbers. The model is a file in
 * this package (see models/README.md) and runs in this process, so a customer's photo goes nowhere else.
 */
export const MODEL = "dinov2-small-q8";
const SIDE = 224; // the size of picture the model was trained on
const MEAN = [0.485, 0.456, 0.406];
const SPREAD = [0.229, 0.224, 0.225];
const WORK_PX = 640; // plenty for two looks at 224; keeps a phone photo from filling the memory
const MIN_PX = 48;

// Vercel deploys only the files its tracer can see being used. It sees these because each path is one plain string; a path put
// together from parts, or picked from a list, is missed and the search then answers "not available" on the live site.
const require = createRequire(import.meta.url);
const readModel = () => readFile(new URL("../../../models/dinov2-small-q8.onnx", import.meta.url));
const runtimeFiles = () => ({
  mjs: pathToFileURL(require.resolve("onnxruntime-web/ort-wasm-simd-threaded.mjs")).href,
  wasm: pathToFileURL(require.resolve("onnxruntime-web/ort-wasm-simd-threaded.wasm")).href,
});

let loading: Promise<InferenceSession> | null = null;
/** Loaded on first use and kept. Only this feature depends on it: if it cannot load, the rest of the shop still runs. */
function session(): Promise<InferenceSession> {
  loading ??= (async () => {
    const ort = await import("onnxruntime-web");
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = runtimeFiles();
    return ort.InferenceSession.create(await readModel());
  })().catch((e: unknown) => {
    loading = null; // the next request tries again
    console.error("Image search model did not load:", e);
    throw new AppError(503, "IMAGE_SEARCH_OFF", "Image search is not available right now. Try searching by name.");
  });
  return loading;
}

export interface Picture { data: Buffer; width: number; height: number }

/** Opens a file somebody sent. What it is comes from its own bytes; size and pixel limits come before any decoding. */
export async function openPicture(file: Buffer): Promise<Picture> {
  if (!sniffImage(file)) throw new AppError(415, "IMAGE_TYPE", "Use a JPG, PNG or WebP picture.");
  try {
    const { data, info } = await sharp(file, { limitInputPixels: 50_000_000, failOn: "error" })
      .rotate() // the way up the phone recorded
      .flatten({ background: "#ffffff" })
      .toColourspace("srgb")
      .resize(WORK_PX, WORK_PX, { fit: "inside", withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.width < MIN_PX || info.height < MIN_PX) throw new AppError(422, "IMAGE_TOO_SMALL", "That picture is too small to search with.");
    return { data, width: info.width, height: info.height };
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(422, "IMAGE_BROKEN", "That picture could not be opened. Try another one.");
  }
}

const open = (p: Picture) => sharp(p.data, { raw: { width: p.width, height: p.height, channels: 3 } });

/** The whole picture on white: nothing is cut off a tall bottle or a long shoe. */
const whole = (p: Picture) => open(p).resize(SIDE, SIDE, { fit: "contain", background: "#ffffff" }).raw().toBuffer();
/** The middle of it, where the thing somebody photographs usually is, without the room around it. */
function middle(p: Picture) {
  const width = Math.max(1, Math.round(p.width * 0.6));
  const height = Math.max(1, Math.round(p.height * 0.7));
  return open(p).extract({ left: Math.floor((p.width - width) / 2), top: Math.floor((p.height - height) / 2), width, height }).resize(SIDE, SIDE, { fit: "contain", background: "#ffffff" }).raw().toBuffer();
}

/** One vector for the whole picture and, for a customer's photo, one for its middle. */
export async function vectorsOf(picture: Picture, looks: "whole" | "whole and middle"): Promise<Int8Array[]> {
  const model = await session();
  const { Tensor } = await import("onnxruntime-web");
  const views = looks === "whole" ? [await whole(picture)] : [await whole(picture), await middle(picture)];
  const n = SIDE * SIDE;
  const input = new Float32Array(views.length * 3 * n);
  views.forEach((rgb, v) => {
    for (let i = 0; i < n; i += 1) for (let c = 0; c < 3; c += 1) input[(v * 3 + c) * n + i] = (rgb[i * 3 + c]! / 255 - MEAN[c]!) / SPREAD[c]!;
  });
  const out = (await model.run({ [model.inputNames[0]!]: new Tensor("float32", input, [views.length, 3, SIDE, SIDE]) }))[model.outputNames[0]!]!;
  const [, tokens = 0, size = 0] = out.dims;
  const values = out.data as Float32Array;
  // the first token is the model's summary of the picture
  return views.map((_, v) => pack(values.subarray(v * tokens * size, v * tokens * size + size)));
}

/** A byte a number instead of four. Only the direction matters when two are compared, so nothing useful is lost. */
export function pack(v: Float32Array): Int8Array {
  const top = v.reduce((m, x) => Math.max(m, Math.abs(x)), 0) || 1;
  return Int8Array.from(v, (x) => Math.round((x / top) * 127));
}

/** 1 for the same direction, 0 for nothing in common. */
export function likeness(a: Int8Array, b: Int8Array): number {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!, y = b[i] ?? 0;
    dot += x * y; aa += x * x; bb += y * y;
  }
  return dot / (Math.sqrt(aa * bb) || 1);
}
