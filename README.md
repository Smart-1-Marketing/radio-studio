# Smart 1 Radio Studio

An AI radio-commercial builder for Smart 1 Marketing. A client walks through seven stations — intake, brief, scripts, casting, listening room, playlist, approval — and comes out the other side with recorded :15 and :30 streaming-radio spots, matching companion banners, everything archived in Cloudinary, and an opportunity created in GoHighLevel.

## The seven stations

| Dial | Station | What happens |
|---|---|---|
| 88.1 | **Setup** | Client, email, Smart 1 team member, project, home page, landing page, promotion. Brandfetch fills in the business name, logo and colors from the web address. Optionally start from a previous playlist's settings. |
| 91.3 | **Brief** | OpenAI reads the home page, the landing page and the promotion notes *while* the client picks a tone from fifteen radio buttons. Three tones come back marked as recommendations. |
| 94.7 | **Copy** | A matched :15 and :30 pair, written to the clock. Approve, reject, or say what to change — a change rewrites both lengths together. Companion-banner artwork and a casting suggestion start generating in the background the moment a tone is chosen. |
| 98.5 | **Cast** | Voice characteristics as radio buttons (voice, age, accent, energy, delivery), pre-selected from the AI's casting suggestion. ElevenLabs returns three matching voices with previews. Assign one per spot, or paste a specific ElevenLabs voice ID. |
| 101.9 | **Booth** | The listening room. One spot at a time: play the audio, look at the companion banner, approve it or try a different voice. Approved spots go to the playlist. |
| 105.3 | **Package** | Everything filed in Cloudinary under `client / project-date`, including the logo. The full project posts to GoHighLevel as an opportunity. |
| 108.1 | **Send** | Choose a reviewer, add comments, and the playlist goes out through the GHL approval webhook with every audio and banner link. |

Two more pages sit outside the wizard:

- **`/library.html`** — every saved playlist, searchable by client, business, project or team member. Expand any project to hear the spots.
- **`/diagnostics.html`** — live checks against all five services, a list of anything missing from the environment, webhook test buttons, and a rolling error log.

## The hardening pass

Fourteen things were added after the first build, in three groups.

**So it doesn't break**

- **Session recovery.** The project id lives in the URL (`#p=prj_…&s=3&t=upbeat`). Refresh, drop signal, close the tab — reopening the link puts you back on the same station with the same project. A link to a project that no longer exists falls back to a fresh start rather than an error.
- **A front door.** `STUDIO_PASSWORD` gates every `/api` route behind an HMAC-signed session cookie. Reviewers never need it: their link carries a per-project token instead, and that token only opens the read-only review page.
- **Runtime checking.** A `:15` that lands at 16.8s gets rejected by the ad server. Every render is measured; anything over the slot is flagged with how many words to cut, and one button rewrites it that much shorter and re-records. A read that runs long is **never** trimmed — that would clip a word — it comes back flagged instead.

**So it sounds like a commercial**

- **A pronunciation pass.** Phone numbers, web addresses, emails, prices, percentages, dates and everyday abbreviations are rewritten into spoken words before ElevenLabs sees them. `614-536-0768` becomes "six one four, five three six, zero seven six eight." Every substitution is shown to the client under "How it will be read," and any word can be overridden per project — useful for a business name TTS keeps mangling.
- **Music bed and mastering.** ffmpeg lays a bed underneath, ducks it out of the way of the read with a sidechain compressor, masters to −16 LUFS with a −1.5 dBTP ceiling, and pads to the exact slot length. Beds come from your own Cloudinary folder, so nothing unlicensed ships. If ffmpeg or the bed fails, the dry take still goes through — mastering never loses a render.
- **Direct editing.** Type into the script with a live words-to-clock meter that turns red as you cross the slot. A one-word change no longer needs a full regenerate.

**So the loop closes**

- **A real review page.** `/review.html` gives the client a branded page with every spot, script and banner, plus Approve and Request changes. Their decision comes back into the project, into the library, and out to a GHL webhook. Previously the approval went out and nothing ever came back.
- **Banner click-through.** The landing page URL now rides along on the banner and in the GHL payload.

