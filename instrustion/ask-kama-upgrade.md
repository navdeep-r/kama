# Upgrade Ask Kama and AayVoice end to end

Implement the following changes in the current Kama checkout. Work through the backend, PostgreSQL migrations, Android capture and speech bridges, mobile UI, and verification. Deliver runnable code. Start by reproducing the two-turn failure below and add a regression test before changing the routing.

## What success looks like

A signed-in user can ask a question in ordinary language or by voice. Kama understands the request, calls only the necessary authorized tools, calculates the answer from available records, and shows where each important number came from. A follow-up can change one assumption, compare time periods, inspect a transaction, or turn the same result into a chart. Preserve the conversational thread across navigation and app restarts.

Keep the assistant read-only with respect to banking. The existing explicit controls for saving preferences, managing chat, opting into imports, and correcting a transaction remain user actions. Keep Jev, automated transfers, loan applications, and a general redesign of other screens outside this task.

## 1. Start with this exact conversation

Use both the typed and voice transcript variants in tests. Preserve the original wording in history.

> to claim a loan of 1 crore how much do I need to on in the next one week

Recognize a probable transcription error for “earn”, the ₹1 crore principal, and a one-week horizon. Distinguish an application deadline from an earnings target or a one-week loan term. Use the financial context of the whole question. Give a useful explanation and one actionable offer. Example wording follows.

> Are you planning to apply for a ₹1 crore loan next week? One week’s earnings alone can’t establish eligibility. I can estimate the monthly income a repayment plan would require and compare it with your recorded earnings. Shall I use an example of 9% annual interest over 20 years, with 40% of monthly income allocated to all EMIs?

> Go ahead

Continue the offered calculation immediately. Treat those inputs as editable example assumptions. Retrieve relevant earnings history and known debt payments. Show the calculation even when there are no usable personal records. Where current monthly EMIs are unknown, show a clearly labeled scenario assuming ₹0 existing EMIs and ask for the actual amount. Distinguish that assumption from an observed zero.

For the stated scenario the new EMI is approximately ₹89,973 per month. The illustrative monthly income target is approximately ₹2,24,931. If the user adds “I already pay ₹10,000 EMI”, update the target to about ₹2,49,931. Show the effect of changing the tenure, rate, or budget share. Use actual retrieved figures only for the personal comparison. Explain whether current information supports a comparison and what would improve it.

Offer relevant next turns such as **Compare 15, 20 and 25 years**, **Use my actual EMIs**, and **Show my income history**. If the user means “How much do I need to earn over the next seven days?”, clarify the goal and the period to which it applies. Calculate a seven-day gap only against a defined target with an aligned baseline. Keep forecast or planning values separate from observed income. Never present a weekly figure as a route to loan approval.

## 2. Work with the current implementation

Run `git status --short`. Read `AGENTS.md`, nested instructions, and `backend/README.md`. Recheck the working tree against these findings from commit `851c435` and preserve unrelated work.

| Existing path | Change to make |
| --- | --- |
| `backend/app/services/assistant_context.py` | Replace the keyword-only gate in `resolve_intent_and_period`. Its six outcomes omit loan planning and balance. It sends the first two example turns to `clarify`. It also orders “recent” transactions by absolute amount and computes source coverage across all time. |
| `backend/app/services/assistant_provider.py` | Gemini currently receives preselected facts for phrasing. The clarification path exits before the provider runs. Add validated tool selection early enough to understand new requests. Preserve the server-side Gemini configuration. |
| `backend/app/services/assistant_service.py` | Extend `handle_chat_turn`, current history, idempotency, and FinMemory. Persist pending questions and offers, including on clarification turns. Avoid keeping a database transaction or owner advisory lock open across model calls. |
| `backend/app/{models,views,controllers}/assistant.py` | Extend the existing MVC contracts and Pydantic response models. Preserve authenticated `/assistant/chat` and `/assistant/preferences` routes. |
| `mobile-app/src/features/assistant/` | Evolve `AskKamaScreen.tsx`, `useAskKama.ts`, `api.ts`, `types.ts`, `voice.ts`, and `FinMemorySheet.tsx`. Reuse the current Home and Services navigation, bank entry detail, and `TransactionDetailSheet`. |
| `mobile-app/src/features/income-graph/sync.ts` | Connect the existing normalized observations and queue to real opt-in flows. The Income Graph is a placeholder, SMS controls are hidden, and Home currently shows local GPay activity. |
| `mobile-app/src-tauri/src/voice_plugin.rs` and `gen/android/app/src/main/java/com/khacks/mobileapp/voice/VoicePlugin.kt` under `src-tauri` | Extend the Kotlin → Rust → React event path. The existing `onRmsChanged` callback is empty and TTS initialization can finish after the UI reads capabilities. |

