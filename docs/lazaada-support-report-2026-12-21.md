# Lazaada customer support: delivery report (2026-12-21)

Built locally from the "Customer support, live chat, WhatsApp and telephone" brief. **Not committed, not deployed, and
nothing was changed on the live site or the live database.**

Official number everywhere: **+1 (571) 504-1126**, WhatsApp `https://wa.me/15715041126`, call `tel:+15715041126`
(one source: `packages/shared/src/support.ts`).

## 1. Built and tested

| Area | What works |
|---|---|
| Entry points | `/support` (open to guests), floating Help button (hidden on checkout, payment, admin and sign-in pages; sits above the phone tab bar and product buy bar), Help in the header, footer number, help links on the account page and profile, cart, checkout, order list, order receipt and order tracking ("Get help with this order"), wallet and product pages. Three options: Chat with us, WhatsApp, Call, with the brief's wording. |
| Live chat | Stored in the database; nothing is lost on reload. Each message has a client id, so a retry or double tap is saved once. Sent / Delivered / Read receipts, typing indicator, photos and PDFs up to 3 MB (checked by content, not file name), close, reopen, 1–5 rating. A message sent offline is kept with Retry. |
| Guests | Name and email, a hidden bot trap, an httpOnly cookie, and a reference + 8-character code to continue from another browser. |
| Tickets | References `LZD-SUP-000001…`, 12 categories, statuses Open / In progress / Waiting for customer / Waiting for support / Resolved / Closed, priorities Low–Urgent. Automatic reply: "Thank you for contacting Lazaada Support. Your message has been received. Your reference is LZD-SUP-…". Outside hours it adds "Our support team is currently unavailable. Send us a message and we will get back to you." |
| Admin > Customer Support Centre | Figures from the database (open, unassigned, waiting, unread, average first response and resolution, satisfaction). Inbox with filters, channel and search (name, email, username, wallet ID, reference). Workspace: reply or internal note (staff only, kept out of the audit log), saved replies, assign, status, priority, category, read-only customer context (account, orders, payment and delivery status, other conversations, activity). |
| Support settings | Hours by day, time zone, holidays, messages, escalation (unassigned + waiting longer than N minutes goes to High once), saved replies, channel status with the missing variable names, agents' workload, notification delivery log with "Retry waiting now". |
| Notifications | In-app bell for customers and staff; sound with on/off, volume and preview; browser push and email go through a delivery queue (Pending → Sent / Retrying / Failed / Expired, 5 tries over about 2½ hours). |
| Money safety | Support has `support:manage` only. Tests confirm a support agent is refused for wallet adjustment, marking paid and refunds. The support screens have no money buttons. USD order totals and the GH₵ record-only wallet are unchanged. |
| Security | Every admin route needs `support:manage`; customers see only their own conversations (others give 404); inputs validated; message text is rendered as text (no HTML); attachments served with `nosniff`, `no-store` and a sandbox policy; webhook signatures checked; provider keys only on the server; microphone and Twilio connections allowed only when calling is set up. |

**Tests (all on a throwaway database):** shared 62, web unit 13, API 730 (22 of them new support tests), Playwright 87
(4 new support tests: member ↔ agent with the agent's alert, read receipts, internal note, the customer's bell
notification, typing, sign out and back in, resolve and rating; offline send saved once; guest widget with minimise;
a second customer refused another's conversation by link and kept out of the staff inbox), with the browser console
watched in each. Type-check and lint clean, production build passes.

Found and fixed while testing: retrying a note re-sent it as a reply; a failed upload could retry as text; minimising
the widget lost the conversation; outside hours the greeting was replaced; cramped agent workspace on laptops; and
signing out made the site fetch signed-in data once more (401s in the console). That last one predates this work.

## 2. Built, waiting for your keys (add them in Vercel → Settings → Environment Variables)

| Channel | Variables | Then |
|---|---|---|
| Browser push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Make a pair with `npx web-push generate-vapid-keys`. |
| Email | `RESEND_API_KEY`, `EMAIL_FROM` (already used by the shop) | Nothing else. |
| WhatsApp Business (Meta Cloud API) | `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`; optional `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANGUAGE` | The number must be registered to the WhatsApp Business Platform. In Meta, set the webhook to the URL shown in Support settings and subscribe to `messages`. Replies after 24 hours need an approved template. |
| Calling from the website (Twilio) | `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_TWIML_APP_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_CALLER_ID`, `APP_ORIGIN` | Set the TwiML app's Voice URL to the one shown in Support settings. Calls go only to +1 (571) 504-1126. |
| Scheduled retries | `CRON_SECRET` (still missing from before) | Without it, waiting deliveries are retried only when staff press "Retry waiting now" or the next alert goes out. |

Until these are set, the site says the channel isn't set up. It never pretends to send. The WhatsApp link and the
`tel:` link work now without any keys.

## 3. Not verified

- Real Meta, Twilio, push services and Resend: tested only against local stand-ins and the libraries' own encoders.
- Whether a phone actually shows a push or plays a sound. "Sent" means the provider accepted it.
- Load beyond a few people at once. The live site was not load-tested.

## 4. Not built

- SMS.
- Instant (socket) delivery. Vercel functions cannot hold connections, so chat checks for new messages every 3 seconds
  (every 15 seconds in a background tab). This works, but it is not instant.
- Automatic merging of a WhatsApp number with an account. Staff can link one by hand only when the account's phone
  number matches.
- Call recording and voicemail.

## 5. Deploying

Two additive migrations: `20270401000000_support_centre` (new tables, new enum values, new nullable columns, a
sequence) and `20270401000100_support_status_backfill` (old "answered" tickets become "waiting for customer"). Vercel
applies them on build. Nothing is dropped. Old tickets keep their messages and get references in order.
