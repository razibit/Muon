# Muon IDT implementation

The October 31 persistent-solving changes and their acceptance evidence are documented in [PERSISTENT_SOLVING.md](PERSISTENT_SOLVING.md).

## What changed

The active engine is an executable, hierarchical procedure graph. A procedure contains typed input/output ports, an entry, optional alternate entries, nodes and explicit edges. The built-in code provides generic adapters and a compiler/interpreter; it does not contain pre-taught Classroom or Paint workflows. Model proposals become persisted candidate graphs and are promoted only after successful execution and verification.

The old teaching UI, fixed-skill dispatcher, passive observation learner and SQL.js persistence are removed from the active code. A pre-existing `memory.sqlite` is left untouched as an inactive legacy archive. New data lives in `brain.sqlite` under Electron user data. No legacy skill is silently promoted into the new engine.

```mermaid
flowchart LR
  Request[Text or voice task] --> Retrieve[Exact binding or local retrieval]
  Retrieve --> Plan[Bind a procedure or compile a gap]
  Plan --> Run[One durable task interpreter]
  Run --> Tool[Browser / Windows / files / scripts / API]
  Tool --> Observe[Fresh observations and verification]
  Observe --> Run
  Run --> Human[Question at the current node]
  Human --> Run
  Run --> Repair[New immutable graph revision]
  Repair --> Run
  Run --> Store[(SQLite graphs / facts / task journal)]
```

## Runtime and graph contracts

`worker/brain/graph.ts` defines observe, action, branch, call, reason, learn, ask, verify and return nodes. References are explicit `{$ref: "locals.name.field"}` objects, not interpolated prose. Inputs and outputs are type checked. Graph validation checks identities, edges, call targets/entries, required ports, bounded visits and reachability of a return. Limits are 80 nodes per procedure, 500 executed nodes per continuation allowance, and 16 nested calls. Recovery uses a resumable 20-model-call / 10-minute active-work allowance rather than a three-repair terminal block. Calls pin a procedure version; recursive calls are rejected.

`runtime.ts` runs one task at a time, retains multiple saved unfinished tasks, and journals node progress. Exact request reuse is scoped to the supplied task context, including browser/folder choices. A changed request or context goes through retrieval and binding. A `learn` node fills an unknown portion of the path. A failed binding/control can be replaced with a validated subprocedure while preserving its output contract and continuation. Repairing a child also versions every pinned caller, so the next execution does not silently return to the broken child. Existing revisions remain available.

Graph publication and its audit record share a SQLite transaction. A task checkpoint refers to explicit versions. A failure during a multi-level rewrite can leave unused candidate revisions; it cannot overwrite the old procedure. Static validation is not a proof of task correctness: dynamic bindings, adapter checks and outcome verification still apply.

Only one external action is dispatched at a time. The action journal is written before dispatch. A lost reply or interruption after dispatch leaves an uncertain action; it is not automatically replayed. Resume observes current state and plans reconciliation. Restart leaves every unfinished task paused; another task can run while those checkpoints remain saved. Cancellation aborts model calls, process trees, browser sessions and the native helper, and releases a held mouse button. It cannot undo an external effect that already occurred.

Observation provenance is tracked per frame. Verification of an unverified effect must depend on an independent read taken after that effect. A reason node can carry that provenance when interpreting a screenshot or document, but an unverified browser effect must be checked directly against a fresh observation rather than an interpretation alone. A failed verification enters investigation while the task-level outcome remains fixed. Application, file, and state outcome contracts prevent the repaired continuation from weakening the required result. Pause, restart and clarification invalidate volatile reads; only dependencies needed by the continuation are read again. Inputs consumed by an action are retained as historical baselines for before/after comparisons and results. A verification refreshes its actual value, preserving its expected baseline. File watchers ignore the internal journal to prevent feedback loops. File watchers invalidate task observations while the task is active. This is bounded invalidation and just-in-time refresh, not a general predictive background scheduler. A successful predicate can still be semantically inadequate if the model chose the wrong goal; evaluation remains necessary.

## Memory, retrieval and storage

The native Node SQLite worker uses WAL and separates immutable graph definitions, task-local frames, transient observations, append-only evidence/events, entities and typed JSON facts. Facts include source, task, timestamp and supersession. Inferred facts stay marked. User provenance requires a matching task answer or an explicit correction through Memory. Corrections must reference the current fact for the same entity and predicate. Screenshot pixels are omitted from durable task JSON; screenshot identifiers are session-local.

Retrieval combines FTS5 labels and normalized MiniLM vectors. The CPU encoder is `Xenova/all-MiniLM-L6-v2`, revision `751bff37182d3f1213fa05d7196b954e230abad9`, q8, 384 dimensions, through pinned Transformers.js. The model runs in its own worker. Vector scans are currently linear, with a warm in-memory cache. Only the selected candidate graphs are loaded for planning. There is no million-entry scalability claim or local conversational model. If the model is already cached it is warmed at startup without watching the desktop. New graphs are queued transactionally for semantic indexing, which runs only during a task; interrupted work stays queued. Text search remains available immediately.

Verified graphs can additionally be reused for a narrowly matching request with one explicitly quoted string input. The rest of the request and context must match, and the graph must satisfy conservative checks; ambiguous cases fall back to model planning. This is not general paraphrase matching. Model, validation, indexing and Tasks-view paint events record task-linked timing metadata. The Tasks view can show verified related procedures as unconfirmed starting points while planning; they are not asserted to be the new task's steps. Large graphs are displayed incrementally.