**Smaller**

- One voice across the campaign by default, with an opt-out for a deliberately different character.
- Logo upload when Brandfetch has no record, so banners still get the client's mark.
- A disclaimer field that is read verbatim and counted against the word budget, so the rest is written shorter to make room.
- Full version history — every draft, rewrite, tighten and hand edit is kept and restorable.
- Interrupted jobs are marked on boot, so a restart mid-render shows a retry button instead of spinning forever.
- Approved tones and shipped voices are tallied; proven ones get marked in the picker and folded into the recommendations.

## Running it locally

```bash
npm install
cp .env.example .env     # then fill in the keys
npm run dev              # http://localhost:3000
```

Open `/diagnostics.html` first. Anything red there will fail mid-build.

## Environment

| Variable | Where to get it |
|---|---|
| `OPENAI_API_KEY` | platform.openai.com. Needs access to the chat model and `gpt-image-1` for banners. |
| `BRANDFETCH_API_KEY` | developers.brandfetch.com, Brand API. |
| `ELEVENLABS_API_KEY` | elevenlabs.io → Profile → API key. |
| `CLOUDINARY_CLOUD_NAME` / `_API_KEY` / `_API_SECRET` | Cloudinary console dashboard. |
| `GHL_OPPORTUNITY_WEBHOOK_URL` | GoHighLevel → Automation → Workflow → Inbound Webhook trigger. |
| `GHL_APPROVAL_WEBHOOK_URL` | A second inbound webhook, wired to an email/notification action. |
| `GHL_APPROVAL_RESPONSE_WEBHOOK_URL` | Optional third webhook, fired when the client approves or asks for changes. Falls back to the approval webhook. |
| `STUDIO_PASSWORD` | Pick one. Without it anyone with the URL can spend your API credits. |
| `SESSION_SECRET` | Any long random string. Render generates one for you via the blueprint. |
| `PUBLIC_URL` | Your Render URL. Review links are built from it. |

Optional: `OPENAI_MODEL`, `OPENAI_IMAGE_MODEL`, `ELEVENLABS_MODEL`, `CLOUDINARY_ROOT_FOLDER`, `CLOUDINARY_BED_FOLDER`, `AUDIO_POST_ENABLED`, `AUDIO_TARGET_LUFS`, `AUDIO_TRUE_PEAK`, `AUDIO_BED_DB`, `SESSION_DAYS`, `DATA_DIR`, `PORT`.

### Music beds

Upload licensed instrumental beds to the Cloudinary folder named in `CLOUDINARY_BED_FOLDER`. They appear as choices in the recording studio. Ten to fifteen seconds is enough — beds loop automatically to fill the slot. Nothing ships with the app, so you are never distributing music you do not have rights to.

## Deploying to Render from GitHub

1. Push this folder to a GitHub repo.
2. In Render, **New → Blueprint**, point it at the repo. `render.yaml` defines the service, the health check and a 1 GB disk mounted at `/var/data`.
3. Fill in the secret environment variables in the Render dashboard (the ones marked `sync: false`).
4. Deploy. Render runs `npm install` then `npm start`.

The disk matters: project and playlist records live in a JSON file at `DATA_DIR`. Without a mounted disk, a redeploy wipes the library. For heavier use, swap `src/services/store.js` for Postgres — every other file talks to it through the same four methods (`create`, `get`, `update`, `library`).

## What GoHighLevel receives

Both webhooks get the same flattened payload, so one set of custom fields covers both:

```jsonc
{
  "source": "Smart 1 Radio Studio",
  "name": "Dana Whitfield",
  "email": "dana@example.com",
  "company": "Greenwald Realty",
  "opportunityName": "Greenwald Realty — Fall Push",
  "projectName": "Fall Push",
  "teamMember": "Sara Cordle",
  "homeUrl": "...", "landingUrl": "...", "promotionDetails": "...",
  "tones": "upbeat, warm",
  "spotCount": 4,
  "cloudinaryFolder": "smart1-radio-studio/greenwald-realty/fall-push-2026-08-02",
  "audioUrls": ["https://res.cloudinary.com/..."],
  "bannerUrls": ["https://res.cloudinary.com/..."],
  "commercials": [{ "tone": "...", "length": "30s", "script": "...", "voice": "...", "audioUrl": "...", "bannerUrl": "..." }]
}
```

