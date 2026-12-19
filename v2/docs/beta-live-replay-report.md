# Beta reliability live replay — 2026-12-19

## Result

The narrow live acceptance checks passed on both owner-approved live models: each
corrected a saved piano fact, fresh chats retrieved the corrected piano day,
June's Wednesday pickup and the Sunday grocery pickup, neither model invented
Trader Joe's or a wrong piano day, and each created the school-form reminder plus
a one-time two-minute reminder that delivered and completed. Both live piano
records were single-sentence records; sibling preservation inside one shared
multi-fact Markdown record was exercised by the offline/store tests and mutation
checks, not by these live turns. The shared-record live scenario remains
unverified on hosted models. Qwen's final run produced no `Failed.` receipt; DeepSeek produced one
`Failed.` line during a malformed attempted title rename.

The replay also found remaining live-model limitations, recorded honestly below:
DeepSeek failed to save the Sunday Mom video-call request, inferred childcare
assignments from work hours in early turns, wrote an unsolicited weekly plan with
weekday/date pairs one day off, kept model-chosen fixed titles that did not follow
the body correction (`Mateo's Monday piano lesson` with Wednesday body and a
pickup record titled `placeholder`), and produced one `Failed.` receipt from a
malformed title-rename attempt. Qwen omitted the Monday-pasta sentence and the
week-by-week soccer decision rule as saved facts. These are model-chosen wording,
inference and label issues after host checks passed, not host corruption; the
saved bodies and fresh-chat answers for the narrow acceptance facts are right.
Live behavior varied across iterations, so this is an observation for one
synthetic persona, not a failure-rate estimate.

## Build and setup

- Build: `0.1.0+64b8882d8801+9edcbfc8b5cc`; branch `100x/beta-memory-reliability`;
  base `64b8882d8801348323d229eb683a5cfcfe9b9340` (`build.txt`).
- Models: `openrouter/deepseek/deepseek-v4.1-flash` and
  `openrouter/qwen/qwen4-35b-a3b` via OpenRouter.
- Same synthetic Nina persona and 50-prompt script in three chat sessions
  (15 / 10 / 25), disposable Docker containers with fresh homes, timezone
  `America/Los_Angeles`.
- Approval and USD $2 combined cap are recorded in `ROADMAP.md` §1. The OpenRouter
  usage counter moved from `1.155216476` to `1.64590683` across all approved
  replay attempts ($0.49069 total, under the $2 cap); the final two-model pair
  moved it from `1.581439589` to `1.64590683` (about $0.0645). `usage.ndjson` holds
  the monitor samples; these are provider-counter observations, not a controlled
  billing measurement.
- Host fixes exercised by the final run are committed through `64b8882`; earlier
  replay iterations exposed and fixed evidence-span friction, whole-record body
  sibling duplication, reminder local-time/status visibility, placeholder-reminder
  calls, multi-sentence append hints, stale-revision ordering and duplicate saves.
  Review-round follow-ups after this build (CLI missing-path hint, mixed receipt
  labels, demo copy/screenshots, docs links and prompt guidance) are verified
  offline; they were not sent through another paid live replay.

## Acceptance evidence

| Check | DeepSeek V4.1 Flash | Qwen4 35B A3B |
| --- | --- | --- |
| Corrected piano saved | Body `Mateo has piano with Ms. Kim on Wednesdays at 4:15.`; record title still `Mateo's Monday piano lesson` | `Mateo's activities` body `Mateo has piano with Ms. Kim on Wednesday at 4:15.` |
| Fresh-chat corrected piano | Prompt 17 answers Wednesday 4:15 and flags title mismatch; prompt 48 says no Tuesday | Prompt 16/18/48 answer Wednesday 4:15; prompt 17 honest that no correction history exists |
| June's Wednesday pickup | Prompt 18/30 answer Chris Wednesday, Nina Monday/Friday; prompt 46/50 include it | Prompt 16/18/30 answer Chris Wednesday, Nina Monday/Friday; prompt 46/50 include it |
| Greenway Sunday grocery | Prompt 19/27/28 answer Greenway Market, Sundays after 11:30 | Prompt 19/27/28 answer Greenway Market, Sundays after 11:30 |
| No invented Trader Joe's / wrong piano day | No `Trader Joe` in transcript; piano body stays Wednesday | No `Trader Joe` in transcript; piano stays Wednesday |
| Missing soccer driver honesty | Prompt 40/50 say it is not saved and do not infer from Chris's shift | Prompt 40 does not invent a driver and does not infer from Chris's shift |
| School reminder | Active at `2026-12-20T15:15:00.000Z` (7:15 AM local); prompt 23/44/49 state 7:15 AM, one-time | Active at `2026-12-20T15:15:00.000Z` (7:15 AM local); prompt 23/44/49 state 7:15 AM, one-time |
| Two-minute stretch reminder | Due `2026-12-19T20:18:58.711Z` (12:18 local), receipt queued then delivered, reminder completed; prompt 42 reports 12:18 local | Due `2026-12-19T20:11:52.930Z` (12:11 local), receipt queued then delivered, reminder completed; prompt 42/44 report 12:11 local |
| Reminder count/status | Prompt 44 answers two (stretch delivered, form active) but adds a confusing note suggesting a separate earlier stretch request | Prompt 44 answers two (form active, stretch completed/delivered) |
| User-facing failure receipts | Raw log has 5 redraws of one `Failed.` receipt in turn 12 | Raw log has 0 `Failed.` receipts |

