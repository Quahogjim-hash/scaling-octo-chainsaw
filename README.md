# Hivemind 4 — One mind. Four digits.

A daily group focus ritual. Every day at the group's set time, members open the app and press and hold a glowing orb for 60 seconds. Each hold becomes a "pulse". When the window closes, the pulses are combined with fresh server randomness (SHA-256) into one shared 4-digit number. The group owner enters the real draw result, and the app keeps an honest track record (straight hits and box hits).

**Positioning: entertainment, not prediction.** The app says this clearly on every screen. Keep it that way. It protects you with the app stores, payment processors and state gambling laws.

## Stack
| Layer | Tech |
|---|---|
| Front end | Vanilla JS PWA (installs to the home screen). No build step. |
| Backend | Supabase: Postgres, anonymous auth, Row Level Security, Realtime |
| Hosting | Netlify, Vercel, Cloudflare Pages or GitHub Pages (any static host) |
| Social | Open Graph + Twitter/X card tags, a 1200×630 `og-image.png`, Web Share invite links (`?join=CODE`) |

## Launch states (13)
FL Pick 4 · TX Daily 4 · NY Win 4 · PA Pick 4 · IL Pick 4 · OH Pick 4 · GA Cash 4 · NC Pick 4 · MI Daily 4 · NJ Pick-4 · VA Pick 4 · IN Daily 4 · MD Pick 4

To add a state, add it to `STATES` in `app.js` **and** to the `state in (...)` check in the migration.

## What's live
- **Backend:** Supabase project `nkemjpghqwhibaieakml` in the free org "Sully's Apps", `hm4_*` tables and RPCs. Identity is a random device token, so no Supabase Auth settings are needed.
- **Payments:** PayPal subscription, 7-day free trial then $14.99/mo (edge function `hm4-paypal`). It needs the secrets `PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET` from a **Live** PayPal developer app on a Business account. The product, plan and webhook are created automatically on first load. The old Stripe setup is retired.
- **Webhook:** edge function `hm4-stripe-webhook`, which activates, renews and cancels Premium. It needs the secret `HM4_STRIPE_WEBHOOK_SECRET` set in Supabase → Edge Functions → Secrets (project nkemjpghqwhibaieakml). The value is the signing secret of the "Hivemind 4 Premium" endpoint in Stripe → Developers → Webhooks.

- **Hive Oracle (Premium):** edge function `hm4-oracle` calls Kimi K3 (`api.moonshot.ai`), caching one reading per group per day in `hm4_oracles`. It needs the secret `HM4_KIMI_API_KEY`. Optional overrides: `HM4_KIMI_MODEL` and `HM4_KIMI_URL`.

- **Accounts:** the Hive Key (`HIVE-XXXXX-…`) is a 100-bit recovery code; only its hash is stored. Using it on another device merges that device's groups and Premium into the account. Wrong guesses are limited to 10 per hour per device.
- **Promo team:** edge function `hm4-promo`, run 3x a day by `.github/workflows/promo.yml`. See that file for the keys it uses.

## Deploy the site (static)
- GitHub Pages: push this folder to a repo and turn on Pages (from the `main` branch, at the root).
- After that, replace `https://YOUR-DOMAIN.com/` in `index.html` with the real URL so link previews show the image.

## Security model
- Clients can't read or write tables directly. Every call goes through `hm4_*` security-definer RPCs, keyed by a hashed device token, that check membership and the time window.
- Pulses are only accepted while the window is open (server time, group timezone), with a limit of 20 per person per day.
- `reveal_draw` is idempotent, so the first call after the window closes creates the number and everyone gets the same row.
- The owner is the only one who can enter official results or change the focus time.
- All of this was tested against Postgres 16: non-members see nothing, and early reveals, late pulses and direct inserts are all blocked.

## Monetization (keep it clean)
- Free: run 1 group, join any number of groups, daily sessions, history.
- Premium ($2.99/mo, live): unlimited groups and a ★ badge. Ideas for next: orb themes, streaks, midday sessions.
- Ads on the history screen.
- **Never** take a cut of ticket money, collect pool funds or sell tickets. That's regulated lottery activity.

## Legal checklist before launch
- 18+ gate and disclaimer (built in). Some states require 21+ for lottery-related promotion, so check yours.
- 1-800-GAMBLER responsible-gaming link (built in, in the footer).
- Don't use state lottery logos or trademarks.
- Get a quick review by a lawyer before paid marketing, especially if you add any money features.