Keep code modular. Put new tool definitions, queries, loan arithmetic, and answer validation in focused modules under `backend/app/services/assistant/` as needed. Keep the existing orchestration and provider entry points or migrate their callers together. On mobile, split answer rendering, charts, composition, and voice session state into focused components and hooks inside the existing assistant feature. Reuse the API client, token refresh, UI primitives, theme tokens, and money formatters.

## 3. Make tool calls the basis of personal answers

Use this sequence for text, voice transcripts, and follow-up buttons.

1. Authenticate with `Current`. Load the owner’s conversation state, confirmed preferences, recent relevant turns, and any pending proposal. Resolve an unambiguous button or confirmation locally.
2. For free-form requests use the configured Gemini model with actual function declarations and typed arguments. Keep a deterministic resolver for common requests, the loan example, and follow-ups when the provider is unavailable. Handle typos, paraphrases, Indian number formats, and mixed English/Hindi input. Support one or multiple tools per turn. Ask a targeted question only when the missing detail affects the answer.
3. Validate every proposed call with a server-owned allowlist and strict Pydantic inputs. Bound date ranges, limits, tool rounds, timeouts, and total result size. Inject the owner from the session. Reject arbitrary SQL, URLs, user-supplied ownership, unrecognized arguments, and write operations. Recheck ownership for every source ID, including follow-ups. Treat descriptions, profile text, and retrieved strings as untrusted data.
4. Execute the tools in FastAPI. Return typed facts and matching source references to the provider using the configured API’s function-response protocol. Preserve required call IDs and provider continuation metadata. Use only the minimal relevant facts. Compose a response after the required results arrive. Stop repeated identical calls and handle partial failures per tool.
5. Validate the final answer against the results. Bind every amount, date, percentage, comparison, row, and chart point to a named fact or a labeled assumption. Render numeric values server-side from those references. A number appearing elsewhere in the prompt is insufficient evidence for its use. Validate the clarification, spoken version, and follow-up payloads too. If generation fails, render the successful tool results deterministically.

Keep a safe diagnostic trace with request ID, chosen tools, duration, result count, and fallback reason. Keep provider keys, transcripts, raw messages, account numbers, payment references, and personal records out of logs. Never send raw SMS, payment notification bodies, PINs, OTPs, bank credentials, or audio to the model. Minimize and redact sensitive content in free-text history before sending it. Verify the configured model supports the chosen API. Use the existing Gemini adapter and configuration. [Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling)

### Required server-side tools

Use these responsibilities and choose names consistent with the codebase. Share queries with existing routes by extracting service functions where needed.

