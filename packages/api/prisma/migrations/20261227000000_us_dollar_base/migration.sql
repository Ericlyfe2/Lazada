-- US dollar base: Lazaada stores, charges and pays out in US dollars (cents) from here on.
--
-- Until now every amount was stored in Ghana cedi pesewas (1/100 GHS). This migration is the one-off conversion engine:
-- it converts every stored amount to cents at ONE rate (the newest GHS->USD row in fx_rates, or 0.0818 when there is none),
-- keeps the order/payment/refund relationships consistent, and records what it did. It is additive in shape (new nullable
-- address columns, new defaults, one bookkeeping table) and keeps a full copy of every converted row before changing it,
-- in the separate schema "ghs_backup" (Prisma ignores it), so the conversion can be reversed by hand.
-- On a database with no data (a fresh install, CI) every statement below changes zero rows.

-- US addresses: apartment/suite line and ZIP code. Older rows keep NULL.
ALTER TABLE "addresses" ADD COLUMN "line2" TEXT, ADD COLUMN "postal_code" TEXT;

-- New defaults: everything new is in US dollars.
ALTER TABLE "users" ALTER COLUMN "display_currency" SET DEFAULT 'USD';
ALTER TABLE "products" ALTER COLUMN "base_currency" SET DEFAULT 'USD';
ALTER TABLE "payment_attempts" ALTER COLUMN "currency" SET DEFAULT 'USD';
ALTER TABLE "financial_ledger_entries" ALTER COLUMN "currency" SET DEFAULT 'USD';

-- Bookkeeping: one row, written once, says when and at what rate the data was converted.
CREATE TABLE "usd_conversion" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "rate_scaled" BIGINT NOT NULL,
    "rate_source" TEXT NOT NULL,
    "converted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rows_converted" JSONB NOT NULL DEFAULT '{}',
    CONSTRAINT "usd_conversion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "usd_conversion_single_row" CHECK ("id" = 1)
);

CREATE SCHEMA IF NOT EXISTS "ghs_backup";

-- round(x * rate / 1e8), half away from zero, exact (numeric), NULL stays NULL
CREATE FUNCTION pg_temp.usd(x BIGINT, r BIGINT) RETURNS BIGINT LANGUAGE sql IMMUTABLE AS
$f$ SELECT CASE WHEN x IS NULL THEN NULL ELSE round(x::numeric * r::numeric / 100000000)::bigint END $f$;

-- Converts the money keys of one pricing rule (a JSON object). "Round up to a multiple of" cannot be zero.
CREATE FUNCTION pg_temp.usd_rule(rule JSONB, r BIGINT) RETURNS JSONB LANGUAGE plpgsql IMMUTABLE AS
$f$
DECLARE k TEXT; out JSONB := rule;
BEGIN
  IF rule IS NULL OR jsonb_typeof(rule) <> 'object' THEN RETURN rule; END IF;
  FOREACH k IN ARRAY ARRAY['fixedMarkupMinor','minProfitMinor','defaultShippingMinor','fixedFeeMinor','minRetailMinor','maxRetailMinor'] LOOP
    IF jsonb_typeof(out -> k) = 'number' THEN out := jsonb_set(out, ARRAY[k], to_jsonb(pg_temp.usd((out ->> k)::bigint, r))); END IF;
  END LOOP;
  IF jsonb_typeof(out -> 'roundToMinor') = 'number' THEN
    -- "whole cedi" (100 pesewas) is about 8 cents; snap down to a step a shopper would recognise: 1, 5, 10, 25, 50 or 100 cents
    out := jsonb_set(out, ARRAY['roundToMinor'], to_jsonb((SELECT COALESCE(max(step), 1) FROM unnest(ARRAY[1,5,10,25,50,100]) AS step
      WHERE step <= pg_temp.usd((out ->> 'roundToMinor')::bigint, r))));
  END IF;
  RETURN out;
END
$f$;