The approval webhook adds `approverName`, `approverEmail`, `approvalComments` and a `reviewLinks` array.

## How the background work is wired

Anything slow returns a job id immediately and the browser polls `/api/jobs/:id` while a themed animated SVG plays — a broadcast tower, a turning record, a VU needle, tape reels, a waveform, a live mic. The captions change with the kind of work being done.

Three things deliberately run while the client is doing something else:

- The **site review** runs while they choose a tone.
- The **companion banner and casting suggestion** start the instant a tone is picked, so they're ready by the studio.
- The **audio renders** start when voices are assigned; the client walks into the listening room while the first spot is still bouncing.

## Notes and limits

- ffmpeg ships as a static binary via the `ffmpeg-static` package, so Render's plain Node runtime works with no Docker image.
- The pronunciation pass reads `St.` as Street rather than Saint, and `Dr.` as Doctor only when a capitalized name follows. Both are overridable per project.
- Reviewer tokens do not expire. Rotating one means deleting `reviewToken` from the project record.

- Cloudinary stores audio under the `video` resource type — that's normal, not a bug.
- ElevenLabs voice matching scores the library's own labels. A small account with few voices will return weaker matches; adding voices to the account improves it immediately.
- Banner artwork is generated once per tone, not once per spot, so a :15 and :30 in the same tone share a banner.
- The image model is told not to render text; the headline, subline, CTA and the client's logo are composited by Cloudinary afterward, which keeps the type crisp and the logo exact.

## Station workspace pilot

Use Node 24 LTS for this separate SaaS entry point. It uses Node's SQLite driver and a dedicated workspace database. Each verified signup or single-use invitation creates one organization with an owner login. Try **/demo** without signing in. Try an example, compare conversational, playful and direct scripts, paste original copy, edit each style separately and copy or download text. These instant samples run in the browser and use no AI credits. Starting a trial carries the selected draft for up to 30 minutes in the same tab with session storage enabled. Copy it first if you need to wait for an invitation.

After signup, **New spot** opens the guided builder at **/start**. Save a client, reuse a profile or skip the client for a spec. Profiles remember the preferred style, duration, call to action, required wording and pronunciation. The contact and pronunciation notes stay out of generated copy and review pages.

For a station moving an existing roster, open **Clients → Import from a spreadsheet**. Paste up to 100 client rows within the 64 KB form limit. Include a header to reorder the client name, contact and business facts columns. Review and confirm the preview before adding anyone. Existing and repeated names are skipped. Import sends no email.

Choose a 15-, 30- or 60-second spot. **Paste promo** suggests sentences for the offer, dates, terms and call to action on this device. Check the selections before applying. Use **Compare** to see three directions and their read times together. For long scripts, **Review timing** can preview a shorter opening or suggest a longer slot. Check the copy and use Undo if needed. Manually edited text stays intact. **Rehearse** highlights the read at the chosen pace with the microphone off. Timing is an estimate until you record. Draft recovery depends on session storage in the same tab and lasts up to 30 minutes. Save the spot for durable team access.

When configured, **Brief and script options** offers three AI scripts for the saved duration. The writer uses the brief and public brand preferences. Check facts and legal wording before recording. A disclaimer that already fills the slot stops generation before it uses an allowance.

Run `npm install`, then `npm run saas`. Open http://localhost:3100/join. In a second terminal in the same checkout, run `npm run --silent saas:invite` and paste the resulting code into the signup form. Invitations expire in seven days. Run `npm run test:saas` for the workspace and audio delivery tests.

