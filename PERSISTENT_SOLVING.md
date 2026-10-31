# Persistent problem solving in the IDT runtime

Implemented October 31, 2026. The executable procedure graph remains the execution and learning unit. This change adds conversation routing, resource identity, investigation state, and outcome contracts around it.

## Behavior

- Text, voice, and free-text question replies use `Runtime.message`. Structured answers and choice buttons retain their typed question contract. Greetings do not create procedures. A new task checkpoints the selected unfinished task; it does not cancel it or automatically resume it later.
- The router declares an `IntentEnvelope` and a goal before planning. The model response schema requires a goal field, with `null` for conversational messages. This matters: the live provider omitted optional goals during the first acceptance run. A malformed route gets one correction attempt. Context-dependent messages are never cached as standalone commands.
- Resource discovery resolves current Windows folders and installed applications. Shortcuts to the same executable with the same arguments share an identity. Packaged application variants retain separate identities. Ambiguity produces a choice. Explicit corrections and remembered choices are separate user-provenance memory facts; explicit variants filter those choices without replacing the default.
- Reuse requires the current goal, resource identities, tool contracts, and pinned callees to match. A graph that reads messages cannot qualify as an opening-only graph. Old graphs remain stored and searchable but do not qualify for automatic reuse under version 2 contracts.
- All execution failures enter investigation or an actionable question. Recovery persists observations, failure/strategy fingerprints, attempts, and active work counters. Two equivalent failures require a different approach; equivalent proposed operations cannot evade this by renaming nodes. Invalid recovery proposals can themselves enter diagnosis.
- Recovery rewrites the remaining continuation, preserves the root output contract, and retains completed effects and old graph revisions. Completed writes cannot be replayed as repair. Continuations depending on a task checkpoint are not cached as whole-task entrypoints.
- Reasoning receives an explicit output schema and current task observations. It returns a validated value or missing-information result. Wrong types and malformed responses get one targeted correction. Expected/actual types are recorded without routinely logging values.
- Investigation allows 20 model calls or 10 minutes of active work per episode. Human waiting does not consume that allowance. Reaching a limit creates a saved, resumable question with continue/defer choices. The 500-node guard similarly offers continuation instead of discarding the task.
- Manual assistance resumes with fresh observations. A demonstration uses before/after captures of a specified window and yields control while waiting. “Done” is an instruction to inspect, not proof of completion. This is not a recording of every human gesture.

## Evidence and adapters

`environment.folders` calls the current-user Windows known-folder API without the default-path flag, including redirected Desktop paths. `files.list` returns typed directory/file/link entries alongside its existing `files` result. `data.transform` performs deterministic path/data operations. `files.create` creates without overwriting. `apps.inspect` matches visible windows to a packaged application ID or resolved executable and briefly waits for startup. It cannot establish success from an unrelated process or a generic environment object.

Every routed task retains its goal outside the repairable graph. Verification records individual `OutcomeEvidence` and clears only matching outstanding effects. Application outcomes require selected identity evidence; file outcomes require an independently observed file in the selected location and, when specified, the exact filename. State outcomes pin their tool/field/predicate contract in the goal. Generic truthy objects and model-generated completion summaries cannot substitute for these checks. Goal interpretation itself still depends on the model being correct.

Actions are journaled before dispatch. Uncertain file creation and application launch have direct inspection paths. Other tools can declare a read-only reconciliation contract before dispatch; it reconstructs output from current evidence or proves nonexecution. If neither outcome can be established, the task remains saved and asks for help. Uncertainty is never cleared merely to allow another write.

Generic tool contracts expose input/output schemas, operations, observation metadata, and dispatch status. Generated scripts remain content-addressed artifacts with typed inputs/outputs and declared effects; they require a passing fixture before execution/reuse. Dependency installation keeps its explicit approval requirement. Autonomous task planning is instructed to leave the engine outside learned modifications; this prototype does not provide an OS sandbox for arbitrary PowerShell or generated scripts.

## Storage and interface

SQLite migration version 2 adds intent routes, recovery experience, and reported historical task classifications. Existing databases with tasks receive a consistent `VACUUM INTO` backup before migration. Old tasks, facts, and graph revisions remain. The user's reported historical blocked-then-cancelled tasks keep their cancelled status, with that report stored separately. Migration validation is lazy; there are no bulk startup model calls. Startup checkpoints every unfinished task as paused.

Tasks show `investigating`, saved tasks remain resumable, and question panels accept both assistance and new instructions. Recovery outcomes use separate `recovery.started`, `recovery.help`, `assistance.received`, and `recovery.succeeded` events. Explicit cancellation remains `task.cancelled`; it is not a successful recovery. Task timing separates routing, lookup, execution, and recovery; detailed planning phases remain in activity.

## Acceptance evidence

Run commands from this repository:

```powershell
npm run build
npm test
node tests/brain-browser.cjs
node tests/brain-native.cjs
node tests/question-flow.cjs
node tests/persistent-live.cjs
```

The live test uses the configured model, the actual Windows known-folder API and installed applications, and its own temporary database. It creates one uniquely named empty Desktop file and independently verifies and removes that owned file. It does not modify the production task database or read WhatsApp messages. Its local retrieval uses the SQLite procedure catalog, so these measurements do not benchmark vector retrieval.

Recorded live acceptance on October 31:

| Case | Result |
| --- | --- |
| Greeting | Conversational response, no task graph |
| Redirected Desktop | Real folder resolved, disposable file created and independently verified |
| Ambiguous WhatsApp | Asked which observed installed version to use |
| “WhatsApp, not Beta” | Regular application selected, preference retained, matching window verified |
| Explicit Beta override | Beta selected and verified without replacing regular default |
| Later plain WhatsApp | Regular application selected and verified |
| Repeated identical WhatsApp request | Zero model calls; approximately 6.75 seconds end to end, including approximately 3.30 seconds of resource discovery |
| Greeting followed by Chrome | Chrome command executed after selecting its observed identity; verified completion |

The initial cold Desktop case took approximately 39.7 seconds in the passing run, including 31.8 seconds for model planning/validation. Regular and Beta requests also incurred model and native startup latency. These are measured Windows runs, not claims of instant execution. An earlier run correctly requested manual assistance when Beta did not expose a matching window; startup waiting and evidence delivery were improved before the passing run.

The final automated run passed all 118 tests. Controlled browser, native, and question-panel UI checks also passed.

Automated coverage includes failure at step 7 of 15 without replaying its write, wrong/malformed/missing reasoning output, repeated strategy detection, remembered choices and overrides, immutable outcome checks, uncertain effects, saved-task switching, manual assistance, recovery budgets, and migration backups. Existing browser/native tests exercise a local browser page and a controlled Windows form. They do not establish arbitrary authenticated-site, physical-microphone, or universal application reliability.

The production database migration was also applied and verified separately from the live test. Its consistent backup and upgraded database passed integrity checks. All 85 historical tasks, 180 procedure revisions, 1 fact and 11 entities were preserved; the 40 cancelled tasks received the separate user-reported blocking classification. Historical completed statuses were retained without retroactively asserting that their outcomes were verified. Future installations perform this migration on startup.

The production app must be restarted to load the rebuilt worker. An already-running older worker does not pick up source changes.