Request binding keys now preserve internal whitespace. Older normalized keys remain in storage but are excluded from direct and template reuse because they cannot distinguish different spacing in file names; their procedures remain searchable and successful tasks create safe new bindings. The optional `node tests/brain-retrieval-scale.cjs` benchmark measures 10,000 synthetic vectors, not real embedding quality. `tests/brain-fast-reuse.test.cjs` measures 100 synthetic requests with a deterministic planner and does not include live model or renderer latency.

`node tests/brain-stream-live.cjs --live` explicitly sends a synthetic graph request to Meta and measures first streamed text and complete response; it does not execute the result. Streaming is not yet used in production: partial generated graphs require a separate draft state, retry and cancellation handling, and validation before execution.

`benchmarks/idt-retrieval-results.json` separates actual semantic retrieval over three embedded procedures from indexed lookup over 10,000 additional synthetic entries. It does not represent a 10,000-vector semantic benchmark. `benchmarks/idt-workflow-results.json` includes real local browser/filesystem execution with a deterministic planner; its latency excludes live model planning.

## Adapters

| Adapter | Implemented behavior | Boundary |
| --- | --- | --- |
| Browser | Muon extension plus a per-user Windows native-messaging bridge for paired Chrome/Edge profiles; background tabs, page observations, semantic actions and page scripts. Playwright MCP remains for isolated sessions and explicit legacy modes. | Pair each profile once. Clicks are synthetic to work in background tabs; sites requiring trusted user gestures may need user involvement. Browser-restricted pages, some frames, browser dialogs and sites may be unavailable; real authenticated websites need separate acceptance. No browser restart or private endpoint replay. |
| Windows | Installed app discovery including packaged identities, launch, UIA inspection/control, focus, verified window placement | Accessibility varies by app; an unsupported control needs another adapter or a question. |
| Visual | Foreground-window pixels with handle, physical bounds, DPI, timestamp and capture identity; normalized click/type/stroke | Focus, geometry and pixel identity are checked before input. Animation/caret changes can conservatively reject a capture. No persistent general canvas map or monitor-wide capture yet. |
| Files | Current metadata/text, bounded listing with task watchers, no-overwrite rename with identity/hash checks | 5,000-file listing cap; same-volume hard-link support required. Renaming an extension is not conversion. |
| Scripts/shell | PowerShell; content-addressed JS artifacts, typed ports, syntax checks, fixture execution, result validation | Scripts have ordinary user privileges. Fixture directories are not confinement. Runtime npm installs require an exact approval answer and use `--ignore-scripts`. |
| APIs | Configured documented origins/methods; separate GET observations and writes; bounded responses | Credentials are environment references. The operator supplies the documented service configuration. |

Foreground visual actions pause on detected physical takeover. UIA/DOM/file actions can operate without occupying the cursor where the target app supports it. Observation starts with an explicit task and stops when it completes, waits, pauses or is cancelled. The wake detector remains local and is not a learning observer.

## Application and proof boundaries

The existing Electron app/mascot/audio windows, tray, encrypted key storage and voice controls remain. Text and completed voice transcripts now enter the same task runtime. Tasks provides scoped graphs, current-node highlighting, node details, activity, pause/resume/cancel and history. Memory exposes fact provenance and type-preserving correction.

Acceptance coverage is recorded in the executable tests:

- Unit tests cover graph contracts, version/evidence transactions, clarification, composition, reuse, repair contracts, child propagation through the browser workflow, fresh verification, uncertain writes, restart locking, cancellation, dependency approval, scripts, file identity, voice/settings and worker isolation.
- `brain-workflow.cjs` crosses a real MCP browser and local filesystem for cold learning, changed input, changed control and reuse of the repair. Its planner is a fixture and is labelled as such.
- `brain-browser.cjs` uses real Chrome/MCP on a local page, including replaced DOM nodes and missing controls.
- `browser-extension.test.cjs` pairs the extension in an isolated Chromium profile and exercises background tabs, a local fixture, page scripts and Stop. This is not a real-account test.
- A manual local-page check on October 30, 2026 used an already-running paired Chrome profile. Muon opened and reused a background tab, filled and clicked a control, ran a page script, and verified the resulting text while another tab remained selected. Dismissing Chrome's debugging banner cancelled a running test without closing the browser. This did not exercise a signed-in website.
- `brain-native.cjs` opens a controlled Windows form, checks UIA, placement, stale screenshots and native drawing. Its optional `--live` sends only that synthetic window image to Meta for stroke coordinates.
- `brain-live.cjs` uses the configured Meta model to generate and execute a graph against a temporary PDF.
- `desktop-flow.cjs` checks isolated Electron windows, settings, hide/restore, cancellation/voice controls and encrypted test-key persistence. `wake-flow.py` uses synthesized audio, not a physical microphone.

Real Classroom access, a physical microphone conversation and Paint/Canva/Filmora end-to-end work remain unverified. Paint was not discoverable in this environment. Broader skill transfer, comprehensive static dataflow typing, automatic route-cost optimization, approximate nearest-neighbor retrieval, offline conversational planning and a generalized persistent canvas representation are future work. This is an extensible learning runtime with bounded recovery, not proof of universal or instant desktop competence.

The dependency audit still reports existing Electron/extract-zip and Zod advisories requiring major dependency changes. The newly added transformer dependency was updated to remove its flagged image-library dependency. Do not apply `npm audit fix --force` without repeating Electron, graph-schema and desktop validation.