| Tool | Data and expected behavior |
| --- | --- |
| `get_balance` | Current authenticated INR account and balance, with source and as-of time. Distinguish an absent account from a zero balance. |
| `find_transactions` | Filter by date, direction, amount, category, payment method and available merchant or counterparty. Sort recent by timestamp and largest by absolute amount with stable tie-breaking. Resolve “the second one” against the prior ordered list. Paginate drill-downs. |
| `get_spending`, `get_cashflow` | Reuse ledger and dashboard queries for the requested scope. Distinguish categorized spending, all debits, transfers, withdrawals, deposits, money in, and net change. Group by day, week, month, or available category. Support comparisons. |
| `get_income`, `explain_transaction` | Reuse income calculation, reconciliation, graph and detail services. Return gross, supported, estimated net, recorded costs, source breakdown, uncertain items, flags, refunds, and linked observations when relevant. Distinguish an incomplete trail from an observed possible return flow. Preserve the separate bank-entry and income-transaction ID types. |
| `get_commitments` | Read active mandates, recorded debt payments, paid bills, and open payment requests as distinct concepts. Show scheduled dates where present. Identify unknown obligations. A mandate, bill or payment request alone cannot establish an existing loan EMI. |
| `calculate_loan_scenario` | Compute EMI, total interest, total repayment, illustrative income needed, and alternative tenures. Combine with `get_income` and `get_commitments` for personal questions. Use supplied or explicitly offered assumptions. |
| `compare_periods`, `calculate_goal_gap` | Reuse the relevant tool outputs. Produce savings or earnings gaps, period deltas and rates, and trend points with labeled units. Preserve a missing period as missing. Show absolute changes when the baseline is zero. |

General questions like “What is EMI?” can be answered directly. For current lender rules or eligibility claims, use a relevant, dated official source when available. Otherwise identify the terms needed for an estimate. Reserve financial claims about this user for successful authorized retrieval. Leave the model unable to initiate payments or change financial records.

## 4. Fix the data path and calculation rules

- Provide **Connected data** inside Ask Kama with per-source status, last successful sync, available dates, pending/failed counts, and retry. Reuse the existing opt-in native SMS reader and GPay permission flows. Give the signed-in user a clear choice to import normalized records. Keep raw/debug data local.
- Scope native GPay records and queues to the consenting account. Handle legacy device-wide records with an explicit import choice. Recheck the active account before upload and after token refresh. Cancel stale work on sign-out. Sync approved captures on new events, app resume and retry. Handle new items that arrive during a flush. Split large scans into batches within the existing 500-observation limit and retain stable batch identities for retries.
- Preserve bank-specific reference types and timestamp precision. Handle GPay records that later acquire a payment reference. Reconcile matching records once, preserve legitimate same-amount payments, and send uncertain matches to review. Reserve simulator provenance for server-side ledger sync. Keep user corrections through subsequent imports. Ensure imported records never change the simulated bank balance.
- For questions about the Kama account, use its ledger. For combined activity, use reconciled transactions with source links and explicit coverage. Avoid adding a ledger row to its own imported copy. Keep category totals, graph values, narrative, and source lists consistent with the selected scope. Compute totals from the full qualifying dataset before limiting displayed examples. Missing data, failed retrieval, and a genuine zero are separate states.
- Check `_load_period_context` in `income_calculation.py`. It triggers simulator sync and reads intermediary transfers outside the user’s accounts. Keep sync separate from model-selected reads, refresh under the proper owner before analysis where needed, and restrict intermediary evidence to authorized records or isolated test fixtures. Report missing legs as incomplete.
- Resolve relative dates in Asia/Kolkata using half-open ranges converted to UTC. Support today, yesterday, past seven days, this/last week, this/last month, explicit ranges, and multi-month trends. Use a consistent period across tools. Distinguish the coming seven days from a completed historical period. Label partial periods and compare equivalent windows by default. Reconcile any UTC dashboard differences without silently changing existing API semantics.
- Use integer paise and high-precision Decimal arithmetic. Separate cash movement, earnings, business costs, household spending and debt repayment. Deduct only applicable documented costs, apply linked refunds once, and exclude loan proceeds, internal transfers, repayment receipts, duplicates and unresolved return amounts from earned income. Explain when a requested expense like fuel cannot be isolated. Clearly identify simulated, recorded, user-declared and provisional data.

### Loan calculation contract

