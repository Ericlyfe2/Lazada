import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { NO_PHOTO_URL } from "../../db/demoPhotos.js";
import { thumb } from "../products/mapper.js";
import { safeFetch, type SafeFetchOptions } from "../sourcing/ssrf.js";
import { MODEL, openPicture, vectorsOf } from "./model.js";

const MAX_TRIES = 5;

type Net = Pick<SafeFetchOptions, "resolve" | "fetchImpl">;
let net: Net = {};
/** Test hook only: stands in for the servers the photos are on. Ignored outside the test environment. */
export function setPhotoNetForTests(n: Net): void {
  if (process.env["NODE_ENV"] !== "test" && !process.env["VITEST"]) return;
  net = n;
}

/** Photos of products on sale that this model has not read, the newest products first. */
function unread(retry: boolean, limit: number): Promise<{ url: string; thumb: string | null }[]> {
  return prisma.$queryRaw`
    SELECT i.url, MAX(i.thumb_url) AS thumb
    FROM product_images i
    JOIN products p ON p.id = i.product_id AND p.status = 'ACTIVE'
    JOIN sellers s ON s.id = p.seller_id AND s.status = 'APPROVED'
    LEFT JOIN photo_vectors v ON v.url = i.url AND v.model = ${MODEL}
    WHERE i.url <> ${NO_PHOTO_URL}
      AND (v.url IS NULL ${retry ? Prisma.sql`OR (v.vector IS NULL AND v.attempts < ${MAX_TRIES})` : Prisma.empty})
    GROUP BY i.url
    ORDER BY MAX(p.created_at) DESC, i.url
    LIMIT ${limit}`;
}

/**
 * Reads product photos that are not in the index yet, until the limit or the time is used up. A photo that cannot be read is
 * recorded, so one broken address does not hold up the others; `retry` tries those again.
 */
export async function indexPhotos({ limit, budgetMs, retry = false }: { limit: number; budgetMs: number; retry?: boolean }): Promise<{ indexed: number; failed: number }> {
  const until = Date.now() + budgetMs;
  const done = { indexed: 0, failed: 0 };
  for (const row of await unread(retry, limit)) {
    const left = until - Date.now();
    if (left <= 0) break;
    let vector: Buffer<ArrayBuffer> | null = null;
    try {
      const res = await safeFetch(row.thumb ?? thumb(row.url), { timeoutMs: Math.min(left, 15_000), headers: { accept: "image/jpeg,image/png,image/webp" }, ...net });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const picture = await openPicture(res.body);
      vector = Buffer.from((await vectorsOf(picture, "whole"))[0]!);
      done.indexed += 1;
    } catch (e) {
      if (e instanceof Error && "code" in e && e.code === "IMAGE_SEARCH_OFF") throw e; // nothing is wrong with the photo
      done.failed += 1;
      console.warn(`Image search could not read ${row.url}: ${e instanceof Error ? e.message : String(e)}`);
    }
    await prisma.photoVector.upsert({
      where: { url: row.url },
      create: { url: row.url, model: MODEL, vector, attempts: 1 },
      update: { model: MODEL, vector, attempts: { increment: 1 } },
    });
  }
  return done;
}

/** Drops the numbers of photos no product uses any more. */
export const forgetUnused = (): Promise<number> => prisma.$executeRaw`DELETE FROM photo_vectors v WHERE NOT EXISTS (SELECT 1 FROM product_images i WHERE i.url = v.url)`;

interface Entry { url: string; vector: Int8Array }
let kept: { stamp: string; entries: Entry[] } | null = null;

/** Every photo in the index. Kept in memory until the index changes, so a search costs the database one small question. */
export async function index(): Promise<Entry[]> {
  const now = await prisma.photoVector.aggregate({ where: { model: MODEL, vector: { not: null } }, _count: true, _max: { indexedAt: true } });
  const stamp = `${now._count}:${now._max.indexedAt?.getTime() ?? 0}`;
  if (kept?.stamp !== stamp) {
    const rows = await prisma.photoVector.findMany({ where: { model: MODEL, vector: { not: null } }, select: { url: true, vector: true } });
    kept = { stamp, entries: rows.map((r) => ({ url: r.url, vector: new Int8Array(r.vector!) })) };
  }
  return kept.entries;
}
