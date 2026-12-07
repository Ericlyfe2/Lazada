# Lazaada

Mobile-first marketplace. React 19 + Vite web app, Express 5 + Prisma + Postgres API, and a
GHS / USD / GBP currency switcher where GHS is the only stored currency.

## Run it

```powershell
pnpm install
copy .env.example .env          # first time only
docker compose up -d            # Postgres 16 + Redis 7
pnpm --filter @lazaada/api prisma migrate deploy
pnpm db:seed                    # 120 products, 12 sellers, 30 days of FX history
pnpm --filter @lazaada/api dev  # http://localhost:4000
pnpm --filter @lazaada/web dev  # http://localhost:5173
```

Sign-in uses Neon Auth: set `NEON_AUTH_BASE_URL` (see `.env.example`). The seed makes no accounts. To get an admin, register in the app, then run `pnpm make-admin you@example.com`.

## Verify

```powershell
pnpm lint; pnpm typecheck; pnpm test
pnpm --filter @lazaada/web test:e2e   # Playwright (starts both servers if needed)
```

## Performance

- **Feed cache.** `GET /products` caches only currency-independent card data (prices as base-minor strings)
  in Redis under `feed:<version>:<sha1(query)>`, 60s TTL. Conversion happens per request, so one entry
  serves GHS, USD and GBP. Admin and review writes bump `feed:ver`, which invalidates every entry.
  Responses carry `X-Cache: HIT|MISS`. Benchmark: `node packages/api/scripts/bench.mjs`.
- **Web.** Routes are code-split, vendors are chunked, and `index.html` starts the home and feed
  fetches before the JS loads and preloads the first card image. The Home skeleton matches real
  section heights to hold CLS near 0.
- Lighthouse (mobile, `vite preview`): score 91 → 96-97, CLS 0.097 → 0.009, LCP 3.1s → ~2.6s.
  Remaining LCP time is mostly picsum's redirect hop for placeholder images.

## One deployable

The API also serves the built web app, so production is a single Express service on one origin
(`vercel.json` has one service, `app`). Build the web app into `packages/api/public` (Vercel does this
in its build command) or point `WEB_DIST` at any build, then `pnpm --filter @lazaada/api start` serves
both the SPA and `/api/v1`. In development the two dev servers still run separately.

## Money rules

- Every amount is an integer of GHS pesewas (`*_minor`, BIGINT). Never a float.
- `convertMinor` in `packages/shared/src/money.ts` is the only place money is multiplied.
- The API formats every amount (`Intl.NumberFormat`); the client only prints strings.
- Orders freeze `display_currency` and `fx_rate_scaled` at placement.
- v1 settles in GHS whatever the display currency; checkout says so.