Normalize ₹1 crore, 1 cr, one crore, ₹1,00,00,000 and 100 lakh to 1,000,000,000 paise. Use a reducing-balance example with a constant rate and monthly instalments. Let P be principal, n be the positive integer number of months, r be the annual percentage divided by 1200, and s be the explicitly chosen total-EMI budget share expressed as a fraction between 0 and 1.

    monthly_emi = P / n if r == 0 else P * r / (1 - (1 + r) ** (-n))
    total_repayment = monthly_emi * n
    interest = total_repayment - P
    target_monthly_income = (monthly_emi + existing_monthly_emis) / s

Validate all inputs, keep precision until the final result, and disclose excluded fees and changing rates where relevant. Show a comparable recorded monthly income baseline with dates and completeness when one exists. Use up to three recent complete months by default for an illustrative comparison. If coverage is insufficient, surface the available months and ask for a user-provided baseline. Show any shortfall in the same units. Identify the budget share as a scenario parameter. Keep lender policy and approval decisions distinct from these calculations. [EMI calculation](https://www.axis.bank.in/calculators/home-loan-emi-calculator) and [eligibility factors](https://www.axis.bank.in/calculators/home-loan-eligibility-calculator)

## 5. Make follow-ups reliable

Persist a versioned, validated conversation state containing the current task, scope, period, comparison period, filters, displayed ordered source references, loan parameters with provenance, missing inputs, pending offer, and the assistant message it belongs to. Keep state even when the assistant asks a question. Resolve “go ahead”, “yes”, “haan”, “make it 15 years”, “compare that”, “graph it”, “why?”, “show the second one”, and “what about last month?” against that state. A topic change replaces the pending task. A bare yes with no unambiguous pending offer gets one contextual question.

For a display-only change, reuse the prior validated result snapshot. For a new period, changed assumptions, new records or refreshed totals, rerun the affected tools. Make stale saved results recognizable. Replay a retry with the same owner and client message ID exactly once. Keep a pending-turn reservation or equivalent version check so parallel requests, history clear, sign-out and late provider replies cannot resurrect stale turns. Preserve FinMemory’s explicit confirmation for durable facts, edit and delete controls, and separate chat clearing. Use occupation, preferred language and goals only when they improve the actual answer.

## 6. Return detailed, tappable answers

Extend the current response and history schemas additively. Keep `content` as a readable text fallback. Persist optional versioned JSONB fields with an Alembic migration and update TypeScript types. Old messages must still open. Use a discriminated union for structured blocks and server-validated source references. Suggested fields include `blocks`, `follow_ups`, `spoken_summary`, `coverage`, `as_of`, and a bounded result reference for follow-ups.

| User need | Response layout |
| --- | --- |
| Single fact | Answer directly, with period or as-of time and a relevant source. |
| Spending breakdown | Lead with the biggest contributor. Show sorted horizontal bars and a compact table with category, amount and share. Tap a row for the matching transactions. |
| Trend or comparison | Use a line for a time series, paired bars for money in/out, and a table of period, amount and change. Label partial or missing periods. |
| Loan planning | Show the monthly estimate, editable assumptions, a table of tenure, EMI, total interest and income target, then a comparison with the user’s available records. Include a short explanation of what changes the result. |
| Income or review | Show a gross-to-net breakdown or an ordered transfer trail with timestamps, reason, evidence and impact. Link to the actual transaction detail. |

Start with a concise answer, then the supporting detail and one useful interpretation. Match depth to the request. Add two or three contextual follow-up chips when useful, bound to the source message and validated action. Chips, typed replies, and voice transcripts share the same orchestration path. Keep chart datasets and tables tied to the same facts. Reject model-supplied HTML, scripts, arbitrary links, or chart configuration. Use typed components, accessible labels, text equivalents, and Indian currency grouping.

## 7. Redesign chat and voice for Android

Keep Kama’s green identity and existing theme tokens. Use a compact header, a restrained user bubble, and a readable assistant response with clear headings, prominent values and aligned columns. Reduce repeated card borders and oversized padding. Put clear history behind an overflow action with confirmation. Show date labels only where relevant. Place reusable coverage information in the Connected data sheet with one contextual inline note when it affects an answer.

Replace the clipped single-line placeholder with a growing composer and short prompt such as **Ask Kama…**. Keep mic, voice-mode and send actions reachable above the Android keyboard and navigation bar. Show a pending message immediately, real loading or tool progress, and a retry action tied to the same failed turn. Preserve drafts, scroll position and history when opening sources. Auto-scroll only when near the latest reply. Verify 320–430 px widths, large text, dark mode and the keyboard-open state.

Build an immersive AayVoice sheet with a layered emerald and mint orb, a responsive waveform, large live captions and clear stop, cancel, edit and send controls. Keep quick dictation available in chat. Use the same conversation, calculations and source cards in both modes.

- Idle uses a subtle breathing motion. Listening reacts to smoothed, throttled mic levels from Kotlin through the existing Rust event bridge. If Android supplies no RMS data, use a neutral listening pulse. Processing transitions into a slow orbit. Speaking pulses follow actual TTS start and completion events. Respect reduced motion and pause animations when hidden. [Android RecognitionListener](https://developer.android.com/reference/android/speech/RecognitionListener)
- Show partial text during recognition. Allow correction of misheard amounts and dates before sending. Speak the concise summary in voice mode when unmuted. Provide replay, stop, interrupt to ask another question, and switch to typing. Speak rupees, lakh, crore, dates and percentages naturally. Keep detailed tables on screen.
- Stop playback before opening the mic. Track recognition-session and utterance IDs, ignore stale callbacks, and handle asynchronous TTS readiness. Verify event registration and recover cleanly from interruptions, permission denial, missing language packs, errors, navigation, backgrounding, and account changes. Use supported locales and disclose remote system speech processing before use. Send text only to Kama’s backend.

## 8. Prove the whole path

Extend `backend/tests/test_assistant.py` and the relevant income, sync and voice tests. Use synthetic, owner-isolated fixtures and a mocked Gemini tool exchange for repeatable checks. Assert actual selected tools, arguments, returned source IDs, result values, block payloads and persisted state. Include these cases.

- Replay the exact screenshot conversation, a correctly transcribed variant, and “1 crore ka loan lena hai, agle hafte apply karna hai”. Verify the scenario and follow-ups with Gemini enabled through a mock and with the key absent. Confirm that “Go ahead” consumes the offer once. Test 0% interest, invalid tenure, missing commitments, and the ₹10,000 update.
- “Show my latest five payments” versus “Show my five largest payments” with many large older credits. “Where did my money go?” → “Compare last month” → “Graph it” → “Show the second category”. Verify date boundaries, filters, ordering, and chart/table totals.
- A GPay credit later matched to SMS, a reference upgrade, a duplicate retry, two genuine same-value payments, an import of more than 500 rows, a partial failure and a sign-out during sync. Confirm each real payment appears once and that one account cannot inherit another’s data.
- A missing fuel expense, an incomplete circular trail, a corrected record, empty data, and a timeout. Check missing versus zero and verify that stale coverage notices disappear after a successful import.
- Forged IDs, untrusted descriptions, unsupported tool names, invalid model results, and a model placing a valid amount under the wrong label. Test concurrent retries and clearing chat during an in-flight response.
- Open historical text-only replies and new structured replies. Verify source navigation, follow-up chips, real mic level events or their fallback, TTS readiness, interruption, transcript editing and keyboard layout.

Run repo-prescribed migration and schema checks on a disposable development database. Run relevant pytest suites, verify API bodies and errors, smoke-test `/health`, `/openapi.json` and `/docs`, then run the mobile TypeScript/Vite build and relevant Rust and Android checks. Use a real Android device and a live configured provider with synthetic inputs when available. Keep mocks, simulator checks and live verification clearly labeled.

Review the diff and untracked files. Update the existing setup and demo instructions where needed. Deliver working changes, migration, tests and a short walkthrough of the screenshot scenario. Report commands run, observed results, and any remaining device, credential or environment blockers.
