# Edison Voice

Edison Voice creates a reusable AI speaker for one named client. Smart 1 Snap still accepts a recording for a single commercial. Snap recordings, prior takes and uploaded files cannot be selected for voice cloning in this interface.

## Invite and approve

1. A workspace owner opens **Edison Voice** or chooses the link from a client. Select a saved client and enter the adult speaker’s name. **Advanced options** sets permission to 30, 90 or 365 days from speaker approval. The default is 90 days.
2. Create a private invitation. Copy the link before leaving the page or let the speaker scan the QR code directly. Share only with the intended person. Finish all enrollment steps within seven days, including owner verification.
3. The speaker uses a phone or desktop microphone to record 30–90 seconds in a quiet room. Listen, redo if needed, type the name on the invitation and accept both checks to authorize a private AI preview. No voice is sent while recording locally.
4. The speaker listens to the generated preview and decides whether to grant reuse for that business and period. **Copy my private link** saves the new permission link for later withdrawal. Keep this link private. The original invitation stops working when the reading is accepted.
5. The workspace owner confirms the permission directly with the speaker, then chooses **Enable voice**. In a saved script for that client without a recording, pick an approved voice under **Edison Voice** and choose **Create voiceover**. Change the pace in **Advanced options**. Start a new version to keep an existing take.

The private link identifies its holder. Entering a name, reading the passage and playing the preview do not independently verify a person’s age or identity. Confirm the speaker’s identity and scope of authorization directly before enabling use. Follow relevant advertising, voice rights, disclosure and privacy requirements.

## Operator setup

The practice microphone at `/voice?practice=1` works without a provider. It keeps audio on the device. Cloning stays disabled unless both `ELEVENLABS_API_KEY` and `RADIO_SAAS_EDISON_VOICE=1` are configured. Use HTTPS and a provider account authorized for instant voice cloning, voice search, deletion, text to speech and commercial use. Review the provider agreement, retention settings and permitted uses before activation. Keep provider access restricted to authorized operators. Do not assign a client voice to a shared stock voice setting.

The adapter uses [instant voice creation](https://elevenlabs.io/docs/api-reference/voices/ivc/create), text to speech, [voice search](https://elevenlabs.io/docs/api-reference/voices/search) and [deletion](https://elevenlabs.io/docs/api-reference/voices/delete). A provider verification requirement or protected voice match closes enrollment and requests deletion. A workspace may have 20 open or pending voices and 30 invitations in any 24 hours. Each preview request and commercial render uses one shared AI voice attempt, including provider failures. Invalid requests do not use an attempt. A preview involves both model creation and synthesis, so provider billing may differ from the studio allowance.

## Data handling and withdrawal

- The provider receives microphone audio with a random reference, then the preview text and approved client scripts when rendered. Radio Studio does not save the original microphone sample. A temporary preview up to 512 KiB counts toward audio storage and clears on approval or closure. The studio retains the resulting commercials, speaker name, client, studio, permission period, consent version, decision and timing records.
- The speaker can reopen the personal permission link and choose **Withdraw permission**. The workspace owner can withdraw from **Edison Voice → Manage**, including during trial expiry. This immediately blocks new renders. Previously saved audio and distributed copies remain. A change to the registered studio or client name closes the permission when checked.
- Enrollment expiry, permission expiry and withdrawal all block use. The application requests deletion of the AI model and retries pending removals on startup and every ten minutes while the provider is connected. **Deletion pending** means the provider has not confirmed removal. Restore the same provider account to complete cleanup if disconnected. Keep the account available until all pending removals complete. Closing the model does not guarantee deletion of provider logs or backups.
- If model creation is interrupted, reconciliation searches the provider for the exact random Edison reference, never by personal name. It waits five minutes before checking, retries absent results for a day and leaves ambiguous or failed searches pending. If cleanup remains pending, check provider permissions, service availability and matching references before retrying. The service cannot revoke a copy made independently outside Radio Studio.

## Offline verification

Run `node --test saas/edison-voice.test.js saas/snap.test.js saas/plans.test.js saas/mix-save.test.js`. Tests use synthetic PCM and simulated providers. Check the actual voice provider with a willing adult speaker and explicit permission before enabling a customer rollout.