DO $conv$
DECLARE
  r BIGINT;           -- US dollars per 1 GHS, x 1e8
  src TEXT;
  t TEXT;
  n BIGINT;
  counts JSONB := '{}';
  gbp BIGINT;         -- GBP per 1 GHS, x 1e8 (to derive GBP per USD)
BEGIN
  SELECT rate_scaled, 'fx_rates ' || to_char(fetched_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    INTO r, src FROM fx_rates WHERE base = 'GHS' AND quote = 'USD' ORDER BY fetched_at DESC, id DESC LIMIT 1;
  IF r IS NULL OR r <= 0 THEN r := 8180000; src := 'built-in fallback 0.0818'; END IF;

  -- 1. a full copy of every table we are about to change
  FOREACH t IN ARRAY ARRAY['products','product_variants','cart_items','orders','order_items','shipments','payouts','payments',
    'payment_events','refunds','payment_attempts','financial_ledger_entries','flashcoin_payments','supplier_offers',
    'supplier_price_calcs','supplier_fx_rates','sourcing_settings','suppliers','users'] LOOP
    EXECUTE format('CREATE TABLE ghs_backup.%I AS TABLE public.%I', t, t);
  END LOOP;

  -- 2. catalogue
  UPDATE products SET price_minor = pg_temp.usd(price_minor, r), compare_at_minor = pg_temp.usd(compare_at_minor, r), base_currency = 'USD';
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('products', n);
  -- a "was" price must stay above the price, whatever the rounding did
  UPDATE products SET compare_at_minor = NULL WHERE compare_at_minor IS NOT NULL AND compare_at_minor <= price_minor;
  UPDATE product_variants SET price_delta_minor = pg_temp.usd(price_delta_minor, r);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('product_variants', n);
  UPDATE cart_items SET unit_price_minor = pg_temp.usd(unit_price_minor, r);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('cart_items', n);

  -- 3. orders: lines first, then totals rebuilt from the converted lines so subtotal + shipping = total exactly
  UPDATE order_items SET unit_price_minor = pg_temp.usd(unit_price_minor, r);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('order_items', n);
  UPDATE orders o SET
    subtotal_minor = COALESCE((SELECT sum(i.unit_price_minor * i.qty) FROM order_items i WHERE i.order_id = o.id), pg_temp.usd(o.subtotal_minor, r)),
    shipping_minor = pg_temp.usd(o.shipping_minor, r),
    display_currency = 'USD', fx_rate_scaled = 100000000;
  UPDATE orders SET total_minor = subtotal_minor + shipping_minor, display_total_minor = subtotal_minor + shipping_minor;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('orders', n);

  -- 4. money that mirrors an order's total follows the new total; anything else (partial refunds, odd amounts) converts at the rate
  UPDATE payments p SET amount_minor = CASE WHEN b.amount_minor = bo.total_minor THEN o.total_minor ELSE pg_temp.usd(b.amount_minor, r) END
    FROM ghs_backup.payments b, ghs_backup.orders bo, orders o
    WHERE b.order_id = p.order_id AND bo.id = p.order_id AND o.id = p.order_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('payments', n);
  UPDATE payment_attempts a SET amount_minor = CASE WHEN b.amount_minor = bo.total_minor THEN o.total_minor ELSE pg_temp.usd(b.amount_minor, r) END, currency = 'USD'
    FROM ghs_backup.payment_attempts b, ghs_backup.orders bo, orders o
    WHERE b.id = a.id AND bo.id = a.order_id AND o.id = a.order_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('payment_attempts', n);
  UPDATE payment_events e SET amount_minor = CASE WHEN b.amount_minor = bo.total_minor THEN o.total_minor ELSE pg_temp.usd(b.amount_minor, r) END
    FROM ghs_backup.payment_events b, ghs_backup.orders bo, orders o
    WHERE b.id = e.id AND bo.id = e.order_id AND o.id = e.order_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('payment_events', n);
  UPDATE refunds f SET amount_minor = CASE WHEN b.amount_minor = bo.total_minor THEN o.total_minor ELSE pg_temp.usd(b.amount_minor, r) END
    FROM ghs_backup.refunds b, ghs_backup.orders bo, orders o
    WHERE b.id = f.id AND bo.id = f.order_id AND o.id = f.order_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('refunds', n);
  UPDATE financial_ledger_entries l SET amount_minor = pg_temp.usd(l.amount_minor, r), currency = 'USD';
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('financial_ledger_entries', n);

  -- 5. shops' money
  UPDATE shipments SET commission_minor = pg_temp.usd(commission_minor, r);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('shipments', n);
  UPDATE payouts SET amount_minor = pg_temp.usd(amount_minor, r);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('payouts', n);

  -- 6. Flashcoin quotes: "cedis per FLASH" becomes "dollars per FLASH"
  UPDATE flashcoin_payments SET rate_scaled = pg_temp.usd(rate_scaled, r);

  -- 7. sourcing: costs stay in the supplier's own currency; everything we computed is now in dollars
  UPDATE supplier_offers SET shipping_minor = pg_temp.usd(shipping_minor, r), landed_minor = pg_temp.usd(landed_minor, r), retail_minor = pg_temp.usd(retail_minor, r);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('supplier_offers', n);
  UPDATE supplier_price_calcs SET fx_scaled = pg_temp.usd(fx_scaled, r), landed_minor = pg_temp.usd(landed_minor, r),
    retail_minor = pg_temp.usd(retail_minor, r), profit_minor = pg_temp.usd(profit_minor, r);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('supplier_price_calcs', n);
  UPDATE supplier_fx_rates SET rate_scaled = pg_temp.usd(rate_scaled, r);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('supplier_fx_rates', n);
  INSERT INTO supplier_fx_rates (currency, rate_scaled, source) VALUES ('GHS', r, 'conversion to US dollars (' || src || ')');

  -- pricing rules, global and per supplier, including the per-category/brand/product ones
  UPDATE sourcing_settings SET value = jsonb_set(value, '{rule}', pg_temp.usd_rule(value -> 'rule', r)) WHERE value ? 'rule';
  UPDATE sourcing_settings s SET value = jsonb_set(value, '{scopedRules}', COALESCE((
      SELECT jsonb_agg(CASE WHEN e ? 'rule' THEN jsonb_set(e, '{rule}', pg_temp.usd_rule(e -> 'rule', r)) ELSE e END ORDER BY ord)
      FROM jsonb_array_elements(s.value -> 'scopedRules') WITH ORDINALITY AS x(e, ord)), '[]'::jsonb))
    WHERE jsonb_typeof(value -> 'scopedRules') = 'array';
  UPDATE suppliers SET settings = jsonb_set(settings, '{rule}', pg_temp.usd_rule(settings -> 'rule', r)) WHERE settings ? 'rule';

  -- the Lazaada shop itself was created in Accra
  UPDATE sellers SET city = 'United States' WHERE is_platform AND city = 'Accra';

  -- 8. shoppers see dollars
  UPDATE users SET display_currency = 'USD' WHERE display_currency <> 'USD';

  -- 9. the storefront's own rate ledger is now "per 1 USD"; seed it from the old "per 1 GHS" rows so GBP/GHS lookups keep working
  SELECT rate_scaled INTO gbp FROM fx_rates WHERE base = 'GHS' AND quote = 'GBP' ORDER BY fetched_at DESC, id DESC LIMIT 1;
  IF gbp IS NOT NULL THEN
    INSERT INTO fx_rates (base, quote, rate_scaled, source, fetched_at)
      VALUES ('USD', 'GBP', round(gbp::numeric * 100000000 / r)::bigint, 'conversion to US dollars', now());
  END IF;
  INSERT INTO fx_rates (base, quote, rate_scaled, source, fetched_at)
    VALUES ('USD', 'GHS', round(10000000000000000::numeric / r)::bigint, 'conversion to US dollars', now());

  INSERT INTO usd_conversion (rate_scaled, rate_source, rows_converted) VALUES (r, src, counts);
END
$conv$;
