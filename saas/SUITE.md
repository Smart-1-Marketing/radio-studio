# Connect Radio Studio to Smart 1 Suite through EDISON

Radio Studio handles sign-in, team membership, commercials, trials and daily allowances. Smart 1 Suite hosts checkout and manages payments and cancellations. EDISON controls the offers, verifies Suite payments and shows aggregate workspace usage. The connection gives staff no Radio Studio session or access to client lists, scripts, review links or recordings.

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

## Verify a purchase

Start in **Billing**. Pay with the linked email within the displayed checkout window. Reload Billing after confirmation. Opening a link or returning from Suite grants nothing. EDISON checks the linked contact, selling location, price revision, item, window and exact successful live USD payment. A receipt can fund a single purchase. Test transactions grant nothing. Existing subscriptions stay bound to the original Suite price and subscription when prices change.

The EDISON scheduler runs about every five minutes and checks up to 50 workspaces per pass. Active subscriptions are checked hourly and near renewal. A failed verification cannot extend a paid period. If synchronization stalls for 12 minutes, new purchases pause. Owners retain read access after expiration.

## Handle exceptions

- Use **Check now** in EDISON for pending payments. If someone has paid, verify their Suite record before asking them to retry. Late, ambiguous, refunded and mismatched payments require manual review. Refunds after a pack has been granted require a separate adjustment. An abandoned subscription checkout can take about an hour to clear.
- After an EDISON signing change or interrupted pairing, choose **Create reconnection code** in Studio admin. Repeat the pairing steps for the same verified contact and selling location. The old signing identity stops working. Existing payment history, active subscriptions and pending orders remain intact.
- To disconnect, finish pending checkouts and cancel subscriptions in Suite. Wait for confirmation before using **Disconnect workspace** in Studio admin. The next EDISON check removes the local dashboard entry. Disconnecting alone never cancels a charge.
- Run `npm run test:saas` for offline coverage. Check the owner and member experience, paid and unpaid trial expiry, receipt retries, renewal, cancellation and reconnection before enabling live offers.
