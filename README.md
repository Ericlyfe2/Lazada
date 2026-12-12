# Lazaada

Mobile-first marketplace. React 19 + Vite web app, Express 5 + Prisma + Postgres API, and a
US dollars everywhere: USD is the only stored and charged currency, with US phone numbers and US addresses.

## Run it

```powershell
pnpm install
copy .env.example .env          # first time only
docker compose up -d            # Postgres 16 + Redis 7
pnpm --filter @lazaada/api prisma migrate deploy
pnpm db:seed                    # 1000 products, 12 sellers, 31 days of FX history
pnpm --filter @lazaada/api dev  # http://localhost:4000
pnpm --filter @lazaada/web dev  # http://localhost:5173
```

The seed makes no accounts. To get an admin, register in the app, then run `pnpm make-admin you@example.com`.

## Authentication

One account per person, whatever provider they use: the `users` row is linked to the provider identity
and never duplicated. Sign-in pages live at `/login` and `/register`; recovery at `/forgot-password`,
`/reset-password` and `/verify-email`.

| Method | Handled by | Needs |
|---|---|---|
| Email + password | Neon Auth (Managed Better Auth) | `NEON_AUTH_BASE_URL` |
| Google | Neon Auth | Google provider configured in the Neon console |
| Facebook | this API (`modules/auth/facebook.ts`) | `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` |
| Verification / reset codes | Neon Auth email | built-in sender in dev; custom SMTP in production |
| Welcome email (optional) | the API, through Resend | `RESEND_API_KEY`, `EMAIL_FROM` |

`GET /api/v1/auth/providers` reports which social buttons the deployment can actually complete; the
sign-in and register pages hide the rest, so no button is decorative.

### Google OAuth

1. Google Cloud Console → APIs & Services → Credentials → **Create OAuth client ID** (Web application).
2. Authorised redirect URI: `{NEON_AUTH_BASE_URL}/callback/google` (the Neon console shows the exact value).
3. Neon console → project → **Settings → Better Auth → Google**: paste the client id and secret.
4. Under **trusted domains** add the site origins (`http://localhost:5173` and the deployed domain).

### Facebook Login

1. developers.facebook.com → **Create app** (Consumer).
2. Add the **Facebook Login** product and these **Valid OAuth Redirect URIs**:
   `http://localhost:4000/api/v1/auth/facebook/callback` and
   `https://<production-domain>/api/v1/auth/facebook/callback` (or set `FACEBOOK_REDIRECT_URI`).
3. App settings → Basic: copy the **App ID** and **App Secret** into `FACEBOOK_APP_ID` and
   `FACEBOOK_APP_SECRET`, and set `WEB_ORIGIN` to the site the browser should return to.
4. The API runs the authorization-code flow itself: it checks the `state` cookie, exchanges the code with
   the app secret, validates the token with `debug_token` (valid, issued to this app, same user), then
   reads `id, name, email` with an `appsecret_proof`. Only then does it link or create the account and set
   an httpOnly `lz_session` cookie (HS256, 30 days, SameSite=Lax, Secure in production). No Facebook
   token is stored and no profile data from the browser is trusted.
5. Accounts are matched by Facebook id, then by email. If Facebook shares no email, the browser returns
   to `/login?oauth=email` rather than creating an incomplete account.

### Email

Verification and password-reset codes are sent by Neon Auth. Development uses its built-in sender; for
production configure **custom SMTP** (Neon console → Settings → Better Auth → email provider) with a
verified sender so codes actually arrive. The API only sends the optional welcome email through Resend
when `RESEND_API_KEY` and `EMAIL_FROM` are set; a rejected message is logged without the address and
never blocks sign-up.

## Verify

```powershell
pnpm lint; pnpm typecheck; pnpm test
pnpm --filter @lazaada/web test:e2e   # Playwright (starts both servers if needed)
```

## Performance

- **Feed cache.** `GET /products` caches only currency-independent card data (prices as base-minor strings)
  in Redis under `feed:<version>:<sha1(query)>`, 60s TTL. Conversion happens per request, so one entry
  serves every shopper (all prices are US dollars). Admin and review writes bump `feed:ver`, which invalidates every entry.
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

- Every amount is an integer of US cents (`*_minor`, BIGINT). Never a float.
- `convertMinor` in `packages/shared/src/money.ts` is the only place money is multiplied.
- The API formats every amount (`Intl.NumberFormat`); the client only prints strings.
- Orders freeze `display_currency` and `fx_rate_scaled` at placement.
- Everything is US dollars. Supplier prices in EUR, GBP, CNY or GHS are converted to dollars by the sourcing engine (`modules/sourcing/fx.ts`).