The Smart 1 Render workspace uses `saas/render.yaml` on `main`. Its provider settings reference the existing Smart 1 ad builder OpenAI key and Radio Promo ElevenLabs key through Render. Sync the Blueprint again after either key rotates. The stock choice is George, the public voice in the ElevenLabs quickstart. Confirm commercial rights and the account's voice creation permissions before client use. Other Render workspaces should replace the two service references with their own authorized providers and omit the Smart 1 launch settings. The pilot uses the assigned HTTPS URL for signup, form submissions and review links. Set `RADIO_SAAS_URL` to override it for a custom domain.

The production launch check runs only for `RADIO_SAAS_CHECK_RUN=juniper-1` on the registered Radio origin with both providers configured. It consumes at most one writing request and one stock voice request per persistent database. It saves a marker before the first request, uses an isolated temporary workspace for approval and download, deletes the test files and logs a pass or failed stage. It sends no emails and never creates a cloned voice. Check the Render app logs for `Radio production check`. The marker prevents replays on subsequent deployments.

Under the same launch setting, a separate one-time access check looks up the configured OpenAI model and ElevenLabs stock voice and counts input tokens for the Director's fictional brief. Look for `Radio access` in the Render app logs. These checks generate no script or recording. A successful lookup confirms read access only. A restricted key may have generation permission without lookup permission. Writer failures log the upstream HTTP status and recognized error categories only.

The original Juniper run stopped during writing before narration began. For that specific launch record, a second marker reserves the unused stock read for the built-in 15-second script. The log distinguishes `PASS sample` from `PASS director`. A sample pass verifies the voice, approval and download path only. No writing request is repeated.

For other hosts, start this entry point as its own Node 24 service with `npm run saas`. Set `RADIO_SAAS_URL` to its public HTTPS origin, and `RADIO_SAAS_DATA_DIR` to a directory on a persistent disk. Create invitations using that same service and disk. An optional `OPENAI_API_KEY` enables the existing commercial script writer. Each organization gets ten sets of scripts per UTC day during the pilot. Each request writes three styles. A failed generation counts toward that allowance. Manual scripts work without a provider.

### Trial, team and account recovery

**/trial** offers email verification on the registered production service when EDISON exposes the trial route. A code lasts 15 minutes. Wait one minute to resend. Three sends and five guesses are allowed before expiry. Codes stop working on a process restart. Existing owners, teammates and pending team invites keep their current access. Registration creates no billing order or subscription.

If automatic verification is unavailable, visitors can request a manual invitation. **Studio admin → Trial requests** lists unverified addresses for seven days. Verify requests independently before creating a one-use invitation. Send the code privately to that address only. A replacement invalidates the earlier code. The queue holds up to 200 requests.

New workspaces start a 15-day trial on registration. Existing pilot workspaces keep their access. After expiry, people can log in to view their clients, scripts and history, listen to and download their recordings, close shared links, manage security and remove team access. Editing, generating, recording, sharing new reviews and adding people pause. Open client links keep their own deadlines. With manual billing, a request for full access in **Usage** stays pending until a studio operator approves it. Activation restores production and removes the trial deadline.

In **Team**, the owner creates a single-use link tied to an email address and shares it privately with that person. Each link expires in seven days. The recipient enters the invited email and sets a personal password. The link and email do not verify mailbox ownership. Each email can belong to one workspace. Everyone can work on the same clients and commercials. Only the owner can invite, revoke invites, remove members and request allowance changes. Removing a member ends their sessions immediately. Give clients a review link for approval.

In **Security**, create a single-use backup code and save it in a password manager. **Forgot password?** accepts that code. An owner who confirms their own password can also issue a teammate a 15-minute code from **Team → Manage access → Reset password**. Verify the person's identity before sharing a code. Resetting the password invalidates all of that user's sessions and old recovery codes. To enable optional email codes, configure `RESEND_API_KEY` and `RADIO_RESET_FROM` with a verified Resend sender. Invite links are shared manually even when recovery email is enabled.

If the owner has no other recovery option, service support must verify their identity independently. In the workspace service shell, use `npm run --silent saas:recover-owner -- WORKSPACE_ID OWNER_EMAIL` to issue a single-use 15-minute code. Share it only with that verified owner. It never sets or discloses a password.

