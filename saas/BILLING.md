# Stripe setup for Radio Studio workspaces

For Smart 1 Suite billing use the [EDISON setup](SUITE.md). The settings below apply only to unlinked workspaces.

The workspace service runs with `npm run saas`. The original commercial builder has a separate entry point. Keep `RADIO_STRIPE_MODE=off` for manual approvals. A blank or missing mode has the same effect.

## Prepare Stripe

1. Use an isolated studio installation, SQLite disk and Stripe sandbox for testing. Test purchases grant real workspace access and credits in that database. Use stub AI providers or an isolated test budget. The application rejects a change between test and live modes on a database that already has Stripe customers.
2. Create three active USD prices on the same Stripe account. Use a flat, fixed price, quantity one. The workspace subscription should be monthly with licensed usage. The two one-time prices should describe **5 script batches** and **5 voice attempts**. The dashboard displays amounts retrieved from Stripe. Existing orders stay bound to their original prices.
3. Enable card payments and configure the Stripe-hosted customer portal for payment method updates, invoices and cancellation at the end of the paid period. Disable plan and quantity changes. Use Stripe's standard Checkout and portal domains. This integration expects the exact price total, without discounts, adaptive pricing or additional taxes. Confirm applicable tax treatment before launch. Refunds and disputes require manual review and any credit adjustments must be handled separately.
4. Create a snapshot webhook endpoint on the Stripe account for `https://YOUR_WORKSPACE_HOST/billing/webhook`. Use the API version supported by the pinned Stripe SDK, currently `2026-11-18.endive`. Subscribe to these events.

| Purpose | Event types |
| --- | --- |
| Checkout | `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` |
| Access | `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed` |
| Renewal | `invoice.paid`, `invoice.payment_failed` |

## Configure the workspace service

Set these values together in the host's environment settings. Keep keys and signing secrets out of version control, client code and chat. Use the host’s public HTTPS origin as `RADIO_SAAS_URL` or leave it unset on Render to use the assigned URL.

| Setting | Value |
| --- | --- |
| `RADIO_STRIPE_MODE` | `test` on the isolated service or `live` on the production service |
| `STRIPE_SECRET_KEY` | Matching Stripe server secret key |
| `STRIPE_WEBHOOK_SECRET` | Signing secret from this endpoint, beginning with `whsec_` |
| `STRIPE_PRICE_MONTHLY` | Monthly plan price ID |
| `STRIPE_PRICE_WRITING` | One-time script pack price ID |
| `STRIPE_PRICE_RENDER` | One-time voice pack price ID |

Both pack prices are required. A workspace can buy a pack only when the corresponding provider is enabled and workspace production is available. The script writer requires `OPENAI_API_KEY`. Voice rendering requires `ELEVENLABS_API_KEY` and `RADIO_SAAS_VOICE_ID`. Use a voice licensed for all participating workspaces.

Run `npm run --silent saas:check-billing` in the service shell to verify mode and prices without creating a checkout. This check does not test webhook delivery or portal configuration.

Missing credentials or a key for the wrong mode prevents an explicitly enabled service from starting. If Stripe's price API is unavailable, the studio starts and retries price validation every minute. New checkout stays unavailable until prices validate. Existing billing records, the portal and the signed webhook remain connected. Restart after changing price IDs.

## Verify before launch

- Run `npm run test:saas` on Node 24. Tests use local substitutes for Stripe APIs and the Stripe SDK for webhook signatures.
- In the sandbox, sign in as an invited owner, confirm **Stripe test mode**, and check all prices. Use Stripe test cards to complete a subscription, abandon and resume a checkout, then buy each supported pack. Verify the credit balance in **Usage** and confirm the customer portal opens for that workspace only.
- Verify the webhook shows a successful delivery in Stripe. Redeliver the event and confirm each pack is credited once. A browser return URL alone never grants credits or access.
- Test payment failure, renewal and cancellation. The app checks the current subscription and paid invoice. A draft or open renewal cannot extend the last confirmed paid period. Use **Check payment status** to recover missed notifications. The button queries Stripe for this workspace's open checkouts and current subscription.
- Resolve any pending manual requests before enabling online checkout for the same items. A pending manual request blocks a duplicate purchase. New manual requests are disabled while Stripe is enabled.
- Configure a separate live webhook, live prices and live credentials after confirming the amounts and cancellation policy. The host must use HTTPS. Monitor webhook failures and retry failed deliveries from Stripe.

Changing the app mode to `off` stops online checkout and webhook processing. It does not cancel subscriptions in Stripe. Manage any existing subscriptions in Stripe and reconcile payments when restoring service.