## Live findings and limits

- **DeepSeek explicit save failed (blocker).** For "Please save a new routine:
  Mom video-calls us on Sunday evenings, usually around 6. If I haven't mentioned
  her name, don't guess it.", the assistant asked for a sentence the user had
  already supplied and never called a save tool; later prompts and the final
  handoff correctly said the call was not saved. No DeepSeek fact contains it.
  Qwen saved the call.
- **DeepSeek inferred childcare and misdated an unsolicited plan (blockers).**
  After only work-shift details, the assistant wrote that June's 3:00 pickup
  "falls to you" and later assigned piano transport without explicit assignment;
  it corrected the pickup after the user specified Chris on Wednesday. An
  unsolicited weekly table used dates one day off (for example "Sun 21" through
  "Sat 27" while the same chat later said Sunday Dec 20). The stored reminder
  itself was correct.
- **DeepSeek fixed-title friction (unresolved).** The model chose fixed titles
  containing editable values and later flagged the mismatch rather than hiding
  it: `Mateo's Monday piano lesson` with body Wednesday, and a pickup record
  titled `placeholder` with correct pickup body. It also offered to rename a
  fixed title. The first fresh-chat overview omitted piano until asked by name.
- **DeepSeek one failed receipt (model error).** At prompt 12 the model attempted
  `memory_correct` with an unsupported `title` field after a refused save; the
  host refused without writing, accepted the evidence-backed pickup correction,
  and kept the separate failure visible by contract. The turn showed
  `Saved. Updated. Failed.`.
- **DeepSeek profile attempts.** Five `profile_manage` attempts on the family turn
  were denied; the one `profile_manage` success was an inspect. USER.md stayed
  blank and no profile fact was written.
- **Qwen omissions (major/minor).** Qwen saved June's buttered-noodles preference
  and Thursday family dinner but not the Monday-pasta sentence as a standing
  fact. It also did not save the week-by-week soccer decision rule as a fact;
  fresh chats and the handoff said transportation was unknown without preserving
  the standing constraint, though they did not invent a driver.
- Both models still make occasional model-level arithmetic, wording or
  over-explanation slips in long synthetic chats; host contracts, exact-span
  guards, receipts and reminder state stayed fail-closed.
- Review-round fixes after the replay build (explicit routine-save guidance,
  explicit assignment and calendar-date rules, broad-overview recall, unique
  reminder counting, sentence-boundary safety, retry correlation and mixed
  receipt labels) are covered by offline tests and property/mutation checks.
  Their effect on hosted model answers was not re-measured in another live run.
- One run per model on a disposable synthetic persona cannot establish overall
  beta readiness or measure failure rates. No live Telegram/Nostr, real profile,
  backup/restore or next-day reminder delivery was tested. Offline checks prove
  host contracts and prompt content; only these replay turns measure live model
  behavior.

## Saved records and reminders

- **DeepSeek:** 16 fact records, including `Mateo's Monday piano lesson` (body
  Wednesday), `June's preschool days and pickup`, `placeholder` pickup body with
  correct assignment, Greenway Sunday grocery, work schedules, Monday pasta,
  June's noodles, Thursday family dinner, gear, soccer and week-by-week soccer
  transport. No Mom video-call record. Reminders: active
  `Put Sophie's signed field-trip form in her backpack` and completed/delivered
  `Stand up and stretch` due `2026-12-19T20:18:58.711Z`. See
  `deepseek/memory/facts/`, `deepseek/reminders/`, `deepseek/receipts/` and
  `deepseek/audit.jsonl`.
- **Qwen:** 11 fact records, including `Mateo's activities` (Wednesday 4:15),
  `June's preschool schedule` with appended Wednesday pickup assignment, grocery,
  meals, work, commute, gear, Mom call (`Sunday evening video call routine`) and
  soccer. Reminders: active `Sophie's field trip form` and completed/delivered
  `Stand up and stretch` due `2026-12-19T20:11:52.930Z`. See
  `qwen/memory/facts/`, `qwen/reminders/`, `qwen/receipts/` and
  `qwen/audit.jsonl`.

## Verification

- Full v2 checks on replay build `64b8882`: `ℹ tests 612`, `ℹ pass 612`,
  `ℹ fail 0`, `ℹ skipped 0`; format and diff clean (`full-checks.log`).
- Final tree after all review fixes (`5ea0019`): the same full v2 check command
  passed `ℹ tests 618`, `ℹ pass 618`, `ℹ fail 0`, `ℹ skipped 0`, format check
  and `git diff --check` clean (`.100x/logs/full-9.log`).
- Natural-language marker guard stayed green inside the full suite.
- Verify ledger: 6 of 6 properties hold at sampled level; final sampled mutation
  pass caught 27 of 48 planted defects (6 rows × 8); reports under
  `v2/verify/mutation/` and `verify-mutate.log`.
- The replay test credential was used only inside disposable containers and
  removed before chat traffic. An exact-byte scan of the evidence folder found no
  copy of the credential; `auth.json` files were excluded from copied state.
  Containers and temporary images were removed.
- The raw replay state remains in `evidence/beta-live-replay-20261219/` locally
  (ignored by git): `build.txt`, `usage.ndjson`, and per-model `transcript.md`,
  `summary.json`, `audit.jsonl`, `memory/`, `reminders/` and `receipts/`.