### Usage and studio administration

**Usage** shows workspace totals, daily AI attempts, 30-day totals and current audio storage. Ten script batches and ten AI voice attempts refresh separately at midnight UTC across the entire workspace. A cached response costs no allowance. When a tool runs out, that tool pauses and manual production remains available during the trial or while active. The 128 MiB audio limit is separate and does not refresh. While a provider is connected, the owner can request five extra attempts for it at any time. Each approved pack draws down after the daily allowance and its unused balance rolls over. Manual requests collect no payments and send no notifications.

To enable the first studio operator, use the actual workspace service shell and its persistent disk. Start with an ordinary owner account. Confirm the identity of this trusted owner independently, then use their workspace number and owner email from **Usage**. No workspace has admin access by default. A grant signs the owner out of existing sessions.

```sh
npm run saas:operator -- grant WORKSPACE_ID OWNER_EMAIL
```

Sign in again and open **Usage → Manage workspaces**. Check the pending queue to activate accounts and approve extra credits. Studio admin also shows usage summaries and owner contact information, and can create new workspace trial invitations. It does not show client or commercial content. To remove operator access, run `npm run saas:operator -- revoke WORKSPACE_ID OWNER_EMAIL` in the same shell.

### Smart 1 Suite billing through EDISON

Connect each approved workspace in **Studio admin → Connect EDISON and Smart 1 Suite**. A verified operator creates a one-time code. The EDISON administrator confirms the owner and links the exact Suite contact in **Product subscriptions → Radio Studio**. Owners use **Billing** for the monthly plan and optional five-credit packs. EDISON checks payments and shows workspace usage. Existing Radio Studio logins, team permissions, trials and client review links stay in place.

