# Lazaada communications: WhatsApp Business, website calling, browser push, scheduled retries

Report date: 2026-12-21. Status: built and tested locally; not yet committed or deployed.
No secret values appear in this report.

## Where each channel stands

| Channel | Code | Server settings in Vercel | Can it be switched on? |
|---|---|---|---|
| Browser push | Done | VAPID keys and subject added (production, preview, development) | Yes, after deploy: Admin > Communications > Check connection, then Switch on |
| Scheduled retries | Done | CRON_SECRET **not added yet** (waiting for the owner's approval) | After CRON_SECRET is added and deployed |
| WhatsApp Business | Done | **None.** No WhatsApp Cloud API credentials exist anywhere | After the owner adds them |
| Website calling | Done | **None.** No Twilio credentials exist anywhere | After the owner adds them |

No channel is reported as working until a check against the real provider passes. Nothing was faked.

## How switching on works

1. The channel's server settings must all be present. Missing names are listed on its card; values are never shown.
2. A staff member with `settings:manage` presses **Check connection**. The check calls the provider:
   - WhatsApp: reads the phone number from Meta and the business account name.
   - Calling: reads the Twilio account and the TwiML app, whose Voice URL must point at this site.
   - Push: confirms the public key belongs to the private key.
   - Retries: confirms CRON_SECRET is set.
3. **Switch on** is allowed only in the 15 minutes after a passing check. A failed check switches the channel off.

Support agents can see this page but cannot check, switch or test anything.

## What was built

- **WhatsApp:**
  - Every outgoing message is recorded.
  - A send is retried automatically only when Meta clearly did not send it (unreachable, rate limit, temporary error), and waits as long as Meta asks.
  - A time-out, where Meta may already have sent it, is never repeated automatically. Staff check WhatsApp and press **Send again**.
  - The 24-hour window, opt-out and template rules are checked again on every attempt.
  - A test message sends the approved template.
  - Incoming messages keep arriving while sending is switched off.
- **Calling:**
  - Tokens last 10 minutes.
  - Each person can make at most 20 calls a day.
  - A call ends after 30 minutes.
  - "Connected" and the timer start only when support answers. Unanswered and rejected calls are reported.
  - Twilio's signatures are checked.
  - Calls are not recorded.
- **Push:**
  - Customers are asked for permission and are not asked again after refusing.
  - The browser subscription is stored, and expired subscriptions are removed.
  - Tapping a notification opens the right page.
  - Events that notify: support replies, wallet deposit and withdrawal decisions, payments confirmed by the provider, and password changes.
- **Retries:**
  - Waits are 1, 5, 15, 30 and 60 minutes by default. They can be changed in Support settings, and the number of waits sets the maximum number of tries.
  - When a provider says how long to wait, that time is used.
  - Each send is claimed by one worker only.
  - A send left half-finished is marked for a person to check, never resent.
  - Staff can cancel a waiting send.
- **Scheduled runs:**
  - The protected endpoint `/api/v1/internal/communications` handles them, one run at a time.
  - Every run is recorded.
  - Vercel's daily cron calls it.
  - A GitHub Actions workflow calls it every 5 minutes, once its two repository secrets are set.
  - It also runs while staff have the support inbox open.
- **Admin > Communications:**
  - The four channel cards.
  - Tests for each channel.
  - The retry queue, with **Send again** and **Cancel**.
  - The run history.

## Checks run

All on a throwaway database, dropped afterwards:
- Lint and type-checks: clean.
- Shared tests: 62 passed.
- Web unit tests: 13 passed.
- API tests: 739 passed, 9 of them new.
- Browser tests: 88 passed, 1 of them new.
- Production build: succeeded.

The provider tests use local stand-ins for Meta, Twilio and the push services. No real provider was contacted.

## What the owner needs to do

1. **Approve CRON_SECRET.** Adding it to Vercel also starts three daily jobs that cannot run today:
   - exchange-rate refresh;
   - payments maintenance;
   - supplier sync.

   A read-only check of the live database found nothing for the last two to act on today. The FX refresh will update the cedi prices shown each day. The same secret then goes into the GitHub repository secrets, together with SITE_URL.
2. **WhatsApp Business:**
   - In Meta, add WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_BUSINESS_ACCOUNT_ID, WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN to Vercel. Optionally add WHATSAPP_TEMPLATE_NAME.
   - Register the webhook address shown on the WhatsApp card.
3. **Calling:**
   - In Twilio, add TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET, TWILIO_TWIML_APP_SID, TWILIO_AUTH_TOKEN and TWILIO_CALLER_ID to Vercel.
   - Point the TwiML app's Voice URL at the address shown on the Calling card.
4. After deploying, open Admin > Communications. For each channel, press Check connection, then Switch on.
