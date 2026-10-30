# Muon Desktop — executable learning graphs

Muon is a Windows desktop agent with a persistent graph of executable procedures. A task can retrieve a known procedure, bind new inputs, observe the current environment, ask a question, or use Meta to fill a missing step. Successful repairs create new graph versions. The old Skills/Teach workflow and idle learning are no longer active.

The Electron workspace, mascot, tray, local wake phrase and voice settings are retained. **Conversation** starts a task; **Tasks** shows its graph, history, current node and activity; **Memory** shows remembered facts and corrections.

## Run

Use Node 22.16 or newer, Python 3.12, Windows and an installed Chrome or Edge. From this directory:

```powershell
npm install
python -m pip install -r requirements.txt
npm start
```

Save the Meta API key in Settings. Electron encrypts the saved key for the current Windows user. An ignored local `.env` can supply `MODEL_API_KEY` during development. Do not put keys in task messages or API configuration JSON.

For existing browser sessions, install the official [Playwright extension](https://playwright.dev/mcp/configuration/browser-extension#connect-via-browser-extension) in the intended Chrome/Edge profile. Save its browser and profile directory in Muon Settings, then approve the extension connection when a task requests it. `Default` and `Profile 1` are directory names, not display names; check the profile path in `chrome://version` or `edge://version`. Muon uses the extension with `--profile-dir-name`; it does not assume an ordinary browser exposes a debugging port. Existing-profile login/connection remains a manual integration check.

The local MiniLM encoder downloads on first use and is cached. There is no local conversational LLM yet. Missing encoder/network support falls back to indexed labels; a known executable path can run without new planning calls, but reasoning nodes and unknown tasks still need Meta.

## Use

Give Muon an explicit task with the relevant location or app. For example: “Inspect the PDF in this folder and rename it according to the announcement in the connected browser.” Muon asks for missing personal choices. Answer in the clarification box or by voice. No workflows are preloaded as learned procedures.

Only one task can be unfinished at a time. Use Tasks to pause, resume or cancel it. **Stop task** and `Ctrl+Alt+Shift+S` cancel work. An interrupted external write remains uncertain until its actual outcome has been inspected. Physical input outside Muon pauses active work; microphone/wake listening is separate from task observation. Minimize/close keeps the tray and mascot available; tray **Quit** exits.

Documented service APIs can be configured in Settings with an ID, `baseUrl`, `documentationUrl`, allowed `methods`, and optional `tokenEnv`. Generic tools support browser controls, Windows accessibility, window placement, screenshots and strokes, files, PowerShell, typed generated JavaScript and approved npm dependencies. Generated scripts require a fixture test before real execution. Their temporary working directory is **not a security sandbox**.

## Validate

```powershell
npm run check
node tests/desktop-flow.cjs
node tests/brain-browser.cjs
node tests/brain-workflow.cjs
node tests/brain-native.cjs
node tests/brain-retrieval.cjs
python tests/wake-flow.py
```

The native and desktop probes open controlled windows. The retrieval probe may download the pinned model. The following optional checks use the configured Meta API on synthetic data:

```powershell
node tests/brain-live.cjs
node tests/brain-native.cjs --live
```

The combined workflow checks cold graph expansion, reuse with changed inputs, a changed browser control, and reuse after repair against a local website and temporary PDFs. It uses a deterministic test planner. The live file check uses a real Meta-generated graph. Neither is evidence of a real Classroom account. Native drawing uses a controlled canvas; Paint was not found through Windows app discovery on this machine. Physical microphone quality, real Classroom, Paint/Canva/Filmora workflows and existing-profile connection are not signed off.

See [IMPLEMENTATION.md](IMPLEMENTATION.md) for the architecture, measured scope and remaining limits. Old template-engine probes are retained only under `tests/legacy`; their historical benchmarks do not measure this runtime.
