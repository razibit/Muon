# Muon practical training ledger

This ledger records observed results from the ten-lesson training plan. A lesson is retained only after three later unassisted successes using stored procedures, with at least two meaningful variations and a restart. A simulated result is not evidence of live capability. Times are individual samples, not guarantees.

| Lesson | Current evidence | Retention and remaining work |
| --- | --- | --- |
| 1. Browser navigation | Muon opened and verified a public page in an isolated browser. One recovery was needed; first useful action was 19.99 s. | Not retained. The paired-profile trial is paused after physical input and has not been independently verified. |
| 2. YouTube | Muon opened the requested Despacito video and independently verified its identity and advancing muted playback without an ad or media error. A different video was also verified. | Exact replay reused a verified graph, but three varied component-reuse trials are still needed. One cold sample took 24.34 s to first action; one exact replay took 11 ms. |
| 3. Windows application | In an isolated Notepad document, Muon entered and changed text; UI Automation read back the exact result from the same window. Two repairs were needed. | Not retained. Change the text and window placement in later unassisted trials. |
| 4. Everyday files | Muon created and renamed training files. Three later unassisted runs reused the same validated component with changed filenames and text, including after a restart. A later regression initially failed folder discovery; after a fix and trainer-triggered retry it reused the component and passed independent file checks. | The narrow create-and-rename component is retained. Editor-to-filesystem handoff and folder organization remain to be taught. |
| 5. Four-window arrangement | Four trainer-owned windows were placed in a 2×2 layout and their physical bounds were independently inspected. | Guided baseline only; repeat with changed window order and starting positions. |
| 6. Screenshot understanding | Muon identified and clicked a button in an isolated native fixture. A receipt and screenshot independently showed the result. | Fixture demonstration only; whole-screen, browser-region, moved and obscured targets remain. |
| 7. Cursor and drag | Muon dragged an object into a native fixture target; a receipt and screenshot confirmed the drop. | Fixture demonstration only; browser strokes, cancellation variations and retention remain. |
| 8. Canva heart | Not started. The Canva connector and paired browser bridge have not reported a usable connection. | Blocked on connected access; use a separate training design when available. |
| 9. Canva Meta logo | Not started. | Blocked on connected access. Compare the symbol and wordmark with the official reference and do not count an uploaded image as drawing. |
| 10. Messaging | Muon selected the self-chat and sent the exact message in a local simulation. A fresh page observation and a single-use local receipt both confirmed the result. The completed rerun required no repairs. | Fixture-only, not retained. No live WhatsApp draft has been attempted. The earlier failed attempt and a separate interrupted text-fill attempt remain checkpointed. |

The three retained file-component runs reached their first useful action in 17.22 s, 13.99 s and 15.85 s. Their recorded times through trainer assessment were 42.39 s, 41.42 s and 28.10 s; these include the delay until independent assessment and are not pure runtime latency. For the local messaging exercise, the first failed attempt reached its first action in 12.53 s and the successful rerun in 13.86 s; the successful run took 55.51 s through trainer assessment. These are single samples and do not show a speed improvement. The 30-case local reuse benchmark measured 1.64 ms median and 4.15 ms p95 to a synthetic runtime ready state; it excludes a live model, browser and application. The 1.5-second familiar-task target is not established by that benchmark.

The visual fixture's click began at 23.46 s and the drag at 31.19 s, reconstructed from their action traces. Earlier `firstUsefulActionMs` values of 12.72 s and 18.26 s counted window focus, which is setup; future timing excludes that operation. These visual samples do not measure general screen understanding or retained performance.

The successful local messaging trace shows 5.49 s of routing, 2.69 s of retrieval, and three graph-planning calls of 5.61 s, 4.82 s and 3.08 s. Opening the isolated browser took 1.91 s, the simulated send action 6.72 s, and each later page observation about 0.54–0.58 s. These values describe one run; application waits and model latency vary.

## Runtime changes

- An opt-in local trainer pipe forwards tasks to the normal worker, provides checkpoint assessment and cursor-based event retrieval, and records lesson and procedure provenance. It does not add a Skills or Teach tab.
- Local graph contracts permit bounded component reuse while checking typed inputs, tool signatures, preconditions, postconditions and task permissions. Existing goal-scoped graphs keep their compatibility rules.
- Live training remains at `evaluating` until a fresh independent assessment passes. Fixture procedures, including trainer-owned native visual fixtures, are marked separately and cannot be promoted, extracted, or offered as live experience. Migration v5 preserved the prior procedure records and bindings, marked 11 fixture candidates, and moved four fixture-only verified versions back to candidate status; a verified file component was unaffected.
- Browser and native tools have structured observations and timing; verified navigation requires the actual current URL, while content and other requested outcomes still require their own evidence. Nested repeated navigation can reuse the matching current ancestor page.
- Folder discovery distinguishes an explicit folder's identity from filenames listed as desired outcomes, so a newly created file is not required to be part of the folder name.
- Messaging training blocks live send actions and generic bypasses. The local simulation accepts only its own single-use receipt; it does not contact a messaging service.
- Recovery records attempts and budgets, preserves completed effects, and distinguishes failed dispatch from an uncertain interrupted action. The current paused simulated task has an uncertain text-fill action and must be reconciled before resumption.
- The grid evaluator rejects a 24-object result for a 25-object requirement, as well as duplicate positions and incorrect geometry. The 5×5 Canva transfer exercise has not yet been performed.

The real brain encountered an integrity failure during the initial work. A consistent pre-training backup was restored, the suspect database and journal files were preserved, and later SQLite integrity checks passed. The cause was not established. Do not replace the preserved files without inspecting them first. The backup is in `%APPDATA%\windows-learning-agent\runtime\brain.sqlite.before-training-v3.1793471505920.sqlite`.

Before the fixture-provenance migration, Muon made another consistent backup at `%APPDATA%\windows-learning-agent\runtime\brain.sqlite.before-fixture-provenance-v5.1793489321231.sqlite`. Both that backup and the migrated database passed full SQLite integrity checks.

## Operating the trainer

The trainer is opt-in. Start Muon with `MUON_TRAINER_PIPE=1`; for a windowless training session also set `MUON_TRAINER_HEADLESS=1`. The normal single-instance lock still applies, and the regular Muon brain is used. A headless session has no visible app window, so end it before starting the normal interface.

From the project directory, `node scripts/muon-trainer.cjs trainingState` reports the active training checkpoint. `trainingEvents`, `trainingInspect`, `trainingAssess`, `pauseTask`, `resumeTask`, and `trainingQuit` accept JSON arguments through the CLI. `Ctrl+Alt+Shift+S` is the global Stop shortcut when registered. Physical input interrupts foreground desktop actions. Do not resume an uncertain action until its actual effect is inspected.
