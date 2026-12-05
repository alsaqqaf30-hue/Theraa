# THARAA | ثراء — Phase 1 entry + Phase 5 voice, chat, WhatsApp and follow-up

Status: **local development build only**. Synthetic data only. Nothing merged or deployed. All outbound
sending and all calls are **disabled by default**. Anything without a real connected number is labelled
**«محاكاة فقط» (simulation only)** in the app and in this document.

Branch: `claude/project-thread-yp4t6p` (built on top of the Phase 3 budget branch, draft PR #2, so this
one branch is the single local build). Migration added: `drizzle/0006_phase5_capture_channels.sql`.

## 1. One expense pipeline for every channel

```
typed text ─┐
microphone ─┤                        (nothing saved)          (saved, no money effect)     (explicit, separate)
chat ───────┼─▶ parseCapture() ─▶ editable PREVIEW ──confirm──▶ DRAFT ──────"ترحيل / Post"──▶ transaction + journal entry
WhatsApp ───┤   src/lib/capture/parse.ts   every field editable,      capture_drafts            DR expense / CR account
call (sim) ─┘                              missing fields listed                                (or DR account / CR income)
```

* Output of every channel: amount, currency, date, category, account, workspace, description, source,
  plus a list of **missing** fields and **warnings** (spoken number, assumed currency/date, ambiguous
  riyal/dinar, foreign currency needs a rate, workspace mentioned).
* The parser is deterministic (no language model). It does not compute totals. All totals, balances,
  report figures and budget "spent" come from SQL over **posted** journal lines.
* Every write goes through `WorkspaceContext` permissions (`transactions:write`, `transactions:void`,
  `accounts:write`, `reports:read`). A stranger gets 404 for another user's workspace.
* Idempotency: a confirmation carries a client `eventKey`; WhatsApp uses the provider message id. The
  same event twice returns the same drafts (unique `(tenant, channel, source_event_key)`). Posting is
  idempotent per draft (`transactions.idempotency_key = draft:<id>` + row lock).
* Raw audio is never sent to or stored by THARAA. Voice → text happens in the browser (Web Speech API).

## 2. Phase 1 entry, calculations and reports (authorised 2026-12-05)

| Item | Status | Evidence |
|---|---|---|
| Accounts: cash, current, savings, digital wallet, credit card, with opening balance (M05-F01/02/04/05) | Built | `tests/integration/capture.test.ts`, E2E `p5-01` |
| Account balance from posted entries; card shows amount owed | Built | integration test |
| Manual expense and income entry (M06-F01/F02) through preview → draft → post | Built | integration + E2E |
| Draft never affects balances/reports (M06-F18) | Built | integration "confirming saves drafts with no money effect" |
| Foreign-currency expense with manual rate, stored as immutable FX snapshot | Built | 150 USD × 3.6725 = 550.88 AED test |
| Void with reason = reversing entry, once (M06-F08) | Built | integration "void reverses once" |
| Report by period: expense / income / net / count, by category, balances (M01-F04/F05 subset) | Built | integration + E2E `p5-05` |
| Transfers (M06-F04), splits (M06-F05), refunds (M06-F06), edit posted (M06-F07), search/filters (M06-F09/F10) | **Not built** — open acceptance tests | — |
| Excel / OCR (Phase 2) | **Not built** — does not block anything above | — |
| Phase 4 permission list (roles beyond owner) | **Not built** | — |

Counting rule (same as the budget page): finalized, non-reversed journal lines of `posted` or
`reconciled` transactions; drafts, void and transfers excluded; foreign currency at the rate stored when
posted. *Pending founder answer:* reconciled counts as posted, subcategories roll into the parent budget.

## 3. «أضف بالصوت» — voice entry (M10-F02)

* Record, stop, cancel; transcript shown in the text box; extracted items shown as an editable preview.
* Arabic (ar-AE) and English (en-US) voice language selector.
* Verified by tests (parser + scripted browser speech): Gulf sentence with **two expenses in two
  currencies** (`أمس دفعت ٢٥ درهم قهوة كاش و١٥٠ دولار فندق`), **«أمس» in Dubai time** (21:30 UTC on the
  5th = 01:30 on the 6th in Dubai → "yesterday" = the 5th), **15 vs 50** (`خمسطعش`/`خمسة عشر` = 15,
  `خمسين` = 50, flagged "check this number"), microphone **denied**, **network** lost, no speech,
  unsupported browser → each shows a message and the typed path keeps working. Cancel saves nothing.
* **Not verified with a real microphone** (no audio device in the test environment). Manual check needed.
* Privacy: THARAA keeps no recording. In Chrome the browser sends audio to Google's speech service;
  Safari uses Apple's. This is stated under the button.

## 4. In-app assistant (chat)

Three jobs only, deterministic routing (`src/server/services/assistant.ts`):

1. **Summary** of posted spending by period (today, yesterday, last 7 days, this month, last month) and
   scope (this workspace, or "all workspaces" = only those the user can read). States the period, says
   "posted entries only" and how many drafts are not counted.
2. **Drafts**: prepares one or more editable previews; saving them needs the same confirm button.
3. **Follow-up answer** «ما صرفت اليوم» → one check-in per user, workspace and local day.

Refused: invitations, settings, permissions, currency changes, deletion, full card numbers. The spoken
reply (browser speech synthesis, "اقرأ الردود بصوت") reads the exact same text, so it has the same data
and permissions.

## 5. WhatsApp (M11) — «محاكاة فقط» until a number is connected

* Linking: user enters their number in the app → app shows a one-time code (`THARAA 123456`, 10 minutes,
  5 tries, only a hash stored) → user sends it **from** WhatsApp → number is linked. Unlink and STOP work.
