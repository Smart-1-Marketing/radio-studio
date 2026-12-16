# Connect Radio Studio to Smart 1 Suite through EDISON

Radio Studio handles sign-in, team membership, commercials, trials and daily allowances. Smart 1 Suite hosts checkout and manages payments and cancellations. EDISON controls the offers, verifies Suite payments and shows aggregate workspace usage. Pairing alone gives staff no Radio Studio session or access to client lists, scripts, review links or recordings.

## Enable a pilot

1. Deploy both services. On Radio Studio use Node 24, persistent workspace storage and the [studio operator setup](../README.md#usage-and-studio-administration). Leave direct Stripe off for a Suite-only rollout. EDISON uses its existing signing configuration, background scheduler and Suite selling location. Keep its secrets on EDISON. No Suite credentials belong on the Radio Studio service.
2. In [EDISON Product subscriptions](https://smart1.agency/tools/subscriptions/#radio-studio), open **Set prices and review checkout links**. Enter the approved USD prices. There are no default prices. Create or link a distinct Suite product and price for each offer. Test the hosted checkout for one item at the exact amount, then publish it. Keep the checkout unpublished if the amount, currency, taxes or terms differ. Discounts and separate invoice payments cannot activate a workspace here.
3. Confirm the workspace owner independently, obtain permission to connect the workspace and verify a single matching primary contact in the selling location. Check for any existing subscription first. This flow covers new purchases only. Each Suite contact can link to one workspace. A direct Stripe customer or an outstanding manual request prevents pairing.
4. In Radio Studio **Usage → Manage workspaces**, expand **Connect EDISON and Smart 1 Suite** for the correct workspace and create a code. Treat the code like an administrator credential. Paste it only into **Link a workspace** on the EDISON page with the exact owner email. It expires in ten minutes. Radio Studio stores the code hash and pins the workspace signing identity on first use.
5. Verify the workspace name and number in EDISON. The owner can now visit **Billing** to see the published prices and linked email. Permanent pilot access is preserved. Owners can buy packs only for enabled AI tools. The normal 15-day trial never charges a card.

| Plan key | Benefit | Billing |
| --- | --- | --- |
| `radio-studio-monthly` | Workspace production access | Monthly |
| `radio-studio-writing` | Five additional script batches | Once |
| `radio-studio-render` | Five additional voice attempts | Once |

## Optional EDISON sign-in for staff

An owner or teammate with an existing Radio Studio account and a personal EDISON account at the same email address can link them. A Smart 1 Suite billing contact, a shared EDISON login or an invitation alone cannot sign anyone in. Studio operators use their Radio Studio password.

1. Sign in to Radio Studio with your password. Open **Security → EDISON sign-in**, confirm your Radio Studio password and select **Link EDISON account**.
2. Check the email on the EDISON confirmation screen before continuing. Only approve links you started yourself. Return to **Security** to check the linked email.
3. Sign out of Radio Studio. Choose **Continue with EDISON** and confirm the same account. Your existing workspace role, trial, usage and billing permissions still apply. Sign out of both apps on a shared device.

EDISON shares a stable account identifier and your email only after approval. A one-minute code can be exchanged once, using a secret held by the browser that started the request. The Radio session lasts up to an hour. EDISON checks for suspension and forced sign-out at each exchange. To stop an existing session immediately, disconnect the personal link in **Security** or remove the teammate in **Team**. Resetting the Radio Studio password also clears the personal link. Your password still works if EDISON is unavailable.

The option appears after the first signed pairing or sync that advertises sign-in. Both apps must use their configured production addresses. Local, preview and custom domains have no callback. No additional secrets are needed. Reconnecting the workspace, disconnecting it or rolling back the sign-in capability clears its personal links. Each person must opt in again.

## Verify a purchase

Start in **Billing**. Pay with the linked email within the displayed checkout window. Reload Billing after confirmation. Opening a link or returning from Suite grants nothing. EDISON checks the linked contact, selling location, price revision, item, window and exact successful live USD payment. A receipt can fund a single purchase. Test transactions grant nothing. Existing subscriptions stay bound to the original Suite price and subscription when prices change.

The EDISON scheduler runs about every five minutes and checks up to 50 workspaces per pass. Active subscriptions are checked hourly and near renewal. A failed verification cannot extend a paid period. If synchronization stalls for 12 minutes, new purchases pause. Owners retain read access after expiration.

## Handle exceptions

- Use **Check now** in EDISON for pending payments. If someone has paid, verify their Suite record before asking them to retry. Late, ambiguous, refunded and mismatched payments require manual review. Refunds after a pack has been granted require a separate adjustment. An abandoned subscription checkout can take about an hour to clear.
- After an EDISON signing change or interrupted pairing, choose **Create reconnection code** in Studio admin. Repeat the pairing steps for the same verified contact and selling location. The old signing identity stops working. Existing payment history, active subscriptions and pending orders remain intact.
- To disconnect, finish pending checkouts and cancel subscriptions in Suite. Wait for confirmation before using **Disconnect workspace** in Studio admin. The next EDISON check removes the local dashboard entry. Disconnecting alone never cancels a charge.
- Run `npm run test:saas` for offline coverage. Check the owner and member experience, paid and unpaid trial expiry, receipt retries, renewal, cancellation and reconnection before enabling live offers.

## Public trial verification

The registered Radio origin checks EDISON’s fixed `/account/radio/trial` endpoint with OPTIONS, cached for one minute. Other origins, including local builds, use the manual invitation queue. No additional secret or billing configuration is required. Routing is separate from pairing, linking staff accounts, recovery and payment reconciliation.

Radio sends only a random 256-bit one-use ticket to EDISON in a server POST. EDISON calls the fixed Radio `/trial/dispatch` endpoint within 30 seconds to retrieve the address and code, then uses the Smart 1 Suite email channel. Suite can create or match a contact. The message is fixed, with no caller-supplied body or links. Never log request bodies or response data on either route. Radio stores a keyed digest and activates the code only after EDISON confirms acceptance. A rejected or unconfirmed send disables automatic signup briefly. The code entry page also offers manual invitations.

The ticket and verification key are process-local. Keep the pilot on one Radio instance. A multi-instance rollout needs shared atomic claims and shared rate limits. Confirm the public demo, signup page, unauthenticated callback rejection and manual invitation flow without sending email. Use only an authorized test mailbox to check actual delivery.
