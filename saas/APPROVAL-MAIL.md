# Automated review emails

On a saved recording, open **Client review**. Confirm the single recipient, then select **Send review**. The client email field uses a saved contact only when it contains one address. The recipient you enter applies to this one recording. The client profile stays unchanged.

This action creates a seven-day private link or reuses the active one without extending it. Anyone with the link can listen and respond. The first decision on the take wins, including decisions through a shared collection. The approved recording can be downloaded from the private page. Email automation starts from an individual spot. Collection sharing still uses the manual tools.

In **Advanced options** you can

- Choose one reminder after one, two or three days if the client has yet to respond. The default is off.
- Turn off the email to your own producer account when someone approves or requests changes.
- Turn off the separate email with the approved download link to the original recipient.

Email uses the station display name, tagline and accent captured when the review was created. Your logo appears on the private review page when configured. No attachments are included. Feedback text, scripts, client notes and contacts stay out of the message body. A producer must sign in to view feedback. Anyone with the link can stop follow-up client emails from the review page. **Stop scheduled emails** in the studio also cancels future producer notices. **Close review link** revokes the public URL. Already sent or in-flight messages cannot be recalled.

## Enable on the workspace service

### Smart 1 Suite through EDISON

The Smart 1 deployment selects this route with `RADIO_SAAS_SUITE_APPROVALS=1` on the registered Radio origin. EDISON uses its existing Suite sender and may create a contact for each recipient. The form tells producers before they send. This path uses no Resend or Suite credentials on the Radio host. The Suite sender needs contact access and permission to send email. Verify private link handling and tracking settings before client use.

Radio checks `OPTIONS /account/radio/review` on EDISON at startup and about once a minute. The form appears only after EDISON returns 204 and advertises POST. Until both releases are live, producers can use **Create review link → Draft email** or **Copy review link**. No message is routed to a different provider during an outage.

Radio offers EDISON a single-use ticket. For 30 seconds, only the service holding it can collect the recipient, template kind, public brand labels, spot number, expiry and client review code when needed. Radio rechecks access when EDISON redeems the ticket. EDISON builds the fixed email and its one Radio link. No script, recording or change request text is included. This protocol assumes the existing single Radio process with persistent storage.

**Delivery unconfirmed** means EDISON collected a message but Radio lacks a final confirmation. Check the recipient's Suite conversation before resending. Radio marks the handoff before releasing details and never retries after collection. This prevents duplicates if either service restarts. Trial verification, password recovery, account linking and billing are separate.

### Optional direct Resend sender

For a separate deployment, omit the Suite flag and set `RESEND_API_KEY` and `RADIO_APPROVAL_FROM`. Use an address on a verified Resend domain. Disable tracking for links and opens so the provider leaves private links intact. Use the public HTTPS origin for `RADIO_SAAS_URL` and preserve the workspace database on its persistent volume. The password reset sender on its own leaves approvals disabled.

## Delivery and operations

The initial send happens after the database commits. A background worker runs on startup and every 30 seconds in the same Radio Studio service. It checks the exact take, active link, decision, expiration, sending account, site origin and workspace access before sending. Temporary failures before Suite redemption and temporary Resend failures retry after one, five and thirty minutes. Resend retries use a stable idempotency key and message. Pending requests stay with their original sender. It stops after four attempts or twelve hours from the first attempt. A failed invitation cannot trigger a separate client download email. An overdue reminder is skipped once a decision is recorded.

Reload the spot to see the latest status. **Sent** means the provider accepted the message. Check the provider dashboard for delivery or bounce information. A sender outage pauses new mail. Re-enabling it resumes valid pending work on the next worker pass. A workspace can start up to 50 emailed reviews per rolling day and up to 10 for one recipient. One recipient is allowed per link. Close the review link and create a new one if you need to change the recipient.

The queue retains the delivery address, account address, title, branding snapshot, link digest and send times until the link expires or 24 hours after setup, whichever is later. The cleanup pass runs hourly. No extra copy of the review token or recording is stored in the queue. Do not log message payloads or private links.

## Verification

Run `node --test saas/suite-approval.test.js saas/approval-mail.test.js saas/handoff.test.js saas/approvals.test.js`. Tests inject a fake provider. For a real delivery check, use an authorized test mailbox and a synthetic spot. Confirm the sender and proof link, submit a decision and check the producer and client inboxes. Revoke the link and confirm access has closed.
