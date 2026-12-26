# Launch dashboard

Designated studio operators can open **Usage → Manage workspaces → Launch dashboard** or visit `/operator/launch`. The same operator check protects the page, stylesheet and cost form on every request. To grant operator access, follow [Usage and studio administration](../README.md#usage-and-studio-administration).

Start with trial conversion and current paid access. Open any item under **Needs attention** to jump to the workspace or pending request in Studio admin. This screen never exposes client lists, scripts, voice samples, review URLs or payment credentials.

## What the numbers mean

| Metric | Counting rule |
| --- | --- |
| Trial conversion | Workspaces with a retained trial record and at least one verified subscription purchase divided by all recorded trials. A canceled subscriber still counts as a conversion. Manual activations, credit packs and test payments do not count as purchases. |
| Open trials | Workspaces with time left and no current paid subscription. Expired access excludes current subscribers. Legacy workspaces with no trial record are outside the trial counts. |
| Paid now | Current, unexpired paid subscription access, including processing status while the confirmed period remains valid. |
| Gross payments | All recorded USD payments before fees or refunds. Smart 1 Suite via EDISON counts verified receipts once per purchase and covered period, including renewals. If direct Stripe is enabled for other workspaces, the dashboard includes verified live checkouts only. Stripe renewal invoice amounts are unavailable in the local ledger. A checkout link, an open order or a sync request never counts as revenue. |
| Spot delivery | Current saved spot versions, recorded versions, approvals and approved versions downloaded through public review links. Each version counts once even across repeated requests or collection ZIPs. Public downloads start at rollout. The server must finish a full response. Previews, partial responses, headers and internal producer exports are excluded. A response does not establish who received the file or whether they saved it. |
| First review link | Time from trial signup to the first individual or collection link created, including links created by approval email. The median uses only workspaces that created one. Sharing activity begins with new trial signups after rollout. The review link may still be unsent. |
| Repeat use | New trials that saved at least two distinct spots after rollout. A linked revision does not count as a second commercial. |
| AI activity | Select 7, 30 or 90 UTC calendar days, including today. Writing covers metered script batches and metered research. Voice covers metered audio generation, including Edison Voice. Failed provider attempts count when they consume an allowance. Storage includes saved takes and private previews. |

The dashboard keeps a trial's starting time when access is manually granted. For trials already present on rollout, it derives the start from the 15-day trial end. A manually activated workspace whose trial record had already been removed cannot be reconstructed and stays outside historical trial conversion.

## Follow-up and cost settings

**Needs attention** prioritizes open plan requests, EDISON connections 12 minutes or more behind, payment problems, audio storage at or above 90%, active accounts with no remaining attempts for either AI tool, trials ending within three days and new trials with no review link after two days. Account alerts lead to Studio admin. Review pending manual signup requests in Studio admin as usual.

To estimate AI production costs, open **Advanced options → Cost assumptions**. Enter average writing and voice costs per metered attempt in USD, using up to six decimal places. Include failed attempts when calculating your averages. Both inputs are required. Until you supply them, the dashboard shows **Set rates**. Rates are shared by operators, affect every period, and never change customer billing, quotas or provider settings. This estimate excludes storage, mail and other costs. Changing assumptions does not change verified payment figures.

## Operation and checks

The page reads one server-rendered snapshot of the local workspace database. **Refresh** preserves the selected period. The timestamp is in UTC. If connectivity drops, the loaded page remains as of its timestamp. Returning from an interruption or restoring provider sync requires a new snapshot. The AI chart has at most 90 stacked bars, with an exact daily table in the disclosure below. Four progress bars compare spot stages. Mobile uses a single column after the summary. No polling, chart library, extra analytics service or per-client event payloads are needed.

The launch tables retain trial timestamps, first-link and download timestamps per spot, the tracking start and shared rate assumptions. Reopening a database preserves these records. The dashboard adds no raw-data export. Use **Daily totals** and the browser print function for internal reporting.

Run `node --test saas/launch.test.js saas/operator.test.js saas/suite.test.js saas/delivery.test.js saas/approvals.test.js` for the targeted checks.
