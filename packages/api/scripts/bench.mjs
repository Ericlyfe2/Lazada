// Usage: node scripts/bench.mjs [baseUrl]
// Reports p50/p95/p99 for GET /products?limit=20 under light concurrency.
const base = process.argv[2] ?? "http://localhost:4000";
const TOTAL = 300;
const CONCURRENCY = 10;

async function run(label, makeUrl) {
  const times = [];
  let next = 0;
  let cacheHits = 0;
  async function worker() {
    while (next < TOTAL) {
      const i = next++;
      const t0 = performance.now();
      const res = await fetch(makeUrl(i), { headers: { "X-Currency": "USD", "Accept-Encoding": "gzip" } });
      await res.arrayBuffer();
      times.push(performance.now() - t0);
      if (res.headers.get("x-cache") === "HIT") cacheHits++;
      if (!res.ok) throw new Error(`${res.status} ${makeUrl(i)}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  times.sort((a, b) => a - b);
  const q = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))].toFixed(1);
  console.log(`${label.padEnd(28)} p50=${q(0.5)}ms  p95=${q(0.95)}ms  p99=${q(0.99)}ms  hits=${cacheHits}/${TOTAL}`);
}

// warm the connection / JIT
await fetch(`${base}/api/v1/products?limit=20`).then((r) => r.arrayBuffer());
// unique minPrice per request defeats any cache => measures the database path
await run("uncached (unique query)", (i) => `${base}/api/v1/products?limit=20&minPrice=${i}`);
// identical request => measures the cache path
await run("repeated (same query)", () => `${base}/api/v1/products?limit=20&category=fashion`);
await run("search q=sketchbook", () => `${base}/api/v1/products?limit=20&q=sketchbook`);