Owners and teammates who also have a personal EDISON account can opt in to [EDISON sign-in](saas/SUITE.md#optional-edison-sign-in-for-staff) from **Security** after pairing. Each person confirms their own password and matching email. Customer logins and operator accounts keep password access.

See [Suite activation, verification and recovery](saas/SUITE.md). A connected workspace uses Suite exclusively. Leave direct Stripe disabled for a Suite-only rollout.

### Optional Stripe billing for unlinked workspaces

**Billing** is visible to workspace owners. With Stripe off, unlinked workspaces use the existing manual approval queue. With Stripe enabled, owners can subscribe to one monthly workspace plan, buy packs of five extra attempts per connected AI tool and manage payment details or cancellation through the Stripe customer portal. A workspace with permanent access keeps it and can purchase extra credits without subscribing.

The trial never charges a card. Explicit subscription checkout starts billing immediately, even during the trial. Paid access uses the same shared daily limits and storage. Cancellation scheduled for period end preserves access until then. If a payment fails or a subscription ends, any unexpired original trial remains available. Read access, downloads, recovery and Billing remain available after expiration.

See [Stripe setup and payment verification](saas/BILLING.md) before enabling payments. The app has no built-in prices.

### Business research

In **New spot → Find business facts**, enter the business website and choose **Find facts**. The browser sends only the hostname. The server reads one public HTTPS homepage without cookies, credentials, paths or search parameters. It accepts up to 1 MiB of HTML over public IPv4, checks a redirect between the bare and www domains, and returns up to 12,000 characters of text with a source link. A workspace can request ten pages per minute. Use **Paste text** for sites that require JavaScript or block automated requests. Saved client facts open here automatically.

An on-device TextRank algorithm suggests up to three distinct excerpts. Review the terms and select what belongs in the brief. Applying suggestions preserves manual script edits and can be undone. This works without an API key or allowance.

With `OPENAI_API_KEY` on the workspace service, **Search the web** sends only an explicitly submitted public business name and location or public domain to the OpenAI Responses API. It uses web search and requires source citations. Verify names, location and each source before using a claim. Set `RADIO_SAAS_RESEARCH_MODEL` to override the default `gpt-4.1-mini`. Each search attempt consumes one shared AI writing batch, including provider failures. Pasted text and private client contacts are never sent automatically.

### Commercial Director and Edison Voice

In **New spot**, use a saved client, a public business website, or a name and an offer. Open **Commercial Director** to compare three directions. Check the source facts, choose a script and audition the suggested instrumental. Use the prompt for changes such as “Make it funnier, 15 seconds, female voice.” **Advanced options** lets you set length, voice and music. Your selection carries into the studio. Use **Undo** before editing to get the earlier draft back.

The standard suggestions and website lookup require no AI credits. **Write three with AI** is enabled by `OPENAI_API_KEY` and uses one shared writing attempt, including failures. Set `RADIO_SAAS_DIRECTOR_MODEL` to override `gpt-4.1-mini`. Each submission sends only the business name, selected copy, brief, CTA, creative direction, required wording and target timing. Review every claim and read time. A stock voice requires a configured licensed voice. Optional `RADIO_SAAS_FEMALE_VOICE_ID` and `RADIO_SAAS_MALE_VOICE_ID` let operators supply additional licensed voices. A casting suggestion alone never enables a provider voice.

**Edison Voice** is the client-specific library for reusable AI narration. Owners invite speakers, who give explicit permission and approve a private preview before the owner activates their voice. Use the library for practice without a provider. Enable private cloning separately with `RADIO_SAAS_EDISON_VOICE=1` and `ELEVENLABS_API_KEY`. Smart 1 Snap remains the separate option for recording one commercial.

Three original 32-second instrumental beds are included for audition and use in the mixer. Choose **Add background music** on a saved studio take, preview the mix and save as a separate version. You can also supply your own licensed bed.

In **My own**, paste an existing script and compare three delivery styles with your wording intact. A separate offer is optional. See [Edison Voice setup and permission controls](saas/EDISON-VOICE.md) before enabling private voices.

### Campaigns, approval email and launch reporting

Open any saved script or recording and choose **Create campaign**. Compare editable 15, 30 and 60-second drafts. **Advanced options** lets you select lengths, change the offer, add a seasonal theme or extra closing line, switch style or request AI writing. The built-in drafts use no credits. An AI batch uses one writing attempt, including provider failures. It sends the original copy or replacement offer, advertiser, required wording, closing line, style, season and requested lengths to OpenAI.

A replacement offer starts fresh. Include the new dates and terms. The client's saved required wording still applies. Check dates, claims, restrictions and estimated read times in every draft. A long offer can exceed a short slot. Each variation has its own recording and approval. The original stays intact. **View campaign** in the library brings you back to the latest versions. From there, create one review link for eligible recordings belonging to the same client. Share that link manually.

For individual recordings, Smart 1 Suite through EDISON or a configured Resend sender adds **Send review**, an optional reminder, decision notifications and an approved download link. Manual sharing remains available. See [Automated review emails](saas/APPROVAL-MAIL.md).

Operators can open **Usage → Manage workspaces → Launch dashboard** for trial conversion, verified receipts, recording and approval activity, usage and estimated costs. See [Launch dashboard](saas/LAUNCH.md) for the metric definitions, tracking start and configurable cost assumptions.

### Keeping a draft while comparing scripts

With browser session storage available, **New spot** restores all four styles, their openings, edits and selected client facts for 30 minutes in the same tab and sign-in. Return to the same starting page, either **New spot** or the individual client. **Save spot and open studio** saves only the selected script to the workspace. Unselected alternatives stay local and clear on successful save.

If the connection drops during a save, retry the unchanged draft. The studio recognizes a completed save and opens that spot. **Start fresh** begins a separate spot. Use **Undo** right away to return to your draft.

### Saving details for the next spot

In **New spot**, type a business name. If a matching profile appears, choose **Use saved client** to keep the current offer and any script edits. For an empty brief, **Use saved client brief** brings in the client's notes.

Expand **Keep for future spots** and check only details worth reusing, such as a location or regular hours. When you use **Find business facts** with a website, you can also keep the domain if the client has none. Saving the spot adds the selected details to the team's client profile. Unchecked discounts and dates stay in the current brief. Review or change the notes and website under **Clients → Brand defaults → Edit client details**. A saved domain fills in the research form for next time. It is only fetched on request.

For a pitch, choose **Spec spot** to skip the profile. Once the client is ready, open the spot and choose **Save spec to a client**. Choose a saved client or create one with an optional contact. This files the existing spot without changing its recording, script history, review links or approval. Save any pending script changes separately.

### Working with past commercials

The station opens to its spot library. Resume the last updated commercial, search by spot or client, filter by review status, or listen to a take in the list. **Clients** opens saved profiles with their commercials, contact details and reusable brief notes. Renaming a client keeps its spots attached.

The bell opens **Updates**. New approvals, change requests and Smart 1 Snap submissions appear here from this release onward. The badge checks periodically while a tab is visible. Follow an update to the exact spot and version. Marking items read affects only your account. The feed reflects current receipts. Replacing a take or restarting a change request removes its previous update.

The production queue groups change requests, outstanding reviews and approvals. Use **Ctrl+K** or **⌘K** for shortcuts and search across titles, clients and script text. Favorites and archives are shared by the team. Archiving keeps the spot in its client folder, preserves shared links and uses the same storage. Restore a spot from **Archive**.

Use **Start a new version** to reuse a brief and script. Editing a draft updates it in place. **Earlier scripts** keeps up to ten previous saved texts per version going forward. Load one into the editor and rehearse it. Save to keep it or undo to return to the saved text. **Print saved script** opens a clean sheet for printing or saving as a PDF. It excludes private notes, links, contact fields and earlier edits. Changing a recorded spot’s words, title, brief or duration creates a linked draft and preserves the original. Existing spots default to a 30-second target. Use **Versions & details** to change this or compare earlier recordings. **Revise with feedback** shows the previous version’s change request beside the draft. A timestamp in a change request jumps to that point in the reviewed audio.

### Recording and client review

After saving a script, use the microphone or open **More options → Import audio** to preview a PCM WAV, MP3 or M4A recording. MP3 and M4A imports up to 90 seconds convert to WAV in the browser before saving. M4A decoding depends on the browser. An unedited studio PCM WAV keeps its original bytes. Microphone capture works on HTTPS or localhost and stops after 90 seconds. New studio microphone recordings use 48 kHz mono PCM. An optional three-second countdown runs after microphone permission. A warning appears five seconds before the 15-, 30- or 60-second target. Going past the target keeps recording until stopped or the 90-second cap. Read along with the script, check the timer and level, listen, redo or download a local WAV before clicking **Save microphone take**. Unsaved takes stay in the browser. **More options** contains upload and optional AI controls. Uploads and renders are limited to 12 MiB per take and 128 MiB of current audio per station.

For a new take, open **Trim & adjust level** to preview cuts, trim quiet edges or adjust peaks. Editing a WAV drops extra metadata. A linked draft with unchanged words can reuse the immediately preceding studio WAV. Snap recordings are excluded from that shortcut. After saving, check the recording length and optionally prepare a 48 kHz, 16-bit WAV copy locally. This supports files up to three minutes, retains mono or stereo and offers end padding for short spots. The approved original stays untouched. Peak adjustment does not certify broadcast loudness.

For optional AI narration, configure `ELEVENLABS_API_KEY` and set `RADIO_SAAS_VOICE_ID` to a licensed stock voice approved for all pilot accounts. **Create AI voiceover** uses the saved script and the existing pronunciation pass. The pilot allows ten AI recording attempts per station per UTC day, including provider failures. Generated voiceovers are MP3s.

Listen to the take and choose **Create review link**. Copy the link, scan its QR code or choose **Draft email**. A single valid email in the client contact field pre-fills the recipient. Check the recipient and send from your email app. Compatible devices also offer native sharing. QR codes are generated locally. Anyone holding the link can listen and submit one approval or change request. Approval enables downloading the reviewed file in its original format. Links expire in seven days. Close the link to revoke access. From the editor, changing the words of a recorded spot creates a new version. To record another take of a shared commercial, use **Record a new version**. The earlier review and download remain available under their original approval and expiry rules.

Reviewers can attach playback times to comments. Click a time in the editor to hear that moment. **Revise with feedback** opens a new draft with the request and a player for the previous recording. A name is optional and self-reported. This records a decision by a link holder without verifying identity. Closing a link keeps the decision. A new link for approved audio keeps the approval. Restarting review after a change request on the same take replaces that feedback, so start a new version to preserve it. **Download delivery ZIP** packages the exact approved audio, script and approval record for the studio. The client link downloads the approved audio only.

### Approvals and station branding

Use **Approvals** to filter by client or decision, find feedback, and open a recording. Choose one client and select up to ten saved recordings for a single private link. Clients can listen, read each script, request changes with a playback time, and download approved recordings. The first decision on a take applies to all its links. A new version stays private until you share it. Use **Revise with feedback** to preserve a change request. Restarting an individual review removes that take from existing collections.

Clients can use **Download approved audio** for a ZIP of the approved audio files. Producers can open a shared collection under **Manage collection links** and choose **Download delivery ZIP** to include scripts and approval records. Pending spots and change requests are excluded from both downloads.

Collection links expire seven days after creation. Use **Manage collection links** to copy, preview or close one. Each link closes independently, including any previously created individual review links. Archiving only hides a spot from your library and selection list. To withdraw access, close all links for the recording. A paused workspace can still close links.

In the account menu, workspace owners can open **Station branding**, set a display name, choose a color and see a preview. Optional settings include a tagline and a PNG or JPEG logo. The browser resizes the image and the server validates it and strips metadata. Saving updates existing and new collection, individual review and Snap pages. Recording consent still names the workspace. Restoring Radio Studio branding keeps all approvals and recordings.

### Music and loudness

Open a saved studio voice take and choose **Add background music**. Choose a WAV or MP3 you have licensed for this commercial (up to 32 MiB and three minutes). Your browser adjusts the level under speech, loops and fades the music, and fills shortfalls up to three seconds. Compare the voice and mix, then download locally or save as a new version for approval. Advanced options cover the starting point, levels, fade and filling the slot. Only the finished WAV is uploaded on save. Both versions count toward storage. The mix renderer supports up to 90 seconds and folds large stereo mixes to mono to fit the 12 MiB limit. Snap recordings and existing mixes are excluded from this shortcut.

**Check loudness** analyzes the saved audio locally. The default is −24 LUFS integrated with a −2 dBTP ceiling. Advanced options offer EBU, digital and custom targets. The tool uses K-weighted gated loudness and a 4× oversampled peak estimate. This is an advisory check. Confirm your station’s delivery specification. The optional gain-adjusted WAV is a local copy and may stay below target to avoid excessive gain or peaks. The approved file stays unchanged.

### Smart 1 Snap

On a saved script without a take, open **Invite someone to record on their phone**. Copy the private link, draft an email, or scan the private QR code on the invitation screen. Anyone holding it can see the studio name and script and submit one recording. In a recent browser with JavaScript, the speaker can use their microphone or **Import my recording** to preview a PCM WAV, MP3 or supported M4A of up to 90 seconds and 12 MiB. Snap converts imports to mono 44.1 kHz PCM locally. After preview, the speaker must agree to use of their own recording for this commercial only. The studio stores the consent version, receiving studio and time with the take. This is a permission acknowledgment. It does not verify the speaker’s identity or authorize cloning.

The link expires after seven days, closes on a changed script, successful save or revocation and cannot be used while a workspace is paused. Revoke it from the editor even after trial expiry. The library shows **Awaiting voice** while a link is open. Use the regular client review link for approval after receiving the recording.

**Storage** is shared on the pilot disk. Studio admin warns below 160 MiB free. Audio saves pause if there is less than 64 MiB plus twice the new take size free for SQLite writes. Expand the disk before broad onboarding. Voice cloning and broadcast mastering remain separate work.
