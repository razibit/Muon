# Implementation status

## Working and tested

- Electron panel, separate Node worker, SQLite memory, Python Windows helper, and a supervised persistent PowerShell worker with separate stdout/stderr and persistent working state.
- Visible dedicated Playwright profile. Controlled browser tests cover semantic search actions, instruction capture, fresh-page checks, and real file operations. A Meta-generated plan successfully searched the controlled page.
- Explicit teaching records semantic browser click labels and a directory-change trace; it identifies a unique file rename, asks Meta for a parameterized candidate, validates the candidate against the demonstration, and stores it. A verified rerun and explicit revised version survive a worker restart.
- Selected-folder indexing and search, changed-page stop, action history, cancellation of an in-flight model response, and a $10/day estimated background cap have tests.
- The agent's Python helper inspected and invoked a control in a real Windows dialog. Windows SAPI produced speech audio, and Meta's streaming API transcribed a generated audio sample.
- A three-pair fixture benchmark is saved in `benchmarks/fixture-results.json`. It compares one model call to derive a filename against reuse of a simulated-demonstration skill under warm browser conditions, with order alternated. It does not establish broad reliability or real-world speed.

## Still incomplete or unverified

- No real Google Classroom login, actual user-performed teaching session, or physical-microphone conversation has been tested. Those require the user to sign into the dedicated profile and perform the demonstration.
- Executable learned skills are currently limited to source-backed local file renames. The browser planner supports navigation, fill, Enter, and click; it does not yet learn arbitrary multi-app procedures, operate visual-only interfaces, or automatically repair a changed procedure.
- Passive browser observation produces tentative goals and questions; it does not yet compile those observations into executable skills. Native observation is limited to window changes, and there is no broad event-based attribution of human versus agent actions.
- Automatic user-takeover detection is limited to browser-to-file execution and may pause on input in another window. Native control relies on Stop. Resume means starting again against fresh state, not restoring an arbitrary multi-step task.
- Browser tab selection, context freshness, retry classification, voice interruption and device handling remain basic. Whole-page visible-text changes can cause conservative false stops.
- The comparison is a tiny controlled fixture experiment. No full representative benchmark, idle CPU/memory measurement, P95 claim, or real Classroom performance claim is available.