* The workspace is **never chosen from the phone number**: the user picks it in the app; it is
  re-authorised on every message. No default → no draft.
* Inbound text and voice notes go through the same pipeline and create **drafts only**; posting is done
  in the app. Totals/balances are never sent over WhatsApp ("open the app").
* Security tests: forged signature → 401, nothing stored; same event twice → one draft and one preview;
  unlinked number → no data, no reply, no draft; default workspace of another user → refused.
* Logs (`whatsapp_inbound_events`, `whatsapp_outbound_messages`) keep purpose/status/outcome codes and a
  salted hash of the sender. No message text and no phone number are copied into logs.
* Voice notes: in live mode there is **no transcription provider**, so a voice note returns the manual
  fallback. The simulator accepts a "simulated transcript" to exercise the rest of the path.

## 6. Reminders and calls

* Optional slots **10:00, 15:00, 22:00 Asia/Dubai**, each off by default, with channel (in app,
  WhatsApp, call), pause-all and snooze (1 hour from the in-app banner).
* Exactly one outcome per user/slot/day: أُرسل sent, رُد عليه answered, مؤجل snoozed, لم يجب no
  answer, فشل failed (unique run row; repeated scheduler ticks do nothing). No automatic retry.
* WhatsApp reminder requires the user's reminder consent; otherwise `failed (no_consent)`.
* Calls: `CALLS_ENABLED=false` by default → `failed (calls_disabled)`. Even when enabled, only numbers in
  `CHANNEL_TEST_ALLOWLIST`, and live mode has **no telephony provider** (`provider_not_configured`).
  The call script introduces itself as «مساعد ثراء الآلي» and contains no amount or balance; voicemail
  is recorded as `no_answer (voicemail_no_disclosure)`. Tested in simulation only.
* Scheduler: `pnpm reminders:run` (run from cron every 5 minutes). The settings page has a
  "run a tick now (simulation only)" button outside production.

## 7. Integration table (what is real, what is simulated, what you need)

Never paste keys into chat. Put them only in the server's `.env` file (local: `tharaa/.env`), which is
git-ignored. `.env.example` lists the names.

| Integration | Worked for real | Worked only in simulation | Secret settings and where | External account / approval needed | How to verify |
|---|---|---|---|---|---|
| Voice entry in the app | UI, parser, preview, edit, draft, post, error fallbacks (with scripted browser speech) | Microphone audio (no device in tests) | none | none (uses the browser's own speech service) | Chrome on desktop/Android → المعاملات → «أضف بالصوت» → say «أمس ٢٥ درهم قهوة و١٥٠ دولار فندق» → two editable items |
| In-app assistant (text) | Yes, end to end | — | none | none | المساعد → «كم صرفت هذا الشهر؟» → figures match التقارير |
| Assistant spoken reply | Code path only | Not auto-tested | none | none | tick «اقرأ الردود بصوت», ask a question, hear the same text |
| WhatsApp inbound webhook | Signature check, dedupe, linking, drafts, opt-out — via the real handler | All messages (no Meta number) | `WHATSAPP_MODE=live`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` in `.env` | Meta Business account + WhatsApp Business Platform app + phone number; a public HTTPS URL for `/api/whatsapp/webhook` (needs hosting decision D09 or a tunnel) | Meta dashboard → Webhooks → verify + "Test"; then send «THARAA <code>» from your phone; واتساب page shows `linked` |
| WhatsApp outbound (preview, reminder) | Logged as `simulated` | Every send | `WHATSAPP_SEND_ENABLED=true`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_REMINDER_TEMPLATE`, `CHANNEL_TEST_ALLOWLIST` | Meta-approved message template for reminders; **paid per conversation** → needs your cost approval | Send a text from an allow-listed number → outbound log shows `sent` then `delivered` |
| WhatsApp voice notes | Fallback message | Simulated transcript | (none yet) | A speech-to-text provider (paid) — **decision needed** | — |
| Reminders in app | Yes (scheduler + banner + outcomes) | Time travel button | none | cron on the host | Enable 10:00, run `pnpm reminders:run` after 10:00 Dubai; banner appears; history shows the outcome |
| Reminder calls | — | Outcome logic only | `CALLS_ENABLED`, `CALLS_MODE`, `CHANNEL_TEST_ALLOWLIST` (provider keys not defined yet) | Telephony provider (paid) + speech recognition — **decision needed** | — |

## 8. Not working end to end (by name)

1. WhatsApp live receive/send — no Meta account or number connected (simulation only).
2. WhatsApp voice-note transcription — no provider.
3. Reminder phone calls — no telephony provider; disabled.
4. Real microphone — not exercised by automated tests; needs a manual check on your device.
5. Spoken assistant reply — not exercised by automated tests.
6. Phase 1 transfers, splits, refunds, editing a posted entry, search/filters — not built.
7. Excel/OCR (Phase 2) and Phase 4 roles — not built.

Known parser limits: «غدا» is read as lunch (Gulf usage), not "tomorrow"; "ريال" alone is never guessed;
at most 5 items per message.

## 9. Tests

* Unit: `tests/unit/capture-parse.test.ts` (16).
* Integration (real PostgreSQL): `tests/integration/capture.test.ts` (17), `tests/integration/channels.test.ts` (19).
* E2E (production build): `e2e/phase5.spec.ts` (7, desktop), `e2e/p5.mobile.spec.ts` (Pixel 7 + iPhone-size).
* Full suite at delivery: see `docs/TESTING_REPORT.md` addendum.
* Screenshots: `docs/screenshots/p5-*.png`.
